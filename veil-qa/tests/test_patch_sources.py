"""The pending patch series installs exactly VEIL's sources.

VEIL's browser modules and start page live in veil-browser/src and
veil-chrome/src; the patches carry copies of them into tor-browser. A fix made
to a source file but not recut into its patch never reaches a built browser,
so apply the whole series (only the files VEIL owns, which need no upstream
tree) and require each result to equal its source byte for byte.
"""
import re
import shutil
import subprocess

import pytest

import cut_patches

PREFIX = "browser/components/veil/"


def source_for(root, target):
    """VEIL's source file for a path the patches create, or None."""
    rel = target[len(PREFIX):]
    if rel.startswith("content/"):
        content = rel[len("content/"):]
        candidates = [root / "veil-chrome" / "src" / content, root / "veil-browser" / "src" / "glue" / content]
    else:
        candidates = [root / "veil-browser" / "src" / rel, root / "veil-browser" / "src" / "glue" / rel]
    return next((c for c in candidates if c.is_file()), None)


def owned_files(root, patches):
    owned = {}
    for p in patches:
        text = p.read_text(encoding="utf-8")
        for m in re.finditer(r"^diff --git a/(\S+) b/\S+\nnew file mode", text, re.M):
            target = m.group(1)
            if target.startswith(PREFIX):
                src = source_for(root, target)
                if src is not None:
                    owned[target] = src
    return owned


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_series_installs_the_sources(root, tmp_path):
    patches = sorted((root / "veil-browser" / "patches" / "pending").glob("0*.patch"))
    owned = owned_files(root, patches)
    assert len(owned) >= 20, owned                       # the modules, glue and start page
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "config", "core.autocrlf", "false"], check=True)
    includes = [f"--include={t}" for t in owned]
    for p in patches:
        data = p.read_bytes().replace(b"\r\n", b"\n")      # a CRLF checkout must not matter
        r = subprocess.run(["git", "-C", str(tmp_path), "apply", "--unidiff-zero", *includes, "-"],
                           input=data, capture_output=True)
        assert r.returncode == 0, (p.name, r.stderr.decode())
    stale = []
    for target, src in sorted(owned.items()):
        built = (tmp_path / target).read_bytes()
        expected = src.read_bytes().replace(b"\r\n", b"\n")
        if target.endswith("/home/home.html"):              # rewritten for about:veil-home
            expected = cut_patches.browser_home_html(expected.decode("utf-8")).encode("utf-8")
        if built != expected:
            stale.append(f"{target} differs from {src.relative_to(root).as_posix()}")
    assert not stale, "recut these patches from their sources:\n" + "\n".join(stale)


def test_start_page_loads_nothing_relative_in_the_browser(root):
    """about:veil-home has no base address a relative URL could resolve against."""
    html = cut_patches.browser_home_html((root / "veil-chrome" / "src" / "home" / "home.html").read_text(encoding="utf-8"))
    loads = re.findall(r'<(?:script|link)\b[^>]*?\b(?:src|href)="([^"]*)"', html)
    assert len(loads) == 6
    for url in loads:
        assert url.startswith(cut_patches.CONTENT_URL), url
        assert (url[len(cut_patches.CONTENT_URL):] in cut_patches.HOME_CONTENT), url
