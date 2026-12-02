"""The patch linter enforces tags, reasons and reviewer counts."""
import veil_patches

DIFF = "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n"


def patch(tag="chrome", reason="Needed for the dashboard", reviewers=("A <a@x.org>",), subject="Add page"):
    trailers = ""
    if tag is not None:
        trailers += f"VEIL-Tag: {tag}\n"
    if reason is not None:
        trailers += f"VEIL-Reason: {reason}\n"
    trailers += "".join(f"Reviewed-by: {r}\n" for r in reviewers)
    return (f"From abc Mon Sep 17 00:00:00 2001\nFrom: Dev <d@x.org>\nSubject: [PATCH] {subject}\n\n"
            f"Body.\n\n{trailers}---\n f | 2 +-\n\n{DIFF}")


def series(tmp_path, patches):
    d = tmp_path / "patches"
    d.mkdir(parents=True)
    for name, text in patches.items():
        (d / name).write_text(text, encoding="utf-8", newline="\n")
    (d / "series").write_text("# order\n" + "\n".join(patches) + "\n", encoding="utf-8", newline="\n")
    return d


def test_shipped_series_passes_lint(root):
    assert veil_patches.lint(root / "veil-browser" / "patches") == 0


def test_good_patch_passes(tmp_path):
    assert veil_patches.lint(series(tmp_path, {"0001-a.patch": patch()})) == 0


def test_missing_tag_fails(tmp_path):
    info = veil_patches.parse_patch(series(tmp_path, {"0001-a.patch": patch(tag=None)}) / "0001-a.patch")
    assert any("VEIL-Tag" in e for e in info.errors)


def test_unknown_tag_fails(tmp_path):
    info = veil_patches.parse_patch(series(tmp_path, {"p.patch": patch(tag="misc")}) / "p.patch")
    assert any("unknown VEIL-Tag" in e for e in info.errors)


def test_missing_reason_fails(tmp_path):
    info = veil_patches.parse_patch(series(tmp_path, {"p.patch": patch(reason=None)}) / "p.patch")
    assert any("VEIL-Reason" in e for e in info.errors)


def test_sensitive_tags_need_two_distinct_reviewers(tmp_path):
    for tag in ("network", "fingerprint", "content", "workspace"):
        d = series(tmp_path / tag, {"p.patch": patch(tag=tag)})
        assert veil_patches.lint(d) == 1, tag
        d2 = series(tmp_path / f"{tag}2", {"p.patch": patch(tag=tag, reviewers=("A <a@x.org>", "B <b@x.org>"))})
        assert veil_patches.lint(d2) == 0, tag


def test_same_reviewer_twice_does_not_count(tmp_path):
    d = series(tmp_path, {"p.patch": patch(tag="network", reviewers=("A <a@x.org>", "A again <A@x.org>"))})
    assert veil_patches.lint(d) == 1


def test_patch_without_diff_fails(tmp_path):
    text = patch().split("diff --git")[0]
    assert veil_patches.lint(series(tmp_path, {"p.patch": text})) == 1


def test_unlisted_patch_file_fails(tmp_path):
    d = series(tmp_path, {"0001-a.patch": patch()})
    (d / "0002-stray.patch").write_text(patch(), encoding="utf-8", newline="\n")
    assert veil_patches.lint(d) == 1


def test_apply_refuses_failing_series(tmp_path):
    d = series(tmp_path, {"p.patch": patch(tag=None)})
    assert veil_patches.apply(d, tmp_path / "checkout") == 1


def test_new_writes_template_with_right_reviewer_slots(tmp_path):
    d = tmp_path / "patches"
    d.mkdir()
    (d / "series").write_text("", encoding="utf-8", newline="\n")
    assert veil_patches.new(d, "fingerprint", "Keep canvas behaviour") == 0
    text = next(d.glob("0001-*.patch")).read_text(encoding="utf-8")
    assert text.count("Reviewed-by:") == 2 and "VEIL-Tag: fingerprint" in text


