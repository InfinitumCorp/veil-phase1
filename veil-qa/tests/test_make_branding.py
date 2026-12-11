"""make_branding.py rebrands tb-<channel> in place and stops when upstream's colours moved."""
import importlib.util

import pytest

PIL = pytest.importorskip("PIL")
from PIL import Image  # noqa: E402


@pytest.fixture
def mb(root, monkeypatch):
    spec = importlib.util.spec_from_file_location("make_branding", root / "veil-browser/branding/make_branding.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    # rsvg-convert isn't needed to check the text files; a flat image stands in.
    monkeypatch.setattr(mod, "render", lambda svg, size: Image.new("RGBA", (size, size), (17, 24, 32, 255)))
    return mod


def upstream_tree(tmp_path, manifest_color="#271339", css_color="#20123a"):
    d = tmp_path / "browser/branding/tb-release"
    (d / "content").mkdir(parents=True)
    (d / "firefox.VisualElementsManifest.xml").write_text(
        f"<Application>\n  <VisualElements\n      BackgroundColor='{manifest_color}'/>\n</Application>\n", encoding="utf-8")
    (d / "content/aboutDialog.css").write_text(
        f":root {{\n  --about-dialog-background-color: {css_color};\n"
        "  --about-dialog-background-color-bottom: hsla(235, 43%, 10%, 0.5);\n}\n", encoding="utf-8")
    return d


def test_brands_release_channel(mb, tmp_path):
    d = upstream_tree(tmp_path)
    written = mb.brand(tmp_path, "release")
    assert d / "configure.sh" in written
    assert "BackgroundColor='#111820'" in (d / "firefox.VisualElementsManifest.xml").read_text(encoding="utf-8")
    css = (d / "content/aboutDialog.css").read_text(encoding="utf-8")
    assert "--about-dialog-background-color: #111820;" in css and "hsla(210, 30%, 8%, 0.5)" in css
    assert 'MOZ_APP_DISPLAYNAME="VEIL"' in (d / "configure.sh").read_text(encoding="utf-8")
    with Image.open(d / "default48.png") as im:
        assert im.size == (48, 48)
    # A second run on the branded tree is a no-op, not an error.
    before = {p: p.read_bytes() for p in written}
    mb.brand(tmp_path, "release")
    assert {p: p.read_bytes() for p in written} == before


def test_stops_when_upstream_colour_changed(mb, tmp_path):
    d = upstream_tree(tmp_path, css_color="#1f1235")
    with pytest.raises(SystemExit, match="aboutDialog.css"):
        mb.brand(tmp_path, "release")
    # Nothing was written: the build doesn't get a half-branded directory.
    assert not (d / "configure.sh").exists()


def test_stops_when_manifest_colour_changed(mb, tmp_path):
    upstream_tree(tmp_path, manifest_color="#2a1540")
    with pytest.raises(SystemExit, match="VisualElementsManifest"):
        mb.brand(tmp_path, "release")


def _module(root):
    spec = importlib.util.spec_from_file_location("make_branding_raw", root / "veil-browser/branding/make_branding.py")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def test_missing_or_failing_rsvg_convert_is_one_message(root, monkeypatch):
    import subprocess
    mod = _module(root)

    def missing(*a, **k):
        raise FileNotFoundError("rsvg-convert")
    monkeypatch.setattr(mod.subprocess, "run", missing)
    with pytest.raises(SystemExit, match="rsvg-convert not found"):
        mod.render(mod.SRC / "veil-icon.svg", 16)

    def fails(cmd, **k):
        raise subprocess.CalledProcessError(1, cmd, output=b"", stderr=b"Error reading SVG")
    monkeypatch.setattr(mod.subprocess, "run", fails)
    with pytest.raises(SystemExit, match="could not render veil-icon.svg: Error reading SVG"):
        mod.render(mod.SRC / "veil-icon.svg", 16)


def test_missing_upstream_file_is_one_message(mb, tmp_path, monkeypatch):
    d = upstream_tree(tmp_path)
    (d / "content/aboutDialog.css").unlink()
    monkeypatch.setattr("sys.argv", ["make_branding.py", str(tmp_path)])
    with pytest.raises(SystemExit, match="make_branding: .*aboutDialog.css"):
        mb.main()
    assert not (d / "configure.sh").exists()
