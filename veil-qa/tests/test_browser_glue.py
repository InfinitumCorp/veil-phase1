"""Checks on the Tor Browser glue code (veil-browser/src/glue).

It can't run outside Tor Browser, so these tests check that it parses and
that its security rules are present and agree with the start page.
"""
import re
import shutil
import subprocess

import pytest

GLUE = ("veil-browser", "src", "glue")


def glue(root, name):
    return (root.joinpath(*GLUE) / name).read_text(encoding="utf-8")


@pytest.mark.skipif(shutil.which("node") is None, reason="node is not installed")
def test_glue_modules_parse(root):
    for f in root.joinpath(*GLUE).glob("*.sys.mjs"):
        r = subprocess.run(["node", "--check", str(f)], capture_output=True, text=True)
        assert r.returncode == 0, f"{f.name}: {r.stderr}"


def test_bridge_allow_list_matches_start_page(root):
    bridge = (root / "veil-chrome" / "src" / "shared" / "bridge.js").read_text(encoding="utf-8")
    out = set(re.findall(r'"(VEIL:\w+)"', re.search(r"OUTGOING = new Set\(\[(.*?)\]\)", bridge, re.S).group(1)))
    inc = set(re.findall(r'"(VEIL:\w+)"', re.search(r"INCOMING = new Set\(\[(.*?)\]\)", bridge, re.S).group(1)))
    # The allow-list as patch 0002 adds it to RemotePageAccessManager.
    patch = next((root / "veil-browser" / "patches" / "pending").glob("0002-*.patch")).read_text(encoding="utf-8")
    block = re.search(r'\+    "about:veil-home": \{(.*?)\+    \},', patch, re.S).group(1)
    m = re.search(r"RPMSendAsyncMessage: \[(.*?)\].*RPMAddMessageListener: \[(.*?)\]", block, re.S)
    assert set(re.findall(r'"(VEIL:\w+)"', m.group(1))) == out
    assert set(re.findall(r'"(VEIL:\w+)"', m.group(2))) == inc
    parent = glue(root, "AboutVeilHomeParent.sys.mjs")
    for name in out:
        assert f'"{name}"' in parent, f"parent actor doesn't handle {name}"


def test_app_panel_uses_only_the_id_from_the_page(root):
    parent = glue(root, "AboutVeilHomeParent.sys.mjs")
    assert "data: { id: data?.id }" in parent


def test_address_bar_commands_shut_out_other_providers(root):
    p = glue(root, "VeilUrlbarProvider.sys.mjs")
    assert "PROVIDER_TYPE.HEURISTIC" in p
    # Claimed on the command word alone: an app missing from this build's
    # registry must not let "@scalvs <question>" reach search suggestions.
    assert re.search(r"getPriority\(queryContext\) \{\s*return this\.#command\(queryContext\) \? PRIORITY : 0;", p)
    assert re.search(r"async isActive\(queryContext\) \{\s*return !!this\.#command\(queryContext\);", p)
    assert re.search(r"#command\(queryContext\) \{[^}]*sapName[^}]*\}\s*return VeilAppCommands\.parse\(", p)
    # ESR 153 provider API: async isActive, object-form UrlbarResult, only the urlbar SAP.
    assert "async isActive(queryContext)" in p
    assert "new lazy.UrlbarResult({" in p and "heuristic: true" in p
    assert 'queryContext.sapName != "urlbar"' in p


def test_glue_uses_esr153_module_paths(root):
    for f in root.joinpath(*GLUE).glob("*.sys.mjs"):
        text = f.read_text(encoding="utf-8")
        assert "resource:///modules/" not in text, f.name


def test_side_panel_keeps_no_history_and_no_referrer(root):
    p = glue(root, "VeilSidePanel.sys.mjs")
    assert 'disableglobalhistory: "true"' in p
    assert 'remote: "true"' in p
    assert "referrerInfo: null" in p


def test_sign_in_redirect_is_cancelled_before_it_is_sent(root):
    p = glue(root, "VeilBrowser.sys.mjs")
    assert '"http-on-modify-request"' in p
    assert "channel.cancel(Cr.NS_BINDING_ABORTED)" in p
    # Subresource loads of the redirect address are cancelled but never finish sign-in.
    cancel = p.index("channel.cancel(Cr.NS_BINDING_ABORTED)")
    doc_only = p.index("externalContentPolicyType !== Ci.nsIContentPolicy.TYPE_DOCUMENT) return;")
    assert cancel < doc_only < p.index("VeilSignIn.finish(")
    assert "VeilAnonymityGuard.init()" in p


def test_every_browser_module_is_documented_and_in_a_pending_patch(root):
    """veil-browser/README lists each module in src/ with the patch that
    installs it, and that patch really carries the file."""
    import re
    readme = (root / "veil-browser/README.md").read_text(encoding="utf-8")
    rows = {}
    for line in readme.splitlines():
        m = re.match(r"\|\s*(`[^|]+`)\s*\|\s*(\d{4})\s*\|", line)
        if m:
            for name in re.findall(r"`([^`]+\.sys\.mjs)`", m.group(1)):
                rows[name] = m.group(2)
    pending = root / "veil-browser/patches/pending"
    for module in sorted(p.name for p in (root / "veil-browser/src").glob("*.sys.mjs")):
        assert module in rows, f"{module} is missing from the module table in veil-browser/README.md"
        patch = next(pending.glob(rows[module] + "-*.patch"), None)
        assert patch is not None, f"{module}: README names patch {rows[module]}, which is not in patches/pending"
        assert f"diff --git a/browser/components/veil/{module} " in patch.read_text(encoding="utf-8"), \
            f"{module}: patch {patch.name} does not add it"
