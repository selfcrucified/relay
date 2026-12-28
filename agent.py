"""RELAY: same-origin local PWA and restricted Windows control agent."""
from __future__ import annotations
import argparse, hmac, json, math, os, platform, secrets, ssl, subprocess, threading, time
from collections import deque
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import psutil

ROOT = Path(__file__).resolve().parent
STATIC = ROOT / "static"
CONFIG = ROOT / "config.json"
VERSION = "0.3.1"
HISTORY_INTERVAL = 10
HISTORY_WINDOW = 3600
STATUS_MAX_AGE = 20
DEFAULT = {"device_name": "Dude", "allow_power": False, "allow_close_apps": False, "apps": [], "allow_stop": []}
MIME = {".html":"text/html; charset=utf-8", ".css":"text/css; charset=utf-8", ".js":"application/javascript; charset=utf-8", ".webmanifest":"application/manifest+json", ".png":"image/png", ".woff2":"font/woff2"}

def load_config(path=CONFIG):
    if not path.exists():
        cfg = {**DEFAULT, "token": secrets.token_urlsafe(32)}
        path.write_text(json.dumps(cfg, indent=2, ensure_ascii=False), encoding="utf-8")
        try: os.chmod(path, 0o600)
        except OSError: pass
    cfg = {**DEFAULT, **json.loads(path.read_text(encoding="utf-8-sig"))}
    if not isinstance(cfg.get("token"), str) or len(cfg["token"]) < 32: raise ValueError("Настройте случайный токен длиной не менее 32 символов.")
    for key in ("apps","allow_stop"):
        if not isinstance(cfg[key], list): raise ValueError(f"{key} должен быть списком")
    return cfg

