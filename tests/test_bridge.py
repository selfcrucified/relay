import io,json,sys,tempfile,unittest,urllib.error
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
import bridge

ID="12345678-1234-1234-1234-123456789abc"
class Response(io.BytesIO):
    status=200
class Opener:
    def __init__(self):self.calls=[]
    def open(self,request,timeout):
        self.calls.append(request)
        return Response(b'{"ok":true}')

class BridgeTests(unittest.TestCase):
    def setUp(self):
        self.opener=Opener();self.bridge=bridge.LocalForwarder(8766,"local-secret",self.opener)
    def msg(self,method,path,body=None):
        return {"id":ID,"method":method,"path":path,"body":body}
    def test_allowed_status(self):
        r=self.bridge.forward(self.msg("GET","/api/status"))
        self.assertEqual(r,{"id":ID,"status":200,"data":{"ok":True}})
        q=self.opener.calls[0];self.assertEqual(q.full_url,"http://127.0.0.1:8766/api/status")
        self.assertEqual(q.get_header("Authorization"),"Bearer local-secret")
    def test_history_read_only(self):
        self.assertEqual(self.bridge.forward(self.msg("GET","/api/history"))["status"],200)
        self.assertEqual(self.opener.calls[-1].full_url,"http://127.0.0.1:8766/api/history")
        self.assertEqual(self.bridge.forward(self.msg("POST","/api/history",{}))["status"],404)
        self.assertEqual(self.bridge.forward(self.msg("GET","/api/history?limit=1"))["status"],404)
    def test_allowed_action(self):
        r=self.bridge.forward(self.msg("POST","/api/action",{"action":"lock","confirm":True}))
        self.assertEqual(r["status"],200)
        self.assertEqual(json.loads(self.opener.calls[0].data),{"action":"lock","confirm":True})
    def test_ssrf_and_unrecognized_paths_rejected(self):
        for path in ["http://evil.test/api/status","//evil.test","/api/status?x=1","/config.json","/../api/status","/api/action"]:
            self.assertEqual(self.bridge.forward(self.msg("GET",path))["status"],404)
        self.assertFalse(self.opener.calls)
    def test_bad_id_and_oversized_body(self):
        self.assertIsNone(self.bridge.forward({"id":"wrong"}))
        self.assertEqual(self.bridge.forward(self.msg("POST","/api/action",{"x":"x"*5000}))["status"],400)
        self.assertFalse(self.opener.calls)
    def test_config(self):
        with tempfile.TemporaryDirectory() as td:
            p=Path(td)/"config.json"
            for bad in ["ws://test.workers.dev/bridge","wss://evil.test/bridge","wss://test.workers.dev/not-bridge","wss://test.workers.dev/bridge?token=bad"]:
                p.write_text(json.dumps({"url":bad,"agent_key":"x"*43}))
                with self.assertRaises(ValueError):bridge.load_bridge_config(p)
            p.write_text(json.dumps({"url":"wss://relay.example.workers.dev/bridge","agent_key":"x"*43}))
            self.assertEqual(bridge.load_bridge_config(p)["agent_key"],"x"*43)

if __name__=="__main__":unittest.main()
