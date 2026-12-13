"""Infinitum product UI is black, white and grey only."""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
UI_DIRS = ("cumulus-id/static", "infinitum-common/static", "veil-chrome/src", "veil-browser/src")
# The widest channel spread among the house greys (cool inks such as #52606b).
MAX_SPREAD = 32

HEX = re.compile(r"(?<![&\w])#([0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})\b")
RGB = re.compile(r"rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)")
NAMED = re.compile(r"(?:color|background|border|outline|fill|stroke)[a-z-]*\s*:[^;{}]*"
                   r"(?<![\w-])(?:red|blue|green|orange|yellow|purple|pink|teal)(?![\w-])")


def accents(line):
    found = []
    for m in HEX.finditer(line):
        h = m[1] if len(m[1]) >= 6 else "".join(c * 2 for c in m[1])
        channels = [int(h[i:i + 2], 16) for i in (0, 2, 4)]
        if max(channels) - min(channels) > MAX_SPREAD:
            found.append(m[0])
    for m in RGB.finditer(line):
        channels = [int(c) for c in m.groups()]
        if max(channels) - min(channels) > MAX_SPREAD:
            found.append(m[0])
    return found + [m[0] for m in NAMED.finditer(line)]


def test_accent_detector():
    assert accents("a { color: #1f5fd6; border: 1px solid red }")
    assert accents("background: rgba(255, 244, 214, .5)")
    assert not accents("--ink: #111820; --quiet: #52606b; color: #fff; &#8482; white-space: pre")


def test_product_ui_has_no_accent_colours():
    files = [f for d in UI_DIRS for f in (ROOT / d).rglob("*")
             if f.suffix in {".css", ".html", ".svg", ".js", ".mjs"}]
    assert any(f.name == "cid.css" for f in files)
    bad = [f"{f.relative_to(ROOT).as_posix()}:{n}: {a}"
           for f in sorted(files)
           for n, line in enumerate(f.read_text(encoding="utf-8").splitlines(), 1)
           for a in accents(line)]
    assert bad == []
