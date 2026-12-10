"""The fingerprint collector runs and returns every signal the diff relies on."""
import sys

import pytest

from conftest import browser_path


def _browser():
    return browser_path()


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


FULL = {"userAgent": "x", "timezone": "UTC", "screen": [1000, 1000], "canvas": "0" * 64, "webgl": {},
        "fonts": [], "apis": {"webrtc": "undefined"}, "mediaQueries": {}, "timerResolutionMs": 100}


@pytest.mark.parametrize("bad", [None, {}, [], "done", {k: v for k, v in FULL.items() if k != "canvas"}])
def test_missing_or_partial_results_never_pass_the_gate(root, bad):
    # A collector that never ran (or a browser that returned nothing) must not
    # read as "identical": two empty results have no differences.
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    assert fingerprint_diff.incomplete(bad, "veil")
    report = fingerprint_diff.report(bad, bad)
    assert report["identical"] is False
    assert fingerprint_diff.report(FULL, FULL)["identical"] is True


def test_empty_object_vs_missing_signal_is_a_difference(root):
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    assert [p["signal"] for p in fingerprint_diff.diff({"webgl": {}}, {})] == ["webgl"]


def test_ignore_covers_a_signal_group_but_not_its_neighbours(root, monkeypatch):
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    monkeypatch.setattr(fingerprint_diff, "IGNORE", {"apis": "test"})
    a = {"apis": {"webrtc": "undefined"}, "apisX": 1, "screen": [1]}
    b = {"apis": {"webrtc": "function", "battery": None}, "apisX": 2, "screen": [1]}
    assert [p["signal"] for p in fingerprint_diff.diff(a, b)] == ["apisX"]


def test_null_vs_missing_signal_is_a_difference(root):
    # A site can tell "this API reports null" from "this API isn't there".
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    problems = fingerprint_diff.diff({"apis": {"webrtc": "x", "battery": None}}, {"apis": {"webrtc": "x"}})
    assert [(p["signal"], p["veil"], p["upstream"]) for p in problems] == [("apis.battery", None, "(missing)")]
    assert fingerprint_diff.diff({"x": None}, {"x": None}) == []


def test_collector_server_is_quiet(root, capfd):
    # The gate's output is its verdict; per-request access logs on stderr
    # bury it (and Marionette fetches the page several times).
    import urllib.request
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff
    server, url = fingerprint_diff.serve_collector()
    try:
        with urllib.request.urlopen(url, timeout=10) as r:
            assert r.status == 200 and b"__veilFingerprint" in r.read()
    finally:
        server.shutdown()
        server.server_close()
    assert capfd.readouterr().err == ""


# Tor Browser clamps performance.now() to 100 ms, and a browser may block
# canvas reads. Neither may hang the collector or make the result random.
_COARSE_TIMER_AND_BLOCKED_CANVAS = """
(() => {
  const now = performance.now.bind(performance);
  performance.now = () => Math.floor(now() / 100) * 100;
  HTMLCanvasElement.prototype.toDataURL = () => {
    throw new DOMException("blocked", "SecurityError");
  };
})();
"""


@pytest.mark.skipif(_browser() is None, reason="no headless Chrome/Chromium available")
def test_collector_handles_coarse_timer_and_blocked_canvas(root):
    from playwright.sync_api import sync_playwright
    sys.path.insert(0, str(root / "veil-qa" / "browser"))
    import fingerprint_diff

    server, url = fingerprint_diff.serve_collector()
    try:
        with sync_playwright() as p:
            b = p.chromium.launch(executable_path=_browser(), args=["--no-sandbox"])
            try:
                page = b.new_page()
                page.add_init_script(_COARSE_TIMER_AND_BLOCKED_CANVAS)
                page.goto(url)
                page.wait_for_function("document.title === 'done'", timeout=30000)
                fp = page.evaluate("window.__veilFingerprint")
            finally:
                b.close()
    finally:
        server.shutdown()
        server.server_close()

    assert fp["canvas"] == "error:SecurityError"
    # The tick, not "no tick seen" (null) on most runs and 100 on a few.
    assert fp["timerResolutionMs"] == 100
    assert fingerprint_diff.incomplete(fp, "veil") == []