def test_pending_series_passes_lint_except_reviews(root):
    for d in ("veil-browser/patches/pending", "veil-build/patches/pending"):
        assert veil_patches.lint(root / d, pending=True) == 0, d
        # ...and is not accepted as a reviewed series.
        assert veil_patches.lint(root / d) == 1, d


def test_pending_series_is_the_planned_order(root):
    names = [l for l in (root / "veil-browser/patches/pending/series").read_text(encoding="utf-8").splitlines()
             if l and not l.startswith("#")]
    assert [n[:4] for n in names] == ["0001", "0002", "0003", "0004", "0006", "0007", "0008", "0009", "0010", "0011"]
    tags = [veil_patches.parse_patch(root / "veil-browser/patches/pending" / n, pending=True).tag for n in names]
    assert tags == ["branding", "chrome", "network", "network", "chrome", "network", "chrome", "chrome", "chrome", "chrome"]
    vpn = (root / "veil-browser/patches/pending" / next(n for n in names if n.startswith("0007-"))).read_text(encoding="utf-8")
    assert 'pref("veil.vpn.enabled", false);' in vpn
    assert "VeilVpn.init()" in vpn
    for ui in (".xhtml", ".css", "home.html", "navigator-toolbox"):
        assert ui not in vpn, ui


def test_geo_patch_wires_blocking_without_ui_or_prefs(root):
    pending = root / "veil-browser/patches/pending"
    geo = next(pending.glob("0008-*.patch")).read_text(encoding="utf-8")
    for f in ("VeilGeoData.sys.mjs", "VeilGeoBlock.sys.mjs", "VeilGeoNavigation.sys.mjs", "content/geo/geo-lock.json"):
        assert f"+++ b/browser/components/veil/{f}" in geo, f
    assert "+    lazy.VeilGeoNavigation.init();" in geo
    # Only VEIL's own component: no upstream file, no default pref, no chrome UI.
    touched = {l[6:] for l in geo.splitlines() if l.startswith("+++ b/")}
    assert all(t.startswith("browser/components/veil/") for t in touched), touched
    assert not [t for t in touched if t.endswith((".xhtml", ".css", ".html", ".ftl"))], touched
    assert "000-tor-browser.js" not in geo
    # Earlier patches do not refer to the module they do not install.
    for older in sorted(pending.glob("000[1-7]-*.patch")):
        assert "VeilGeoNavigation" not in older.read_text(encoding="utf-8"), older.name
    # The pinned hash in the patch is the committed lock's.
    import json
    lock = json.loads((root / "veil-browser/data/geo/geo-lock.json").read_text(encoding="utf-8"))
    assert lock["datasets"][1]["sha256"] in geo


def test_start_page_replaces_about_tor_everywhere_tor_browser_uses_it(root):
    chrome = next((root / "veil-browser/patches/pending").glob("0002-*.patch")).read_text(encoding="utf-8")
    added = "\n".join(l[1:] for l in chrome.splitlines() if l.startswith("+") and not l.startswith("+++"))
    for f in ("browser/base/content/browser.js", "browser/base/content/browser-places.js",
              "browser/base/content/utilityOverlay.js", "browser/components/BrowserContentHandler.sys.mjs",
              "browser/components/torconnect/TorConnectChild.sys.mjs",
              "browser/components/torconnect/TorConnectParent.sys.mjs"):
        assert f"+++ b/{f}" in chrome, f
    assert 'aURL == "about:veil-home" ||' in added
    assert 'overridePage = "about:veil-home";' in added
    assert 'let replaceURI = "about:veil-home";' in added
    assert 'uriArray = ["about:veil-home"];' in added
    # about:tor stays registered; nothing that adds a line sends users to it.
    assert not [l for l in added.splitlines() if '"about:tor"' in l and "veil" not in l and "aURL" not in l
                and not l.strip().startswith(("//", '"about:tor",', '"about:tor":', "{"))]


def test_guard_patch_watches_local_dns_and_http3(root):
    guard = next((root / "veil-browser/patches/pending").glob("0003-*.patch")).read_text(encoding="utf-8")
    assert '+    pref: "network.dns.disabled",' in guard
    assert '+    pref: "network.http.http3.enable",' in guard