def run_gpu():
    try:
        # Fixed command, no user input. Optional NVIDIA driver utility.
        p = subprocess.run(["nvidia-smi","--query-gpu=name,utilization.gpu,temperature.gpu,memory.used,memory.total","--format=csv,noheader,nounits"], capture_output=True, text=True, timeout=2, check=True, creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        name, load, temp, used, total = [v.strip() for v in p.stdout.splitlines()[0].split(",")]
        return {"name":name,"percent":float(load),"temperature":float(temp),"memory_used":float(used)*1024**2,"memory_total":float(total)*1024**2}
    except (OSError,ValueError,IndexError,subprocess.SubprocessError): return None

def finite(value, maximum=None):
    if not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or value < 0:
        return None
    if maximum is not None and value > maximum:
        return None
    return round(value, 2)

class TelemetryHistory:
    """Bounded, RAM-only history; timestamps follow the PC clock."""
    def __init__(self):
        self.items = deque(maxlen=HISTORY_WINDOW // HISTORY_INTERVAL + 1)
        self.last = None

    def prune(self, now):
        while self.items and now - self.items[0][0] > HISTORY_WINDOW:
            self.items.popleft()

    def record(self, snapshot, now):
        self.prune(now)
        if self.items and snapshot["at"] < self.items[-1][1]["at"]:
            # Clock correction: don't produce backwards-moving charts.
            self.items.clear()
            self.last = None
        if self.last is not None and now - self.last < HISTORY_INTERVAL:
            return
        gpu = snapshot.get("gpu") or {}
        total = finite(gpu.get("memory_total"))
        used = finite(gpu.get("memory_used"))
        vram = used / total * 100 if total and used is not None else None
        point = {
            "at": snapshot["at"],
            "cpu": finite(snapshot["cpu"].get("percent"), 100),
            "ram": finite(snapshot["ram"].get("percent"), 100),
            "gpu": finite(gpu.get("percent"), 100),
            "vram": finite(vram, 100),
            "temperature": finite(gpu.get("temperature")),
            "down": finite(snapshot["network"].get("download")),
            "up": finite(snapshot["network"].get("upload")),
        }
        self.items.append((now, point))
        self.last = now

    def export(self, now):
        self.prune(now)
        return {"interval": HISTORY_INTERVAL, "window": HISTORY_WINDOW,
                "points": [point for _, point in self.items]}

def visible_windows():
    """Top-level user windows from the agent's interactive Windows session."""
    if os.name != "nt":
        return []
    import ctypes
    from ctypes import wintypes
    user = ctypes.WinDLL("user32", use_last_error=True)
    callback_type = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
    user.EnumWindows.argtypes = [callback_type, wintypes.LPARAM]
    user.EnumWindows.restype = wintypes.BOOL
    user.IsWindowVisible.argtypes = [wintypes.HWND]
    user.GetWindow.argtypes = [wintypes.HWND, wintypes.UINT]
    user.GetWindow.restype = wintypes.HWND
    user.GetWindowLongW.argtypes = [wintypes.HWND, ctypes.c_int]
    user.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.GetShellWindow.restype = wintypes.HWND
    shell = user.GetShellWindow()
    dwm = ctypes.WinDLL("dwmapi")
    dwm.DwmGetWindowAttribute.argtypes = [wintypes.HWND,wintypes.DWORD,ctypes.c_void_p,wintypes.DWORD]
    dwm.DwmGetWindowAttribute.restype = ctypes.c_long
    rows = []

    @callback_type
    def visit(hwnd, _):
        if hwnd == shell or not user.IsWindowVisible(hwnd) or user.GetWindow(hwnd, 4):
            return True
        if user.GetWindowLongW(hwnd, -20) & 0x80:
            return True
        cloaked = wintypes.DWORD()
        if dwm.DwmGetWindowAttribute(hwnd,14,ctypes.byref(cloaked),ctypes.sizeof(cloaked)) == 0 and cloaked.value:
            return True
        size = min(user.GetWindowTextLengthW(hwnd), 512)
        if size <= 0:
            return True
        title = ctypes.create_unicode_buffer(size + 1)
        user.GetWindowTextW(hwnd, title, size + 1)
        pid = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
        if pid.value > 4 and pid.value != os.getpid() and title.value.strip():
            rows.append((int(hwnd), pid.value, title.value.strip()))
        return True

    if not user.EnumWindows(visit, 0):
        raise ctypes.WinError(ctypes.get_last_error())
    return rows

SYSTEM_WINDOW_PROCESSES = {"textinputhost.exe","shellexperiencehost.exe","startmenuexperiencehost.exe","searchhost.exe"}

def running_apps(windows, processes):
    by_pid = {p["pid"]: p for p in processes}
    groups = {}
    for _, pid, title in windows:
        p = by_pid.get(pid)
        if not p or not p.get("started") or p["name"].casefold() in SYSTEM_WINDOW_PROCESSES:
            continue
        if pid not in groups:
            groups[pid] = {k:p[k] for k in ("pid","name","cpu","ram","started")}
            groups[pid]["windows"] = []
        if title not in groups[pid]["windows"]:
            groups[pid]["windows"].append(title)
    return sorted(groups.values(), key=lambda p:(p["name"].casefold(),p["pid"]))

def close_app(pid, started):
    """Ask the current user app to close, without terminating its process."""
    if os.name != "nt":
        raise ValueError("Закрытие окон доступно только в Windows.")
    if type(pid) is not int or pid <= 4 or pid == os.getpid():
        raise ValueError("Недопустимый PID.")
    if finite(started) is None:
        raise ValueError("Недопустимое время запуска.")
    p = psutil.Process(pid)
    if p.name().casefold() in SYSTEM_WINDOW_PROCESSES:
        raise ValueError("Системное окно нельзя закрыть.")
    if abs(p.create_time() - started) > 0.01:
        raise ValueError("Приложение уже изменилось.")
    windows = [hwnd for hwnd, owner, _ in visible_windows() if owner == pid]
    if not windows:
        raise ValueError("У приложения больше нет открытых окон.")
    import ctypes
    from ctypes import wintypes
    user = ctypes.WinDLL("user32", use_last_error=True)
    user.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    user.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    user.PostMessageW.restype = wintypes.BOOL
    sent = 0
    for hwnd in windows:
        owner = wintypes.DWORD()
        user.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if owner.value == pid and abs(p.create_time() - float(started)) <= 0.01:
            sent += bool(user.PostMessageW(hwnd, 0x0010, 0, 0))
    if not sent:
        raise OSError("Windows не приняла запрос закрытия окна.")
    return f"Запрос закрытия: {p.name()} ({sent})"

class State:
    def __init__(self,cfg):
        self.cfg=cfg
        self.lock=threading.Lock()
        self.snapshot=None
        self.last_sample=None
        self.history=TelemetryHistory()
        self.processes=[]
        self.last_net=None
        self.events=[]
        self.stop=threading.Event()
    def sample(self):
        cpu=psutil.cpu_percent(interval=None)
        mem=psutil.virtual_memory()
        net=psutil.net_io_counters()
        stamp=time.monotonic()
        down=up=None
        if self.last_net:
            last,rx,tx=self.last_net
            dt=stamp-last
            if dt>0: down=max(0,(net.bytes_recv-rx)/dt); up=max(0,(net.bytes_sent-tx)/dt)
        self.last_net=(stamp,net.bytes_recv,net.bytes_sent)
        disks=[]
        for d in psutil.disk_partitions():
            try:
                u=psutil.disk_usage(d.mountpoint)
                disks.append({"name":d.mountpoint,"used":u.used,"total":u.total,"percent":u.percent})
            except (OSError,PermissionError): pass
        interfaces=psutil.net_if_stats()
        active=[k for k,v in interfaces.items() if v.isup and not k.lower().startswith(("loopback","lo"))]
        vpn=[k for k in active if any(x in k.lower() for x in ("amnezia","wireguard","wg","wintun","tailscale","hiddify","tun","tap","openvpn"))]
        procs=[]
        allowed={str(x).lower() for x in self.cfg["allow_stop"]}
        for p in psutil.process_iter(["pid","name","cpu_percent","memory_info","create_time"]):
            try:
                i=p.info
                procs.append({"pid":i["pid"],"name":i["name"] or "—","cpu":round(i["cpu_percent"] or 0,1),"ram":i["memory_info"].rss if i["memory_info"] else 0,"started":i["create_time"],"stoppable":(i["name"] or "").lower() in allowed and i["pid"]!=os.getpid()})
            except (psutil.Error,KeyError): pass
        try:
            opened=running_apps(visible_windows(), procs)
        except OSError:
            opened=None
        s={"running_apps":opened,"close_apps_enabled":bool(self.cfg["allow_close_apps"] and os.name=="nt"),"device":self.cfg["device_name"],"host":platform.node(),"os":platform.platform(),"version":VERSION,"at":int(time.time()),"uptime":int(time.time()-psutil.boot_time()),"cpu":{"percent":cpu,"cores":psutil.cpu_count()},"ram":{"total":mem.total,"used":mem.total-mem.available,"percent":mem.percent},"gpu":run_gpu(),"disks":disks,"network":{"download":down,"upload":up,"interfaces":active,"vpn_interfaces":vpn},"power_enabled":bool(self.cfg["allow_power"] and os.name=="nt")}
        with self.lock:
            self.snapshot=s
            self.last_sample=time.monotonic()
            self.history.record(s, self.last_sample)
            self.processes=sorted(procs,key=lambda x:(x["cpu"],x["ram"]),reverse=True)
    def loop(self):
        while not self.stop.is_set():
            try: self.sample()
            except Exception as e: print("Sampling error:",e,flush=True)
            self.stop.wait(2)
    def log(self,action,result):
        with self.lock:
            self.events.insert(0,{"at":int(time.time()),"action":action,"result":result})
            del self.events[50:]
    def apps(self):
        return [{"id":str(a["id"]),"name":str(a["name"])} for a in self.cfg["apps"] if all(k in a for k in ("id","name","path"))]
    def action(self,body):
        action=body.get("action")
        if action=="launch":
            matches=[a for a in self.cfg["apps"] if str(a.get("id"))==body.get("id")]
            if len(matches)!=1: raise ValueError("Приложение не разрешено.")
            a=matches[0]
            cmd=[str(a["path"]), *[str(x) for x in a.get("args",[])]]
            if not Path(cmd[0]).is_absolute() or not Path(cmd[0]).is_file(): raise ValueError("Исполняемый файл недоступен.")
            subprocess.Popen(cmd,shell=False,creationflags=getattr(subprocess,"CREATE_NEW_PROCESS_GROUP",0))
            return f"Запуск: {a.get('name',a['id'])}"
        if action=="stop":
            if body.get("confirm") is not True: raise ValueError("Подтверждение обязательно.")
            p=psutil.Process(int(body["pid"]))
            allowed={str(x).lower() for x in self.cfg["allow_stop"]}
            if p.pid==os.getpid() or p.pid<=4 or p.name().lower() not in allowed: raise ValueError("Завершение этого процесса не разрешено.")
            if abs(p.create_time()-float(body["started"]))>0.01: raise ValueError("Процесс уже изменился.")
            name=p.name()
            p.terminate()
            return f"Отправлено завершение: {name}"
        if action=="close_app":
            if not self.cfg["allow_close_apps"]: raise ValueError("Закрытие приложений отключено.")
            if body.get("confirm") is not True: raise ValueError("Подтверждение обязательно.")
            return close_app(body["pid"],body["started"])
        if action in ("shutdown","restart","lock"):
            if not self.cfg["allow_power"] or os.name!="nt": raise ValueError("Управление питанием отключено в агенте.")
            if body.get("confirm") is not True: raise ValueError("Подтверждение обязательно.")
            if action=="lock":
                import ctypes
                if not ctypes.windll.user32.LockWorkStation(): raise OSError("Не удалось заблокировать экран.")
                return "Запрошена блокировка"
            executable=Path(os.environ.get("SystemRoot",r"C:\Windows"))/"System32"/"shutdown.exe"
            subprocess.run([str(executable),"/s" if action=="shutdown" else "/r","/t","30"],check=True,timeout=5,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
            return "Выключение через 30 сек." if action=="shutdown" else "Перезагрузка через 30 сек."
        if action=="cancel_power":
            if not self.cfg["allow_power"] or os.name!="nt": raise ValueError("Управление питанием отключено.")
            subprocess.run([str(Path(os.environ.get("SystemRoot",r"C:\Windows"))/"System32"/"shutdown.exe"),"/a"],check=True,timeout=5,creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
            return "Выключение/перезагрузка отменены"
        raise ValueError("Неизвестная команда.")

class Handler(BaseHTTPRequestHandler):
    server_version="RELAY"
    def log_message(self,fmt,*args): pass
    def headers_common(self):
        self.send_header("X-Content-Type-Options","nosniff")
        self.send_header("Referrer-Policy","no-referrer")
        self.send_header("X-Frame-Options","DENY")
        self.send_header("Content-Security-Policy","default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'")
    def json(self,status,data):
        b=json.dumps(data,ensure_ascii=False).encode()
        self.send_response(status);self.headers_common();self.send_header("Content-Type","application/json; charset=utf-8");self.send_header("Cache-Control","no-store");self.send_header("Content-Length",str(len(b)));self.end_headers();self.wfile.write(b)
    def auth(self):
        header=self.headers.get("Authorization","")
        return hmac.compare_digest(header.encode(),("Bearer "+self.server.state.cfg["token"]).encode())
    def do_GET(self):
        route=self.path.split("?",1)[0]
        if route.startswith("/api/"):
            if not self.auth(): return self.json(401,{"error":"Нужен корректный ключ подключения."})
            s=self.server.state
            with s.lock:
                now=time.monotonic()
                if route=="/api/history":
                    result=s.history.export(now)
                elif route=="/api/status":
                    result=s.snapshot if s.last_sample is not None and now-s.last_sample <= STATUS_MAX_AGE else None
                else:
                    result={"/api/processes":s.processes,"/api/apps":s.apps(),"/api/events":s.events}.get(route)
            if result is None: return self.json(503 if route=="/api/status" else 404,{"error":"Данные пока недоступны."})
            return self.json(200,result)
        name="index.html" if route=="/" else route.lstrip("/")
        if "/" in name or "\\" in name or name.startswith("."): return self.send_error(404)
        f=STATIC/name
        if not f.is_file() or f.suffix not in MIME: return self.send_error(404)
        b=f.read_bytes();self.send_response(200);self.headers_common();self.send_header("Content-Type",MIME[f.suffix]);self.send_header("Cache-Control","no-cache");self.send_header("Content-Length",str(len(b)));self.end_headers();self.wfile.write(b)
    def do_POST(self):
        if self.path!="/api/action": return self.json(404,{"error":"Маршрут не найден."})
        if not self.auth(): return self.json(401,{"error":"Неверный ключ."})
        if self.headers.get("Content-Type","").split(";")[0]!="application/json": return self.json(415,{"error":"Ожидается JSON."})
        try:
            n=int(self.headers.get("Content-Length","0"))
            if not 0<n<=4096: raise ValueError("Некорректный запрос.")
            b=json.loads(self.rfile.read(n))
            if not isinstance(b,dict): raise ValueError("Некорректный запрос.")
            msg=self.server.state.action(b)
            self.server.state.log(str(b.get("action")),msg)
            return self.json(200,{"message":msg})
        except (ValueError,KeyError,TypeError,psutil.Error,OSError,subprocess.SubprocessError) as e:
            self.server.state.log("Ошибка команды",str(e))
            return self.json(400,{"error":str(e)})

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--bind",default="127.0.0.1");parser.add_argument("--port",default=8765,type=int)
    parser.add_argument("--cert");parser.add_argument("--key");parser.add_argument("--config",type=Path,default=CONFIG)
    a=parser.parse_args()
    if bool(a.cert)!=bool(a.key): parser.error("Нужны одновременно --cert и --key")
    if a.bind not in ("127.0.0.1","localhost") and not a.cert: parser.error("Внешний bind требует HTTPS. Используйте доверенный сертификат или HTTPS reverse proxy к loopback.")
    cfg=load_config(a.config);state=State(cfg)
    server=ThreadingHTTPServer((a.bind,a.port),Handler);server.state=state
    if a.cert:
        ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);ctx.minimum_version=ssl.TLSVersion.TLSv1_2;ctx.load_cert_chain(a.cert,a.key);server.socket=ctx.wrap_socket(server.socket,server_side=True)
    threading.Thread(target=state.loop,daemon=True).start()
    print(f"RELAY {VERSION} | {'https' if a.cert else 'http'}://{a.bind}:{a.port}",flush=True)
    print("Ключ указан в локальном config.json. Не передавайте его третьим лицам.",flush=True)
    try:server.serve_forever()
    except KeyboardInterrupt:pass
    finally:state.stop.set();server.server_close()
if __name__=="__main__":main()
