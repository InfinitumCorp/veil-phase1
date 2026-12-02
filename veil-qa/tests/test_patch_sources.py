"""The pending patch series carries today's VEIL sources.

cut_patches.py copies veil-browser/src (and its glue) into
browser/components/veil. When a module is edited and the series is not
recut, the browser would build from the old copy while the Node tests pass on
the new one. This test compares the blob id each module has after the last
patch that touches it with the git blob id of the source file.
"""
import hashlib
import re

import pytest

DIFF = re.compile(r"^diff --git a/(\S+) b/(\S+)\n(?:(?!diff --git).*\n)*?index [0-9a-f]+\.\.([0-9a-f]{40})", re.M)


def blob_id(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def final_blobs(root):
    blobs = {}
    pending = root / "veil-browser" / "patches" / "pending"
    for name in pending.joinpath("series").read_text(encoding="utf-8").split("\n"):
        if name and not name.startswith("#"):
            for _, path, blob in DIFF.findall(pending.joinpath(name).read_text(encoding="utf-8")):
                blobs[path] = blob
    return blobs


def sources(root):
    src = root / "veil-browser" / "src"
    return sorted(list(src.glob("*.sys.mjs")) + list((src / "glue").glob("*.sys.mjs")))


def test_parser_sees_the_component(root):
    blobs = final_blobs(root)
    assert "browser/components/veil/VeilCumulusID.sys.mjs" in blobs


@pytest.mark.parametrize("name", [p.name for p in sources(__import__("conftest").ROOT)])
def test_patched_module_matches_source(root, name):
    path = next(p for p in sources(root) if p.name == name)
    blob = final_blobs(root).get(f"browser/components/veil/{name}")
    if blob is None:
        pytest.skip(f"{name} is not installed by the pending series")
    assert blob == blob_id(path.read_bytes()), (
        f"{name} changed since the series was cut; recut with `make patches` "
        "(on Windows: VEIL_REPLAY_0001=<pending 0001 patch> cut_patches.py)")


CHROME_FILES = ["home/home.html", "home/home.js", "shared/bridge.js", "shared/veil.css",
                "i18n/i18n.js", "i18n/i18n.css", "i18n/start.js", "i18n/catalogs.js"]


@pytest.mark.parametrize("rel", CHROME_FILES)
def test_patched_start_page_matches_source(root, rel):
    blob = final_blobs(root).get(f"browser/components/veil/content/{rel}")
    assert blob, f"{rel} is not installed by the pending series"
    assert blob == blob_id((root / "veil-chrome" / "src" / rel).read_bytes()), (
        f"veil-chrome/src/{rel} changed since the series was cut; recut the patches")


def test_patched_browser_css_matches_source(root):
    blob = final_blobs(root).get("browser/components/veil/content/veil-browser.css")
    assert blob == blob_id((root / "veil-browser" / "src" / "glue" / "veil-browser.css").read_bytes())
