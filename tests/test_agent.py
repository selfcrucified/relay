import json, tempfile, threading, unittest, urllib.request, urllib.error, sys, os
from unittest.mock import patch
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import agent

class TestRelay(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp=tempfile.TemporaryDirectory()
        path=Path(cls.temp.name)/"config.json"
        cls.cfg=agent.load_config(path)
        cls.state=agent.State(cls.cfg)
        cls.state.sample()
        cls.server=agent.ThreadingHTTPServer(("127.0.0.1",0),agent.Handler)
        cls.server.state=cls.state
        cls.thread=threading.Thread(target=cls.server.serve_forever,daemon=True);cls.thread.start()
        cls.base=f"http://127.0.0.1:{cls.server.server_port}"
    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown();cls.server.server_close();cls.thread.join();cls.temp.cleanup()
    def request(self,path,auth=True,body=None):
        data=json.dumps(body).encode() if body is not None else None
        headers={"Authorization":"Bearer "+self.cfg["token"]} if auth else {}
        if data:headers["Content-Type"]="application/json"
        req=urllib.request.Request(self.base+path,data=data,headers=headers)
        try:
            with urllib.request.urlopen(req,timeout=5) as r:return r.status,r.read(),r.headers
        except urllib.error.HTTPError as e:return e.code,e.read(),e.headers
    def test_auth_required(self):
        for p in ("/api/status","/api/processes","/api/apps","/api/events","/api/history"):
            self.assertEqual(self.request(p,False)[0],401)
        self.assertEqual(self.request("/api/action",False,{"action":"shutdown","confirm":True})[0],401)
    def test_status(self):
        code,b,h=self.request("/api/status");data=json.loads(b)
        self.assertEqual(code,200);self.assertEqual(h["Cache-Control"],"no-store")
        self.assertIn("running_apps",data);self.assertIn("cpu",data);self.assertIn("ram",data);self.assertFalse(data["power_enabled"])
        self.assertEqual(data["device"],"Dude")
    def test_history(self):
        code,b,h=self.request("/api/history")
        self.assertEqual(code,200)
        self.assertEqual(h["Cache-Control"],"no-store")
        history=json.loads(b)
        self.assertEqual(history["interval"],10)
        self.assertEqual(history["window"],3600)
        self.assertTrue(history["points"])
        self.assertIn("cpu",history["points"][0])
    def test_stale_status(self):
        with self.state.lock:
            previous=self.state.last_sample
            self.state.last_sample-=agent.STATUS_MAX_AGE+1
        try:
            self.assertEqual(self.request("/api/status")[0],503)
        finally:
            with self.state.lock:
                self.state.last_sample=previous
    def test_processes(self):
        code,b,_=self.request("/api/processes")
        self.assertEqual(code,200);self.assertTrue(len(json.loads(b))>0)
    def test_power_defaults_denied(self):
        for action in ("shutdown","restart","lock","cancel_power"):
            self.assertEqual(self.request("/api/action",True,{"action":action,"confirm":True})[0],400)
    def test_arbitrary_commands_denied(self):
        for body in ({"action":"shell","command":"whoami"},{"action":"launch","id":"cmd"},{"action":"stop","pid":1,"started":0,"confirm":True},{"action":"stop","pid":1}):
            self.assertEqual(self.request("/api/action",True,body)[0],400)
    def test_running_apps_group_by_pid(self):
        processes=[{"pid":10,"name":"browser.exe","cpu":1.0,"ram":123,"started":5.0},
                   {"pid":11,"name":"background.exe","cpu":0.0,"ram":12,"started":6.0}]
        apps=agent.running_apps([(100,10,"Tab A"),(101,10,"Tab B"),(102,10,"Tab A"),(103,99,"Gone")],processes)
        self.assertEqual(len(apps),1)
        self.assertEqual(apps[0]["windows"],["Tab A","Tab B"])
        self.assertEqual(apps[0]["pid"],10)
    def test_close_confirmation(self):
        state=agent.State({**self.cfg,"allow_close_apps":True})
        with patch("agent.close_app",return_value="ok") as close:
            self.assertEqual(self.request("/api/action",True,{"action":"close_app","pid":123,"started":5,"confirm":True})[0],400)
            with self.assertRaises(ValueError):state.action({"action":"close_app","pid":123,"started":5})
            close.assert_not_called()
            self.assertEqual(state.action({"action":"close_app","pid":123,"started":5,"confirm":True}),"ok")
            close.assert_called_once_with(123,5)
    @unittest.skipUnless(os.name=="nt","Windows power commands")
    def test_power_commands_mocked(self):
        state=agent.State({**self.cfg,"allow_power":True})
        with patch("agent.subprocess.run") as run:
            for action,flag in (("shutdown","/s"),("restart","/r")):
                with self.assertRaises(ValueError):state.action({"action":action})
                state.action({"action":action,"confirm":True})
                self.assertEqual(run.call_args.args[0][1:],[flag,"/t","30"])
            state.action({"action":"cancel_power"})
            self.assertEqual(run.call_args.args[0][1:],["/a"])
    def test_pwa(self):
        for p in ("/","/app.js","/style.css","/manifest.webmanifest","/sw.js","/icon-192.png","/icon-512.png","/inter.woff2"):
            self.assertEqual(self.request(p,False)[0],200)
        self.assertEqual(self.request("/inter.woff2",False)[2]["Content-Type"],"font/woff2")
        for p in ("/config.json","/../config.json","/agent.py"):
            self.assertEqual(self.request(p,False)[0],404)
    def test_bad_json_shape(self):
        self.assertEqual(self.request("/api/action",True,["invalid"])[0],400)
    def test_first_run_token(self):
        self.assertGreaterEqual(len(self.cfg["token"]),32)
        self.assertEqual(agent.load_config(Path(self.temp.name)/"config.json")["token"],self.cfg["token"])
if __name__=="__main__":unittest.main()
