#!/usr/bin/env python3
"""Compare what websites can see in VEIL vs stock Tor Browser.

Gate 2 of Phase I. Runs the same collector page in both browsers, at the
same security level and window size, and fails if any signal differs.

    fingerprint_diff.py --veil PATH/TO/veil --upstream PATH/TO/tor-browser \
        [--profile-veil DIR] [--profile-upstream DIR] [--out report.json]

Needs: geckodriver on PATH and `pip install selenium`. Both browsers are
driven over Marionette with their own bundled profile, so Tor settings are
the real ones. The collector is served from 127.0.0.1, which Tor Browser
allows without a Tor connection, so the test runs offline.

Known-volatile signals (none today) go in IGNORE with a written reason.
"""
from __future__ import annotations

import argparse
import functools
import http.server
import json
import sys
import threading
from pathlib import Path

HERE = Path(__file__).resolve().parent

# Signals allowed to differ, each with the reason. Keep this empty unless a
# security reviewer signs off: every entry is a way to tell VEIL users apart.
IGNORE: dict[str, str] = {}

# Top-level signals collector.html always reports. A result without them means
# the collector didn't run (or the browser blocked it), which is never a pass.
REQUIRED = ("userAgent", "timezone", "screen", "canvas", "webgl", "fonts", "apis",
            "mediaQueries", "timerResolutionMs")


class _QuietHandler(http.server.SimpleHTTPRequestHandler):
    # Set on the class: an attribute on a functools.partial never reaches the
    # handler instances, so per-request access logs would bury the verdict.
    def log_message(self, *args, **kwargs):
        pass


def serve_collector() -> tuple[http.server.ThreadingHTTPServer, str]:
    handler = functools.partial(_QuietHandler, directory=str(HERE))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, f"http://127.0.0.1:{server.server_address[1]}/collector.html"


def collect(binary: Path, profile: Path | None, url: str) -> dict:
    from selenium import webdriver
    from selenium.webdriver.firefox.options import Options
    from selenium.webdriver.support.ui import WebDriverWait

    opts = Options()
    opts.binary_location = str(binary)
    if profile:
        opts.profile = str(profile)
    opts.add_argument("-headless")
    driver = webdriver.Firefox(options=opts)
    try:
        driver.set_window_size(1000, 1000)
        driver.get(url)
        WebDriverWait(driver, 60).until(lambda d: d.title == "done")
        return driver.execute_script("return window.__veilFingerprint;")
    finally:
        driver.quit()


def flatten(obj, prefix="") -> dict:
    out = {}
    # An empty object is a value of its own ({} differs from "missing").
    if isinstance(obj, dict) and (obj or not prefix):
        for k, v in obj.items():
            out.update(flatten(v, f"{prefix}{k}."))
    else:
        out[prefix.rstrip(".")] = obj
    return out


def ignored(key: str) -> bool:
    """An IGNORE entry covers that signal and, for a group such as "apis",
    every signal inside it: diff() compares flattened keys ("apis.webrtc"),
    so an exact lookup let an ignored group fail the gate anyway."""
    return any(key == name or key.startswith(name + ".") for name in IGNORE)


def diff(veil: dict, upstream: dict) -> list[dict]:
    a, b = flatten(veil), flatten(upstream)
    problems = []
    for key in sorted(set(a) | set(b)):
        if ignored(key):
            continue
        # Present-but-null and missing are different signals: compare presence
        # too, not just .get(), which reads both as None.
        if (key in a) != (key in b) or a.get(key) != b.get(key):
            problems.append({"signal": key, "veil": a.get(key, "(missing)"), "upstream": b.get(key, "(missing)")})
    return problems


def incomplete(fp, who: str) -> list[dict]:
    """Problems that make a collector result unusable as evidence."""
    if not isinstance(fp, dict):
        return [{"signal": "(result)", who: f"collector returned {type(fp).__name__}, not an object"}]
    return [{"signal": key, who: "(missing)"} for key in REQUIRED if key not in fp]


def report(veil, upstream) -> dict:
    problems = incomplete(veil, "veil") + incomplete(upstream, "upstream")
    if not problems:
        problems = diff(veil, upstream)
    return {"identical": not problems, "differences": problems,
            "veil": veil, "upstream": upstream, "ignored": IGNORE}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--veil", type=Path, required=True)
    ap.add_argument("--upstream", type=Path, required=True)
    ap.add_argument("--profile-veil", type=Path)
    ap.add_argument("--profile-upstream", type=Path)
    ap.add_argument("--out", type=Path)
    args = ap.parse_args(argv)

    server, url = serve_collector()
    try:
        veil = collect(args.veil, args.profile_veil, url)
        upstream = collect(args.upstream, args.profile_upstream, url)
    finally:
        server.shutdown()

    result = report(veil, upstream)
    problems = result["differences"]
    if args.out:
        args.out.write_text(json.dumps(result, indent=2), encoding="utf-8", newline="\n")
    for p in problems:
        print(f"DIFFERS {p['signal']}: veil={p.get('veil')!r} upstream={p.get('upstream')!r}")
    print("IDENTICAL to upstream Tor Browser" if not problems
          else f"FAIL: {len(problems)} signal(s) let a site tell VEIL apart")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
