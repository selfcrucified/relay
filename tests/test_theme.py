"""HX Noire design contract for the PWA shell."""
import json
import re
import unittest
from pathlib import Path

STATIC = Path(__file__).resolve().parents[1] / "static"


class ThemeTests(unittest.TestCase):
    def test_hx_noire_palette(self):
        css = (STATIC / "style.css").read_text(encoding="utf-8")
        tokens = dict(re.findall(r"--(hx-[\w-]+):\s*(#[0-9A-Fa-f]{6})\s*;", css))
        expected = {
            "hx-bg": "#050505", "hx-surface": "#111111", "hx-header": "#161616",
            "hx-raised": "#202020", "hx-hover": "#252525", "hx-border": "#343434",
            "hx-selected": "#393939", "hx-text": "#F5F5F5", "hx-muted": "#C4C4C4",
            "hx-disabled": "#777777", "hx-red": "#DC646E", "hx-red-hover": "#E47E86",
            "hx-red-deep": "#9D404A", "hx-red-deep-hover": "#AC4953",
            "hx-success": "#80D5A2", "hx-danger": "#FF929B", "hx-warning": "#D6B66C",
            "hx-info": "#9BBCF5",
        }
        for token, color in expected.items():
            self.assertEqual(tokens.get(token), color)
        # Component rules must use palette variables rather than independent colors.
        components = css.split("* { box-sizing:", 1)[1]
        self.assertNotRegex(components, r"#[0-9A-Fa-f]{3,8}\b")

    def test_mobile_dimensions_and_motion(self):
        css = (STATIC / "style.css").read_text(encoding="utf-8")
        for rule in ("--control-height: 38px", "--control-radius: 11px",
                     "--screen-time: .22s", "--icon-time: .26s",
                     "--press-time: .15s", "startupCaretSequence 1.8s",
                     "prefers-reduced-motion: reduce"):
            self.assertIn(rule, css)
        html = (STATIC / "index.html").read_text(encoding="utf-8")
        self.assertIn('content="#050505"', html)
        self.assertIn('class="wordmark-caret"', html)
        manifest = json.loads((STATIC / "manifest.webmanifest").read_text(encoding="utf-8"))
        self.assertEqual(manifest["theme_color"], "#050505")
        self.assertEqual(manifest["background_color"], "#050505")
