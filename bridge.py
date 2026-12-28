"""Outbound authenticated RELAY connection; forwards only fixed local API routes."""
from __future__ import annotations
import json
import logging
import re
import ssl
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CONFIG = ROOT / "bridge-config.json"
LOCAL_CONFIG = ROOT / "config.json"
GET_PATHS = frozenset(("/api/status", "/api/processes", "/api/apps", "/api/events", "/api/history"))
MAX_REQUEST = 4096
MAX_RESPONSE = 2 * 1024 * 1024
ID_RE = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$", re.I)

def load_bridge_config(path=CONFIG):
    cfg = json.loads(path.read_text(encoding="utf-8-sig"))
    url = urllib.parse.urlsplit(cfg["url"])
    if (url.scheme != "wss" or not url.hostname or url.username or url.password or
        url.path != "/bridge" or url.query or url.fragment or not url.hostname.endswith(".workers.dev")):
        raise ValueError("Bridge URL must be a WSS workers.dev /bridge endpoint.")
    for key in ("agent_key",):
        if not isinstance(cfg.get(key), str) or len(cfg[key]) < 32:
            raise ValueError("Missing or short bridge token.")
    port = cfg.get("local_port",8766)
    if type(port) is not int or not 1 <= port <= 65535: raise ValueError("Invalid local port.")
    return cfg

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl): return None

class LocalForwarder:
    def __init__(self, port, local_token, opener=None):
        self.base = f"http://127.0.0.1:{port}"
        self.token = local_token
        # Always use loopback directly; don't inherit system HTTP proxy settings.
        self.opener = opener or urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    def forward(self, message):
        if not isinstance(message, dict): return None
        request_id=message.get("id")
        if not isinstance(request_id,str) or not ID_RE.fullmatch(request_id):return None
        def reply(status,data):return {"id":request_id,"status":status,"data":data}
        method,path=message.get("method"),message.get("path")
        if not isinstance(path,str) or not ((method=="GET" and path in GET_PATHS) or (method=="POST" and path=="/api/action")):
            return reply(404,{"error":"Недопустимый маршрут."})
        body=message.get("body")
        headers={"Authorization":"Bearer "+self.token}
        encoded=None
        if method=="POST":
            if not isinstance(body,dict):return reply(400,{"error":"Некорректная команда."})
            encoded=json.dumps(body,ensure_ascii=False).encode("utf-8")
            if len(encoded)>MAX_REQUEST:return reply(400,{"error":"Слишком большая команда."})
            headers["Content-Type"]="application/json"
        elif body is not None:return reply(400,{"error":"Тело GET не разрешено."})
        request=urllib.request.Request(self.base+path,data=encoded,method=method,headers=headers)
        try:
            try: response=self.opener.open(request,timeout=8)
            except urllib.error.HTTPError as error:response=error
            with response:
                status=response.status
                if status not in (200,400,401,404,415,503):return reply(503,{"error":"Локальный агент вернул неожиданный статус."})
                raw=response.read(MAX_RESPONSE+1)
                if len(raw)>MAX_RESPONSE:return reply(503,{"error":"Ответ локального агента слишком большой."})
                data=json.loads(raw)
                return reply(status,data)
        except (OSError,ValueError,TypeError):
            return reply(503,{"error":"Локальный агент недоступен."})

def main():
    import websocket
    logging.basicConfig(level=logging.INFO,format="%(asctime)s %(levelname)s %(message)s")
    cfg=load_bridge_config()
    local=json.loads(LOCAL_CONFIG.read_text(encoding="utf-8-sig"))
    forwarder=LocalForwarder(cfg.get("local_port",8766),local["token"])
    def on_message(ws, raw):
        if not isinstance(raw,str) or len(raw)>MAX_REQUEST+512:return
        try:message=json.loads(raw)
        except ValueError:return
        result=forwarder.forward(message)
        if result is not None:
            try:ws.send(json.dumps(result,ensure_ascii=False,separators=(",",":")))
            except (OSError,websocket.WebSocketException):pass
    def on_open(_):logging.info("Remote bridge connected.")
    def on_error(_,error):logging.warning("Remote bridge error: %s",type(error).__name__)
    def on_close(*_):logging.info("Remote bridge disconnected.")
    backoff=2
    while True:
        started=time.monotonic()
        app=websocket.WebSocketApp(cfg["url"],header={"Authorization":"Bearer "+cfg["agent_key"]},
            on_message=on_message,on_open=on_open,on_error=on_error,on_close=on_close)
        try:
            app.run_forever(ping_interval=30,ping_timeout=10,sslopt={"cert_reqs":ssl.CERT_REQUIRED,"check_hostname":True})
        except (OSError,websocket.WebSocketException):logging.warning("Bridge transport unavailable.")
        if time.monotonic()-started>60:backoff=2
        time.sleep(backoff)
        backoff=min(60,backoff*2)
if __name__=="__main__":main()