def test_build_series_ships_the_pinned_geosite_from_the_lock(root):
    import json
    lock = json.loads((root / "veil-browser/data/geo/geo-lock.json").read_text(encoding="utf-8"))
    pin = next(d for d in lock["datasets"] if d["id"] == "geosite")
    patch = next((root / "veil-build/patches/pending").glob("0002-*.patch")).read_text(encoding="utf-8")
    assert f"+  - URL: {pin['url']}\n" in patch
    assert f"+    sha256sum: {pin['sha256']}\n" in patch
    assert "VEIL-Tag: content\n" in patch
    # Installed where VeilGeoNavigation reads it (GreD/veil-geo: Contents/Resources on macOS).
    assert '+  geodir="$tbdir/veil-geo"\n' in patch
    assert '+  geodir="$tbdir/Contents/Resources/veil-geo"\n' in patch
    assert '"$geodir/geosite.dat"' in patch
    glue = (root / "veil-browser/src/glue/VeilGeoNavigation.sys.mjs").read_text(encoding="utf-8")
    assert 'const GEO_DIR = "veil-geo";' in glue and '["GreD", "XCurProcD"]' in glue


def test_hrvst_is_only_in_0009(root):
    """HRVST usage arrives in one reviewable patch; earlier patches never mention it."""
    pending = root / "veil-browser" / "patches" / "pending"
    for patch in sorted(pending.glob("*.patch")):
        text = patch.read_text(encoding="utf-8")
        if patch.name.startswith("0009-"):
            assert "browser/components/veil/VeilHRVST.sys.mjs" in text
            assert "hrvst?.forget()" in text
        elif patch.name.startswith(("0010-", "0011-")):
            # 0010 and 0011 only touch HRVST lines as context (VeilBrowser, moz.build).
            assert not [l for l in text.splitlines() if l.startswith("+") and "hrvst" in l.lower()]
        else:
            assert "hrvst" not in text.lower(), patch.name


def test_google_is_the_only_engine_and_only_in_0010(root):
    """Patch 0010 installs VeilSearch; earlier patches never refer to it, and no
    patch names another engine or guesses an onion host for Google."""
    pending = root / "veil-browser" / "patches" / "pending"
    for patch in sorted(pending.glob("*.patch")):
        text = patch.read_text(encoding="utf-8")
        if patch.name.startswith("0010-"):
            assert "+++ b/browser/components/veil/VeilSearch.sys.mjs" in text
            assert "+    lazy.VeilSearch.init();" in text
            touched = {l[6:] for l in text.splitlines() if l.startswith("+++ b/")}
            assert all(t.startswith("browser/components/veil/") for t in touched), touched
        elif patch.name.startswith("0011-"):
            # 0011 lists VeilSearch in moz.build (context) and adds no line that uses it.
            assert not [l for l in text.splitlines() if l.startswith("+") and "VeilSearch" in l and "moz.build" not in l and '"VeilSearch.sys.mjs"' not in l]
        else:
            assert "VeilSearch" not in text, patch.name
        assert "duckduckgo" not in text.lower(), patch.name
        assert "google.onion" not in text.lower(), patch.name


def test_chrome_addresses_are_only_in_0011(root):
    """Patch 0011 installs VeilChromeAddress and its urlbar provider; no earlier
    patch refers to them, and 0011 touches only VEIL's own component and the
    provider list."""
    pending = root / "veil-browser" / "patches" / "pending"
    for patch in sorted(pending.glob("*.patch")):
        text = patch.read_text(encoding="utf-8")
        if patch.name.startswith("0011-"):
            assert "+++ b/browser/components/veil/VeilChromeAddress.sys.mjs" in text
            assert "+++ b/browser/components/veil/VeilChromeUrlbarProvider.sys.mjs" in text
            touched = {l[6:] for l in text.splitlines() if l.startswith("+++ b/")}
            assert all(t.startswith("browser/components/veil/") or t == "browser/components/urlbar/UrlbarProvidersManager.sys.mjs"
                       for t in touched), touched
        else:
            assert "VeilChrome" not in text, patch.name
