"""End to end: the VEIL prototype with Cumulus://ID, SCALVS.ai and /CNDCTR/.

Starts the whole demo on free ports, then drives it in a real headless
browser: start page, Mail and Apps, @commands, Cumulus://ID sign-in for VEIL
and for an app (single sign-on), /CNDCTR/ scheduling and New identity.
"""
import json
import os
import shutil
import socket
import subprocess
import time

import pytest

from conftest import browser_path


def _browser():
    return browser_path()


def _free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def _start_demo(root, data_dir, env):
    ports = {k: _free_port() for k in ("cid", "scalvs", "cndctr", "veil")}
    # import() takes a URL: a bare C:\ path is not one, so pass a file:// URL.
    demo_url = (root / "veil-prototype" / "run-demo.mjs").as_uri()
    script = (f'import({json.dumps(demo_url)}).then(m => m.startDemo('
              f'{{dataDir: {json.dumps(str(data_dir))}, ports: {json.dumps(ports)}, quiet: true}}))'
              '.then(() => console.log("ready"))')
    proc = subprocess.Popen(["node", "-e", script], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                            encoding="utf-8", env=env)
    return proc, ports, proc.stdout.readline()


@pytest.fixture
def demo(root, tmp_path):
    env = {"PATH": "/usr/bin:/bin:/usr/local/bin", "HOME": str(tmp_path)}
    if os.name == "nt":  # Windows processes need these to start at all
        env.update({k: os.environ[k] for k in ("SYSTEMROOT", "PATH", "TEMP", "TMP") if k in os.environ})
    # A port found free can be taken by another process before the demo binds
    # it (busy CI or build machines): start again on fresh ports, a few times.
    for attempt in range(3):
        proc, ports, line = _start_demo(root, tmp_path, env)
        if "ready" in line:
            break
        rest = proc.stdout.read()
        proc.wait(timeout=10)
        if "EADDRINUSE" not in line + rest or attempt == 2:
            pytest.fail(line + rest)
    yield f"http://localhost:{ports['veil']}"
    proc.terminate()
    proc.wait(timeout=10)


@pytest.mark.skipif(_browser() is None or shutil.which("node") is None, reason="needs Chrome and Node")
def test_veil_prototype_end_to_end(demo):
    from playwright.sync_api import sync_playwright

    errors = []
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path=_browser(), args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 1440, "height": 900})
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("dialog", lambda d: d.accept())
        page.goto(demo)
        start = page.frame_locator(".pages iframe >> nth=0")
        panel = page.frame_locator("#panel-frame")

        # Start page: two panel apps at the bottom; Mail and Apps at the top.
        start.locator("#launcher .app-link >> nth=1").wait_for()
        assert start.locator("#launcher .app-link").all_inner_texts() == ["/CNDCTR/™", "SCALVS.ai™"]
        assert start.locator("#footer-links a").all_inner_texts() == ["FABRIC™"]
        assert start.locator("#mail").is_visible()
        start.locator("#apps-button").click()
        assert len(start.locator("#apps-panel .menu-app").all()) == 7

        # Apps menu: a panel app opens in the side panel.
        start.locator("#apps-panel .menu-app >> text=SCALVS.ai™").click()
        page.locator("#panel").wait_for(state="visible")
        assert page.locator("#panel-title").inner_text() == "SCALVS.ai™"
        page.click("#panel-close")
        assert page.locator("#panel").is_hidden()

        # @scalvs in the address bar opens SCALVS.ai with the question asked.
        page.click("#address")
        page.keyboard.type("@scalvs what is Tor?")
        assert "Ask SCALVS.ai™: what is Tor?" in page.locator("#suggest").inner_text()
        page.keyboard.press("Enter")
        panel.locator(".msg.user").wait_for()
        assert panel.locator(".msg.user").inner_text() == "what is Tor?"
        panel.locator(".msg.notice, .msg.app:not(.thinking)").first.wait_for()

        # Again while SCALVS.ai is open: only the #fragment changes, so the
        # page isn't reloaded (the first question stays), and it's still asked.
        page.fill("#address", "")
        page.click("#address")
        page.keyboard.type("@scalvs and onion services?")
        page.keyboard.press("Enter")
        panel.locator(".msg.user >> nth=1").wait_for()
        assert panel.locator(".msg.user").all_inner_texts() == ["what is Tor?", "and onion services?"]
        panel.locator(".msg.notice, .msg.app:not(.thinking)").nth(1).wait_for()

        # Sign In: register at Cumulus://ID and come back signed in.
        start.locator("#signin").click()
        cid = page.frame_locator(".pages iframe >> nth=1")
        cid.locator("text=Create a Cumulus://ID").click()
        cid.locator("input[name=name]").fill("Ada Lovelace")
        cid.locator("input[name=email]").fill("ada@infinitum.example")
        cid.locator("input[name=password]").fill("analytical engine 1843")
        cid.locator("input[name=confirm]").fill("analytical engine 1843")
        cid.locator("button[type=submit]").click()
        page.locator("#chip-text >> text=Signed in").wait_for()
        assert page.locator(".tab .title").all_inner_texts() == ["New tab"]   # sign-in tab closed itself
        page.locator(".tab >> nth=0").click()
        start.locator("#signin >> text=Signed in").wait_for()

        # @cndctr: the command waits for app sign-in, which is single sign-on (no password).
        page.click("#address")
        page.keyboard.type("@cndctr every weekday at 9 remind me to check the board")
        page.keyboard.press("Enter")
        panel.locator(".msg.notice").wait_for()
        panel.locator("#who button").click()                       # signs in right in the panel
        panel.locator("#who >> text=Ada Lovelace").wait_for(timeout=15000)
        panel.locator(".msg.app >> text=every weekday at 09:00").wait_for()
        assert "check the board" in panel.locator("#tasks").inner_text()

        # New identity: back to one fresh tab, signed out, panel closed.
        page.click("#new-identity")
        page.locator("#chip-text >> text=Anonymous").wait_for()
        assert page.locator(".tab .title").all_inner_texts() == ["New tab"]
        assert page.locator("#panel").is_hidden()
        b.close()

    assert errors == [], errors
