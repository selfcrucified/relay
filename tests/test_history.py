import unittest
from agent import TelemetryHistory, HISTORY_INTERVAL, HISTORY_WINDOW

def snapshot(at, gpu=None):
    return {"at": at, "cpu": {"percent": 45.25}, "ram": {"percent": 70},
            "gpu": gpu, "network": {"download": None, "upload": 1024}}

class HistoryTest(unittest.TestCase):
    def test_interval_and_missing_values(self):
        h = TelemetryHistory()
        h.record(snapshot(100), 0)
        h.record(snapshot(105), 5)
        h.record(snapshot(110, {"percent": 33, "temperature": 51, "memory_used": 10, "memory_total": 20}), 10)
        points = h.export(10)["points"]
        self.assertEqual(len(points), 2)
        self.assertIsNone(points[0]["gpu"])
        self.assertIsNone(points[0]["vram"])
        self.assertIsNone(points[0]["down"])
        self.assertEqual(points[1]["vram"], 50)
        self.assertEqual(points[1]["temperature"], 51)
        self.assertEqual(set(points[1]), {"at","cpu","ram","gpu","vram","temperature","down","up"})

    def test_retention_and_bound(self):
        h = TelemetryHistory()
        for i in range(0, 8000, HISTORY_INTERVAL):
            h.record(snapshot(10000+i), i)
        p = h.export(7990)["points"]
        self.assertLessEqual(len(p), HISTORY_WINDOW // HISTORY_INTERVAL + 1)
        self.assertGreaterEqual(p[0]["at"], 10000+7990-HISTORY_WINDOW)
        self.assertEqual(h.export(12000)["points"], [])

    def test_clock_correction_and_bad_numbers(self):
        h = TelemetryHistory()
        h.record(snapshot(1000), 0)
        h.record(snapshot(900, {"percent": float("nan"), "temperature": -1, "memory_total": 0, "memory_used": 1}), 10)
        points=h.export(10)["points"]
        self.assertEqual(len(points),1)
        self.assertEqual(points[0]["at"],900)
        self.assertIsNone(points[0]["gpu"])
        self.assertIsNone(points[0]["temperature"])
        self.assertIsNone(points[0]["vram"])
