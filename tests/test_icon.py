"""RELAY logo follows the approved HX Noire geometry."""
import json
import struct
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
STATIC = ROOT / "static"
DOCS = ROOT / "docs"


class IconTest(unittest.TestCase):
    def test_geometry(self):
        spec = json.loads((DOCS / "logo-geometry.json").read_text(encoding="utf-8"))
        self.assertEqual(spec["font_version_metadata"], "Version 4.001;git-9221beed3")
        self.assertEqual(spec["axes"], {"wght": 900, "opsz": 32})
        geo = spec["icon"]
        self.assertEqual(geo["cap_height_px"], 620)
        self.assertEqual(geo["dot_diameter_px"], 164)
        self.assertEqual(geo["gap_px"], 48)
        self.assertEqual(geo["group_bottom_px"], 822)
        self.assertAlmostEqual(geo["group_left_px"] + geo["group_right_px"], 1024)
        self.assertAlmostEqual(geo["group_top_px"] + geo["group_bottom_px"], 1024)
        self.assertAlmostEqual(geo["dot_cx"] - 82 - geo["group_left_px"] - geo["glyph_width_px"], 48)
        svg = ET.parse(DOCS / "logo.svg").getroot()
        ns = {"s": "http://www.w3.org/2000/svg"}
        self.assertEqual(svg.attrib["viewBox"], "0 0 1024 1024")
        self.assertEqual(svg.find("s:rect", ns).attrib["fill"], "#050505")
        self.assertEqual(svg.find("s:path", ns).attrib["fill"], "#F5F5F5")
        dot = svg.find("s:circle", ns).attrib
        self.assertEqual(dot["fill"], "#DC646E")
        self.assertAlmostEqual(float(dot["cx"]), geo["dot_cx"])
        self.assertEqual(float(dot["cy"]) + float(dot["r"]), 822)
        self.assertEqual(float(dot["r"]), 82)

    def test_pwa_icons(self):
        for file, size in [(STATIC / "icon-192.png", 192), (STATIC / "icon-512.png", 512), (DOCS / "logo.png", 1024)]:
            data = file.read_bytes()
            self.assertEqual(data[:8], b"\x89PNG\r\n\x1a\n")
            self.assertEqual(struct.unpack(">II", data[16:24]), (size, size))
        manifest = json.loads((STATIC / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertEqual([icon["src"] for icon in manifest["icons"]], ["/icon-192.png", "/icon-512.png"])
        html = (STATIC / "index.html").read_text(encoding="utf-8")
        self.assertIn('rel="icon" type="image/png" sizes="192x192" href="/icon-192.png"', html)
        self.assertIn('rel="apple-touch-icon" sizes="192x192" href="/icon-192.png"', html)
        self.assertIn("relay-shell-0.2.2-icon-1", (STATIC / "sw.js").read_text(encoding="utf-8"))
