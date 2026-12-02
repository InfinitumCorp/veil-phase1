"""The fingerprint collector runs and returns every signal the diff relies on."""
import shutil
import sys

import pytest

from _platform import find_chrome


def _browser():
    return find_chrome()


@pytest.mark.skipif(_browser() is None, reason="no headless Chrome/Chromium available")
def test_collector_returns_all_signals(root):
    from playwright.sync_api import sync_playwright
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff

    server, url = fingerprint_diff.serve_collector()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path=_browser(), args=["--no-sandbox"])
            page = b.new_page()
            page.goto(url)
            page.wait_for_function("document.title === 'done'", timeout=30000)
            fp = page.evaluate("window.__veilFingerprint")
            b.close()
    finally:
        server.shutdown()

    for key in ("userAgent", "timezone", "screen", "canvas", "webgl", "fonts", "apis",
                "mediaQueries", "timerResolutionMs"):
        assert key in fp, key
    assert len(fp["canvas"]) == 64


def test_diff_flags_every_difference(root):
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    a = {"userAgent": "x", "apis": {"webrtc": "undefined"}, "screen": [1000, 1000]}
    b = {"userAgent": "x", "apis": {"webrtc": "function"}, "screen": [1000, 1000]}
    problems = fingerprint_diff.diff(a, b)
    assert [p["signal"] for p in problems] == ["apis.webrtc"]
    assert fingerprint_diff.diff(a, a) == []


BUILD = {"platformVersion": "153.4.0", "torBrowserVersion": "16.0.2", "os": "Linux",
         "securityLevel": 4, "resistFingerprinting": True, "locale": "en-US"}


def test_runs_of_different_releases_or_levels_are_not_compared(root):
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    assert fingerprint_diff.comparable(BUILD, dict(BUILD)) == []
    safest = dict(BUILD, securityLevel=1)
    assert fingerprint_diff.comparable(BUILD, safest) == ["securityLevel: veil=4 upstream=1"]
    older = dict(BUILD, torBrowserVersion="16.0.1", platformVersion="153.3.0")
    assert [m.split(":")[0] for m in fingerprint_diff.comparable(BUILD, older)] == \
        ["platformVersion", "torBrowserVersion"]
    blank = {k: None for k in BUILD}
    assert "securityLevel: not reported by either browser" in fingerprint_diff.comparable(blank, blank)


def test_build_info_script_reads_every_comparable_fact(root):
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    for key in fingerprint_diff.COMPARABLE:
        assert f"{key}:" in fingerprint_diff.BUILD_INFO_JS, key
