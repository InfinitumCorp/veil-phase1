#!/usr/bin/env python3
"""Cut VEIL's tor-browser patch series from VEIL's sources.

    python3 veil-browser/tools/cut_patches.py TREE OUT_DIR

TREE is a git checkout of tor-browser at the pinned commit (a full clone, or
the verified subset from import_upstream_subset.py), on a clean branch. Each
patch below is applied as one commit with VEIL trailers, then the series is
written with `git format-patch` to OUT_DIR, with a `series` file.

Every edit to an upstream file is anchored on exact text: if the anchor is
missing or not unique (upstream moved things), cutting stops with the file
and anchor, instead of guessing. Rerun after a rebase to regenerate.

Patches are cut without Reviewed-by trailers. They go to the pending series
(veil_patches.py lint --pending) until people review them.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "veil-browser" / "src"
GLUE = SRC / "glue"
CHROME = ROOT / "veil-chrome" / "src"
COMPONENT = "browser/components/veil"

AUTHOR = ("Infinitum Corporation", "info@theinfinitumcorporation.com")
MPL_PY = ("# This Source Code Form is subject to the terms of the Mozilla Public\n"
          "# License, v. 2.0. If a copy of the MPL was not distributed with this\n"
          "# file, You can obtain one at http://mozilla.org/MPL/2.0/.\n")


class AnchorError(Exception):
    pass


class Tree:
    def __init__(self, path: Path):
        self.path = path

    def p(self, rel: str) -> Path:
        return self.path / rel

    def read(self, rel: str) -> str:
        return self.p(rel).read_text(encoding="utf-8")

    def write(self, rel: str, text: str | bytes) -> None:
        f = self.p(rel)
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_bytes(text.encode() if isinstance(text, str) else text)

    def replace(self, rel: str, old: str, new: str) -> None:
        text = self.read(rel)
        n = text.count(old)
        if n != 1:
            raise AnchorError(f"{rel}: anchor found {n} times (need exactly 1):\n{old}")
        self.write(rel, text.replace(old, new))

    def insert_after(self, rel: str, anchor: str, addition: str) -> None:
        self.replace(rel, anchor, anchor + addition)

    def insert_before(self, rel: str, anchor: str, addition: str) -> None:
        self.replace(rel, anchor, addition + anchor)

    def git(self, *args: str, **kw) -> str:
        env = {**os.environ, "GIT_AUTHOR_NAME": AUTHOR[0], "GIT_AUTHOR_EMAIL": AUTHOR[1],
               "GIT_COMMITTER_NAME": AUTHOR[0], "GIT_COMMITTER_EMAIL": AUTHOR[1],
               # Fixed dates keep regenerated patches byte-identical.
               "GIT_AUTHOR_DATE": "2026-11-06T00:00:00Z", "GIT_COMMITTER_DATE": "2026-11-06T00:00:00Z"}
        return subprocess.run(["git", "-C", str(self.path), "-c", "commit.gpgSign=false", *args],
                              capture_output=True, text=True, check=True, env=env, **kw).stdout

    def lf_checkout(self) -> None:
        """Check the clean tree out again with LF line endings.

        A host with core.autocrlf=true (Git for Windows' default) checks
        upstream files out with CRLF, so anchors would not match and edits
        would be written back with CRLF. The tree must already be clean, so
        rewriting its files loses nothing.
        """
        self.git("config", "core.autocrlf", "false")
        self.git("config", "core.eol", "lf")
        tracked = self.git("ls-files", "-z").split("\0")
        for rel in filter(None, tracked):
            f = self.p(rel)
            if f.is_file() or f.is_symlink():
                f.unlink()
        self.git("checkout", "-q", "--", ".")

    def commit(self, tag: str, subject: str, body: str, reason: str) -> None:
        self.git("add", "-A")
        msg = f"{subject}\n\n{body.strip()}\n\nVEIL-Tag: {tag}\nVEIL-Reason: {reason}\n"
        self.git("commit", "-q", "-F", "-", input=msg)


# ---------------------------------------------------------------- component

def module_text(name: str, *, without: tuple[str, ...] = (), hrvst: bool = False) -> str:
    """A VEIL module's source; `without` drops lines mentioning those names
    (used to cut VeilBrowser before the guard exists, in patch 0002).
    Lines mentioning HRVST (any case) belong to patch 0009 and are dropped
    unless `hrvst` is set."""
    src = (GLUE / name) if (GLUE / name).exists() else (SRC / name)
    lines = src.read_text(encoding="utf-8").splitlines(keepends=True)
    return "".join(l for l in lines if not any(w in l for w in without)
                   and (hrvst or "hrvst" not in l.lower()))


def write_component(t: Tree, modules: list[str], content: dict[str, str]) -> None:
    """browser/components/veil: moz-src modules plus chrome content."""
    t.write(f"{COMPONENT}/moz.build", MPL_PY + (
        '\nwith Files("**"):\n    BUG_COMPONENT = ("Firefox", "General")\n\n'
        'JAR_MANIFESTS += ["jar.mn"]\n\nMOZ_SRC_FILES += [\n'
        + "".join(f'    "{m}",\n' for m in sorted(modules)) + "]\n"))
    entries = sorted(content)
    width = max(len(f"content/browser/veil/{e}") for e in entries) + 2
    t.write(f"{COMPONENT}/jar.mn", MPL_PY + "\nbrowser.jar:\n" + "".join(
        f"  {('content/browser/veil/' + e).ljust(width)}({content[e]})\n" for e in entries))


HOME_CONTENT = {
    "home/home.html": "content/home/home.html",
    "home/home.js": "content/home/home.js",
    "shared/bridge.js": "content/shared/bridge.js",
    "shared/veil.css": "content/shared/veil.css",
    "i18n/i18n.js": "content/i18n/i18n.js",
    "i18n/i18n.css": "content/i18n/i18n.css",
    "i18n/start.js": "content/i18n/start.js",
    "i18n/catalogs.js": "content/i18n/catalogs.js",
    "veil-browser.css": "content/veil-browser.css",
    # Written by bootstrap.sh from the signed registry (registry_tool.py build);
    # the build fails without them, so an unsigned registry can't ship.
    "generated/registry.js": "content/generated/registry.js",
    "generated/registry.json": "content/generated/registry.json",
}
ICONS = {f"icons/{i}.svg": f"content/icons/{i}.svg" for i in ("cndctr", "scalvs")}

APP_ICON = {
    "cndctr": '<path d="M5 6 L2 9 L5 12 M11 6 L14 9 L11 12" fill="none" stroke="currentColor" stroke-width="1.6" '
              'stroke-linecap="round" stroke-linejoin="round"/>',
    "scalvs": '<circle cx="8" cy="9" r="5.2" fill="none" stroke="currentColor" stroke-width="1.6"/>'
              '<circle cx="8" cy="9" r="1.6" fill="currentColor"/>',
}


def copy_home(t: Tree) -> None:
    for f in ("home/home.html", "home/home.js", "shared/bridge.js", "shared/veil.css",
              # Interface language: runtime and build-time catalogs (infinitum-nexus packages/i18n).
              "i18n/i18n.js", "i18n/i18n.css", "i18n/start.js", "i18n/catalogs.js"):
        t.write(f"{COMPONENT}/content/{f}", (CHROME / f).read_text(encoding="utf-8"))
    t.write(f"{COMPONENT}/content/veil-browser.css", (GLUE / "veil-browser.css").read_text(encoding="utf-8"))
    t.write(f"{COMPONENT}/content/generated/.gitignore", "# Written by bootstrap.sh; never committed.\n*\n!.gitignore\n")


# ---------------------------------------------------------------- patches

def p0001_branding(t: Tree) -> None:
    # Rendering the icons needs rsvg-convert (Linux build hosts). Elsewhere,
    # VEIL_REPLAY_0001=<committed 0001 patch> replays it byte for byte so the
    # rest of the series can still be recut.
    replay = os.environ.get("VEIL_REPLAY_0001")
    if replay:
        t.git("am", "--keep-cr", "--committer-date-is-author-date", str(Path(replay).resolve()))
        return
    subprocess.run([sys.executable, "-I", str(ROOT / "veil-browser/branding/make_branding.py"), str(t.path)],
                   check=True, capture_output=True)
    t.commit("branding", "VEIL branding for the release channel", """
Rebrand browser/branding/tb-release in place: tor-browser-build selects
browser/branding/tb-<channel>, so no build-system change is needed.
Names, vendor and support URLs say VEIL / Infinitum Corporation; the
trademark line credits Tor Browser and The Tor Project. Every icon is
rendered from VEIL's own SVGs by veil-browser/branding/make_branding.py
(reproducible: same sources, same bytes), so no Tor Project logo ships
under the VEIL name.""", "VEIL must not ship under Tor Browser's name or logo")


P0002_MODULES = ["AboutVeilHomeChild.sys.mjs", "AboutVeilHomeParent.sys.mjs", "VeilAppPanel.sys.mjs",
                 "VeilBrowser.sys.mjs", "VeilCumulusID.sys.mjs", "VeilSidePanel.sys.mjs", "VeilSignIn.sys.mjs"]


def p0002_chrome(t: Tree) -> None:
    for m in P0002_MODULES:
        # VeilVpn is wired in patch 0007. Drop those lines here so this patch
        # does not refer to a module it does not install.
        drop = ("VeilAnonymityGuard", "VeilVpn", "VeilGeoNavigation", "VeilSearch") if m == "VeilBrowser.sys.mjs" else ()
        t.write(f"{COMPONENT}/{m}", module_text(m, without=drop))
    copy_home(t)
    write_component(t, P0002_MODULES, HOME_CONTENT)

    t.insert_before("browser/components/moz.build", '    "webrtc",\n', '    "veil",\n')

    ar = "browser/components/about/AboutRedirector.cpp"
    t.replace(ar, '#define BASE_BROWSER_HOME_PAGE_URL "about:tor"',
              '// VEIL: home, new tab and welcome open VEIL\'s start page.\n'
              '#define BASE_BROWSER_HOME_PAGE_URL "about:veil-home"')
    t.insert_after(ar, '    {"tor", "chrome://browser/content/abouttor/aboutTor.html",\n'
                       '     BASE_BROWSER_HOME_PAGE_FLAGS},\n',
                   '    {"veil-home", "chrome://browser/content/veil/home/home.html",\n'
                   '     BASE_BROWSER_HOME_PAGE_FLAGS},\n')
    t.insert_after("browser/components/about/components.conf", "    'unloads',\n", "    'veil-home',\n")

    t.replace("browser/app/profile/000-tor-browser.js",
              'pref("browser.startup.homepage", "about:tor");',
              'pref("browser.startup.homepage", "about:veil-home");')

    # Everywhere Tor Browser treats about:tor as the new-tab/start page, treat
    # about:veil-home the same: empty address bar, blank-page reuse, new-tab
    # detection. about:tor itself stays registered (Tor's code still uses it).
    t.insert_after("browser/base/content/browser-places.js", """\
      "about:tor",
""", """\
      // VEIL: the start page is about:veil-home.
      "about:veil-home",
""")
    t.insert_after("browser/base/content/browser.js", """\
  "about:tor": "chrome://branding/content/icon32.png",
""", """\
  "about:veil-home": "chrome://branding/content/icon32.png",
""")
    t.insert_after("browser/base/content/browser.js", """\
var gInitialPages = [
  "about:tor",
""", """\
  "about:veil-home",
""")
    t.insert_after("browser/base/content/utilityOverlay.js", """\
    aURL == "about:tor" ||
""", """\
    aURL == "about:veil-home" ||
""")
    # After an update, and when about:torconnect cannot tell where to go,
    # open VEIL's start page rather than Tor Browser's.
    bch = "browser/components/BrowserContentHandler.sys.mjs"
    t.replace(bch, """\
              overridePage = "about:tor";
""", """\
              // VEIL: open VEIL's start page, not Tor Browser's.
              overridePage = "about:veil-home";
""")
    t.replace(bch, """\
      startPage === "about:tor" &&
      overridePage?.split("|").includes("about:tor")
""", """\
      startPage === "about:veil-home" &&
      overridePage?.split("|").includes("about:veil-home")
""")
    t.replace("browser/components/torconnect/TorConnectChild.sys.mjs", """\
    let replaceURI = "about:tor";
""", """\
    // VEIL: fall back to VEIL's start page, not Tor Browser's.
    let replaceURI = "about:veil-home";
""")
    t.replace("browser/components/torconnect/TorConnectParent.sys.mjs", """\
      uriArray = ["about:tor"];
""", """\
      uriArray = ["about:veil-home"];
""")

    t.insert_before("browser/components/DesktopActorRegistry.sys.mjs", "  AboutWelcome: {\n", """\
  AboutVeilHome: {
    parent: {
      esModuleURI:
        "moz-src:///browser/components/veil/AboutVeilHomeParent.sys.mjs",
    },
    child: {
      esModuleURI:
        "moz-src:///browser/components/veil/AboutVeilHomeChild.sys.mjs",
      events: {
        DOMWindowCreated: {},
      },
    },

    matches: ["about:veil-home"],
  },

""")

    bridge = (CHROME / "shared" / "bridge.js").read_text(encoding="utf-8")
    outgoing = re.findall(r'"(VEIL:\w+)"', re.search(r"OUTGOING = new Set\(\[(.*?)\]\)", bridge, re.S).group(1))
    incoming = re.findall(r'"(VEIL:\w+)"', re.search(r"INCOMING = new Set\(\[(.*?)\]\)", bridge, re.S).group(1))
    t.insert_before("toolkit/modules/RemotePageAccessManager.sys.mjs", '    "about:welcome": {\n',
                    '    "about:veil-home": {\n'
                    '      RPMSendAsyncMessage: [\n' + "".join(f'        "{m}",\n' for m in outgoing) + "      ],\n"
                    '      RPMAddMessageListener: [\n' + "".join(f'        "{m}",\n' for m in incoming) + "      ],\n"
                    "    },\n")

    t.insert_after("browser/components/BrowserGlue.sys.mjs",
                   "  _beforeUIStartup: function BG__beforeUIStartup() {\n    lazy.SessionStartup.init();\n",
                   "\n    // VEIL: registry, sign-in and side panels, before the first window.\n"
                   "    // A failure here must not stop the browser from starting.\n"
                   "    try {\n"
                   "      ChromeUtils.importESModule(\n"
                   '        "moz-src:///browser/components/veil/VeilBrowser.sys.mjs"\n'
                   "      ).VeilBrowser.init();\n"
                   "    } catch (e) {\n"
                   "      console.error(\"VEIL: VeilBrowser.init failed\", e);\n"
                   "    }\n")
    t.insert_after("browser/base/content/browser-init.js", "    gTorCircuitPanel.init();\n",
                   "\n    // VEIL: this window's side panel and Anonymous chip.\n"
                   "    ChromeUtils.importESModule(\n"
                   '      "moz-src:///browser/components/veil/VeilBrowser.sys.mjs"\n'
                   "    ).VeilBrowser.onWindowLoaded(window);\n")
    t.replace("browser/base/content/navigator-toolbox.inc.xhtml",
              '        <toolbartabstop/>\n        <html:moz-urlbar id="urlbar"',
              '        <toolbartabstop/>\n'
              '        <html:div id="veil-anonymous-chip" role="status">Anonymous</html:div>\n'
              '        <html:moz-urlbar id="urlbar"')
    t.insert_after("browser/base/content/browser.xhtml", '  <link rel="stylesheet" href="chrome://browser/skin/" />\n',
                   '  <link rel="stylesheet" href="chrome://browser/content/veil/veil-browser.css" />\n')

    t.commit("chrome", "VEIL start page, sign-in and app side panel", """
Add browser/components/veil: VEIL's start page (about:veil-home), the
Cumulus://ID sign-in flow, and the side panel for VEIL's apps.

- about:veil-home is registered like about:tor (same flags, so it runs in
  an unprivileged content process) and replaces it as home, new tab and
  welcome page.
- Wherever Tor Browser treats about:tor as the start page (empty address
  bar, page icon, blank-page reuse, new-tab detection), about:veil-home
  is treated the same. After an update, and as about:torconnect's
  fallback, VEIL opens its own start page instead of Tor Browser's.
- Its actor talks to the page only through RemotePageChild, limited by
  RemotePageAccessManager to the messages in veil-chrome's bridge.js.
- VeilBrowser starts in BrowserGlue._beforeUIStartup and sets up each
  window from browser-init.js; the "Anonymous" chip sits in front of the
  address bar.
- The app registry is not part of this patch: bootstrap.sh writes it
  from the signed registry (registry_tool.py build), and the build fails
  if it is missing.""", "VEIL's start page and apps replace about:tor")


def p0003_guard(t: Tree) -> None:
    modules = P0002_MODULES + ["VeilAnonymityGuard.sys.mjs"]
    t.write(f"{COMPONENT}/VeilAnonymityGuard.sys.mjs", module_text("VeilAnonymityGuard.sys.mjs"))
    t.write(f"{COMPONENT}/VeilBrowser.sys.mjs", module_text("VeilBrowser.sys.mjs", without=("VeilVpn", "VeilGeoNavigation", "VeilSearch")))
    write_component(t, modules, HOME_CONTENT)
    t.insert_before("browser/components/BrowserGlue.sys.mjs",
                    "\n    // VEIL: registry, sign-in and side panels, before the first window.\n",
                    "\n    // VEIL: fail closed. Goes offline if any setting would let traffic\n"
                    "    // bypass Tor; started first so nothing else can run without it.\n"
                    "    ChromeUtils.importESModule(\n"
                    '      "moz-src:///browser/components/veil/VeilAnonymityGuard.sys.mjs"\n'
                    "    ).VeilAnonymityGuard.init();\n")
    t.commit("network", "Anonymity guard: go offline if Tor could be bypassed", """
Install VeilAnonymityGuard and start it first in _beforeUIStartup (and
again, idempotently, from VeilBrowser.init). At startup and on every
change to the network preferences it checks that traffic can only leave
through Tor's SOCKS proxy with remote DNS; if not, the browser goes
offline and stays offline until the settings are safe again. It never
changes a network setting itself and changes nothing a website can
observe.""", "VEIL is always anonymous: a weakened Tor setting must stop traffic, not leak it")


def p0004_no_tor_off(t: Tree) -> None:
    t.replace("toolkit/components/tor-launcher/TorProviderBuilder.sys.mjs", """\
    let provider = TorProviders.tor;
    const kEnvName = "TOR_PROVIDER";
    if (
      Services.env.exists(kEnvName) &&
      Services.env.get(kEnvName) in TorProviders
    ) {
      provider = TorProviders[Services.env.get(kEnvName)];
    }
    return provider;""", """\
    let provider = TorProviders.tor;
    const kEnvName = "TOR_PROVIDER";
    // VEIL: there is no way to run without Tor. TOR_PROVIDER=none is
    // ignored; the mock provider exists only for automated tests.
    if (
      Services.env.exists(kEnvName) &&
      Services.env.get(kEnvName) === "mock" &&
      Cu.isInAutomation
    ) {
      provider = TorProviders.mock;
    }
    return provider;""")
    t.replace("toolkit/components/tor-launcher/TorLauncherUtil.sys.mjs", """\
      const kEnvProvider = "TOR_PROVIDER";
""", "")
    t.replace("toolkit/components/tor-launcher/TorLauncherUtil.sys.mjs", """\
      if (
        Services.env.exists(kEnvProvider) &&
        Services.env.get(kEnvProvider) === "none"
      ) {
        return false;
      }
""", "")
    t.commit("network", "Remove the way to run with Tor turned off", """
Tor Browser can be started with TOR_PROVIDER=none, which builds the
browser with no Tor provider at all. VEIL has one always-anonymous
workspace, so that path is removed: TOR_PROVIDER=none is ignored and
the mock provider is only available under test automation.

Using a system tor (TOR_SKIP_LAUNCH, as Tails and Whonix do) is kept:
traffic still goes through Tor, and the anonymity guard checks that
the proxy settings point at a SOCKS proxy with remote DNS.""",
             "No setting or environment variable may turn Tor off in VEIL")


VPN_MODULES = ["VeilVpn.sys.mjs", "VeilVpnBlake3.sys.mjs", "VeilVpnTunnel.sys.mjs"]


def p0007_vpn(t: Tree) -> None:
    modules = (P0002_MODULES + ["VeilAnonymityGuard.sys.mjs", "VeilAppCommands.sys.mjs",
                                "VeilUrlbarProvider.sys.mjs"] + VPN_MODULES)
    for name in VPN_MODULES:
        t.write(f"{COMPONENT}/{name}", module_text(name))
    t.write(f"{COMPONENT}/VeilBrowser.sys.mjs", module_text("VeilBrowser.sys.mjs", without=("VeilGeoNavigation", "VeilSearch")))
    write_component(t, modules, {**HOME_CONTENT, **ICONS})
    t.insert_after("browser/app/profile/000-tor-browser.js",
                   'pref("browser.startup.homepage", "about:veil-home");\n',
                   "\n// VEIL VPN is optional and off. Set veil.vpn.enabled in about:config.\n"
                   "// There is no toolbar switch. See veil-browser/README.md.\n"
                   'pref("veil.vpn.enabled", false);\n')
    t.commit("network", "Optional VEIL VPN in front of Tor, off by default", """
Add VeilVpn and keep it idle unless veil.vpn.enabled is exactly true.
When that preference is on, Tor's upstream proxy becomes a loopback
tunnel to one VEIL node (HTTP CONNECT on 443, or Shadowsocks 2022 on
16080). The browser's own proxy stays on Tor, DNS for destinations stays
inside the tunnel, and a tunnel that is not up sets veil.vpn.blocked so
the anonymity guard takes the browser offline. Nothing in the browser
chrome changes.""",
             "VEIL VPN must be optional, Tor must stay in front of every site, and a down tunnel must not fall back to a direct connection")


UPDATER = "toolkit/mozapps/update/updater"
UPDATE_DIR = ROOT / "veil-update"
# Channel -> the certificate files the updater compiles in for it (moz.build).
MAR_CERT_FILES = {
    "release": ("release_primary.der", "release_secondary.der"),
    "alpha": ("alpha_primary.der", "alpha_secondary.der"),  # new: 0005 gives alpha its own
    "nightly": ("nightly_aurora_level3_primary.der", "nightly_aurora_level3_secondary.der"),
}
MAR_MIN_RSA_BITS = 4096


class CertError(Exception):
    pass


def mar_cert_paths(update_dir: Path = UPDATE_DIR) -> dict[str, tuple[Path, Path]]:
    """Primary and secondary MAR certificate of every channel, from channels.json."""
    import json
    cfg = json.loads((update_dir / "channels.json").read_text(encoding="utf-8"))["channels"]
    if set(cfg) != set(MAR_CERT_FILES):
        raise CertError(f"channels.json has {sorted(cfg)}, 0005 knows {sorted(MAR_CERT_FILES)}")
    return {ch: (update_dir / c["mar_cert"], update_dir / c["mar_cert_secondary"]) for ch, c in cfg.items()}


def mar_certs(update_dir: Path = UPDATE_DIR) -> dict[str, tuple[bytes, bytes]] | None:
    """The six MAR certificates, checked; None while none exist (0005 is then not cut).

    Each must be a DER X.509 certificate with an RSA key of at least 4096
    bits, and all six must differ: one channel's key never signs another's
    updates, and the secondary is a real second key for rotation. A private
    key or PEM file is refused, so only public certificates reach the tree.
    """
    paths = mar_cert_paths(update_dir)
    flat = [p for pair in paths.values() for p in pair]
    present = [p for p in flat if p.exists()]
    if not present:
        return None
    if len(present) != len(flat):
        missing = ", ".join(str(p.relative_to(update_dir)) for p in flat if not p.exists())
        raise CertError(f"MAR certificates incomplete, missing: {missing}")
    sys.path.insert(0, str(update_dir / "tools"))
    import mar
    out, seen = {}, {}
    for ch, pair in paths.items():
        datas = []
        for path in pair:
            data = path.read_bytes()
            name = path.relative_to(update_dir).as_posix()
            if b"PRIVATE KEY" in data or data.lstrip().startswith(b"-----"):
                raise CertError(f"{name}: want a DER certificate, not PEM or a private key")
            try:
                key = mar.load_cert(data)
            except mar.MarError as exc:
                raise CertError(f"{name}: {exc}")
            if key.key_size < MAR_MIN_RSA_BITS:
                raise CertError(f"{name}: RSA key is {key.key_size} bits, want at least {MAR_MIN_RSA_BITS}")
            spki = key.public_numbers()
            if (spki.n, spki.e) in seen:
                raise CertError(f"{name} holds the same key as {seen[(spki.n, spki.e)]}")
            seen[(spki.n, spki.e)] = name
            datas.append(data)
        out[ch] = (datas[0], datas[1])
    return out


def p0005_mar_certs(t: Tree, certs: dict[str, tuple[bytes, bytes]]) -> None:
    for ch, (primary, secondary) in certs.items():
        for rel, data in zip(MAR_CERT_FILES[ch], (primary, secondary)):
            path = t.p(f"{UPDATER}/{rel}")
            if path.exists() and path.read_bytes() == data:
                raise CertError(f"{ch}: {rel} is already upstream's certificate")
            t.write(f"{UPDATER}/{rel}", data)
    t.replace(f"{UPDATER}/moz.build",
              'if CONFIG["MOZ_UPDATE_CHANNEL"] in ("alpha", "beta", "release", "esr"):\n',
              'if CONFIG["MOZ_UPDATE_CHANNEL"] == "alpha":\n'
              "    # VEIL: alpha has its own MAR certificates, so an alpha key can never\n"
              "    # sign an update that release builds install.\n"
              '    primary_cert.inputs += ["alpha_primary.der"]\n'
              '    secondary_cert.inputs += ["alpha_secondary.der"]\n'
              'elif CONFIG["MOZ_UPDATE_CHANNEL"] in ("beta", "release", "esr"):\n')
    t.commit("update", "VEIL's MAR certificates for the updater", """
Replace the certificates the updater compiles in for release and nightly
builds with VEIL's, and give alpha its own pair instead of release's.
A VEIL browser then installs only MAR files signed by VEIL's key for its
own channel; a Tor Project or another channel's signature is refused.
The certificates are public (veil-update/certs, from VEIL's key
ceremony); the private keys stay in the HSM. dep1/dep2 (local builds)
and the xpcshell test certificate are unchanged.""",
             "VEIL updates must be signed by VEIL, per channel")


def p0006_commands(t: Tree) -> None:
    modules = P0002_MODULES + ["VeilAnonymityGuard.sys.mjs", "VeilAppCommands.sys.mjs", "VeilUrlbarProvider.sys.mjs"]
    for m in ("VeilAppCommands.sys.mjs", "VeilUrlbarProvider.sys.mjs"):
        t.write(f"{COMPONENT}/{m}", module_text(m))
    for app, shape in APP_ICON.items():
        t.write(f"{COMPONENT}/content/icons/{app}.svg",
                '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 18" width="16" height="16" '
                f'fill="none" color="context-fill">{shape}</svg>\n')
    write_component(t, modules, {**HOME_CONTENT, **ICONS})
    t.insert_after("browser/components/urlbar/UrlbarProvidersManager.sys.mjs", "var localProviderModules = [\n", """\
  {
    // VEIL: @scalvs / @cndctr commands open the app in the side panel.
    name: "VeilUrlbarProvider",
    module: "moz-src:///browser/components/veil/VeilUrlbarProvider.sys.mjs",
    supportedSAPs: ["urlbar"],
  },
""")
    t.commit("chrome", "Address-bar commands for VEIL's apps", """
Typing "@scalvs ..." or "@cndctr ..." in the address bar shows one row
that opens the app in VEIL's side panel with the request. While such a
command is typed, VeilUrlbarProvider is the only provider that runs, so
the text never reaches search suggestions, history matching or a search
engine, and running it doesn't navigate or add history.

Registered through localProviderModules (urlbar only), using the ESR 153
provider API (async isActive, object-form UrlbarResult).""",
             "Run VEIL's apps from the address bar without leaking the request")


GEO_MODULES = ["VeilGeoData.sys.mjs", "VeilGeoBlock.sys.mjs", "VeilGeoNavigation.sys.mjs"]
GEO_LOCK = ROOT / "veil-browser" / "data" / "geo" / "geo-lock.json"


def p0008_geodata(t: Tree) -> None:
    modules = (P0002_MODULES + ["VeilAnonymityGuard.sys.mjs", "VeilAppCommands.sys.mjs",
                                "VeilUrlbarProvider.sys.mjs"] + VPN_MODULES + GEO_MODULES)
    for name in GEO_MODULES:
        t.write(f"{COMPONENT}/{name}", module_text(name))
    t.write(f"{COMPONENT}/VeilBrowser.sys.mjs", module_text("VeilBrowser.sys.mjs", without=("VeilSearch",)))
    # The pin travels with the browser; the dat files do not.
    t.write(f"{COMPONENT}/content/geo/geo-lock.json", GEO_LOCK.read_text(encoding="utf-8"))
    write_component(t, modules, {**HOME_CONTENT, **ICONS, "geo/geo-lock.json": "content/geo/geo-lock.json"})
    t.commit("chrome", "Local geo lists for optional ad and tracker blocking", """
Add VeilGeoData, VeilGeoBlock and VeilGeoNavigation. With
veil.geosite.extraBlocking set to true, the local geosite list is read
from the profile's (or the browser's) veil-geo folder, checked against
the SHA-256 pinned in geo-lock.json, and a top-level navigation to a host
in an extra ad or tracker category is cancelled before it is sent. The
setting is off unless the user turns it on, and while it is off the
lists are not read. A missing or wrong-hash list blocks nothing.

Subresources are never touched, so pages look the same to websites as
in stock Tor Browser. The modules do not resolve names and do not change
the preferences the anonymity guard watches. They cannot add a route
that leaves Tor. The dat files are not in this patch; fetch_geo.py checks
their SHA-256 and writes a gitignored cache.""",
             "Optional local ad blocking must not weaken Tor")


def p0009_hrvst(t: Tree) -> None:
    modules = (P0002_MODULES + ["VeilAnonymityGuard.sys.mjs", "VeilAppCommands.sys.mjs",
                                "VeilUrlbarProvider.sys.mjs"] + VPN_MODULES + GEO_MODULES + ["VeilHRVST.sys.mjs"])
    for name in ("VeilHRVST.sys.mjs", "VeilBrowser.sys.mjs", "AboutVeilHomeParent.sys.mjs", "VeilUrlbarProvider.sys.mjs"):
        t.write(f"{COMPONENT}/{name}", module_text(name, without=("VeilSearch",) if name == "VeilBrowser.sys.mjs" else (), hrvst=True))
    write_component(t, modules, {**HOME_CONTENT, **ICONS, "geo/geo-lock.json": "content/geo/geo-lock.json"})
    t.commit("chrome", "Usage for Infinitum HRVST while signed in", """
Add VeilHRVST, which follows Infinitum HRVST's official collector: with
the person's Cumulus://ID access token it creates the collection record
(POST /consents) on sign-in and sends usage events (POST /events, at
most 100 per batch). An event is a name, its time and at most eight
small properties; identity, contact and location keys are dropped.

VEIL records tab opens and closes (tab count), side-panel opens and
closes and address-bar commands (registry app id only), new circuits and
sign-in. It never records an address, host, page title,
typed text or circuit. Nothing is recorded while signed out, New
Identity drops what is waiting, and requests use the browser's own
fetch, which goes over Tor. No HRVST host is built in: nothing is sent
until the signed registry has an hrvst.endpoint.""",
             "Infinitum's user file must not weaken Tor or follow browsing")


def p0010_google_only(t: Tree) -> None:
    modules = (P0002_MODULES + ["VeilAnonymityGuard.sys.mjs", "VeilAppCommands.sys.mjs",
                                "VeilUrlbarProvider.sys.mjs"] + VPN_MODULES + GEO_MODULES
               + ["VeilHRVST.sys.mjs", "VeilSearch.sys.mjs"])
    t.write(f"{COMPONENT}/VeilSearch.sys.mjs", module_text("VeilSearch.sys.mjs"))
    t.write(f"{COMPONENT}/VeilBrowser.sys.mjs", module_text("VeilBrowser.sys.mjs", hrvst=True))
    write_component(t, modules, {**HOME_CONTENT, **ICONS, "geo/geo-lock.json": "content/geo/geo-lock.json"})
    t.commit("chrome", "Google is the only search engine", """
Add VeilSearch. VEIL has no search-engine picker: Google is made the
default engine (and the default for private windows) and every other
engine is removed, at start and again whenever the search service
reports a change, so an engine added by a page, by sync or by an import
does not stay. An engine named Google that does not search Google's own
https address is replaced. The start page form already sends to Google.

Tor mode: Google has no official onion search service (checked
2026-12-02: Google's documentation, google.com's response headers (no
Onion-Location) and Tor's own listings name none), so no onion host is
used or guessed. Search stays on Google, over Tor, at Google's official
clearnet address. If Google publishes an official onion service, only
GOOGLE_SEARCH_URL and the start page form change.""",
             "A search engine that is not Google must not be reachable")


def p0011_chrome_addresses(t: Tree) -> None:
    modules = (P0002_MODULES + ["VeilAnonymityGuard.sys.mjs", "VeilAppCommands.sys.mjs",
                                "VeilUrlbarProvider.sys.mjs"] + VPN_MODULES + GEO_MODULES
               + ["VeilHRVST.sys.mjs", "VeilSearch.sys.mjs", "VeilChromeAddress.sys.mjs",
                  "VeilChromeUrlbarProvider.sys.mjs"])
    for name in ("VeilChromeAddress.sys.mjs", "VeilChromeUrlbarProvider.sys.mjs"):
        t.write(f"{COMPONENT}/{name}", module_text(name))
    write_component(t, modules, {**HOME_CONTENT, **ICONS, "geo/geo-lock.json": "content/geo/geo-lock.json"})
    t.insert_after("browser/components/urlbar/UrlbarProvidersManager.sys.mjs", "var localProviderModules = [\n", """\
  {
    // VEIL: chrome://settings, chrome://history, ... open VEIL's own pages.
    name: "VeilChromeUrlbarProvider",
    module: "moz-src:///browser/components/veil/VeilChromeUrlbarProvider.sys.mjs",
    supportedSAPs: ["urlbar"],
  },
""")
    t.commit("chrome", "Chrome's internal addresses open VEIL's pages", """
Typing chrome://settings, chrome://history, chrome://downloads,
chrome://bookmarks, chrome://extensions, chrome://flags, chrome://version
and the other well-known Chrome names opens the page that does the same
job in VEIL (about:preferences, the Library, about:addons, about:config,
about:support, ...). Only the names in VeilChromeAddress's allowlist are
mapped; every other chrome:// address, including the browser's own
resources, is left alone.

Names VEIL deliberately lacks show a one-line reason and open nothing:
passwords (a saved login would link visits that New Identity keeps
apart), sync, profiles and the Chrome Web Store.

While such an address is typed, VeilChromeUrlbarProvider has priority, so
the text never reaches search suggestions, history matching or a search
engine, and running it adds no history.""",
             "Chrome users' addresses must work without leaking what they typed")


SERIES = [
    ("0001", p0001_branding),
    ("0002", p0002_chrome),
    ("0003", p0003_guard),
    ("0004", p0004_no_tor_off),
    # 0005 [update] (p0005_mar_certs) is inserted by cut() once VEIL's MAR
    # certificates exist in veil-update/certs.
    ("0006", p0006_commands),
    ("0007", p0007_vpn),
    ("0008", p0008_geodata),
    ("0009", p0009_hrvst),
    ("0010", p0010_google_only),
    ("0011", p0011_chrome_addresses),
]


def series(update_dir: Path = UPDATE_DIR) -> list:
    certs = mar_certs(update_dir)
    if certs is None:
        return list(SERIES)
    p0005 = ("0005", lambda t: p0005_mar_certs(t, certs))
    return [s for s in SERIES if s[0] < "0005"] + [p0005] + [s for s in SERIES if s[0] > "0005"]


def cut(tree: Path, out: Path, update_dir: Path = UPDATE_DIR) -> list[Path]:
    tree, out = tree.resolve(), out.resolve()
    plan = series(update_dir)
    t = Tree(tree)
    if t.git("status", "--porcelain").strip():
        raise SystemExit(f"{tree} has uncommitted changes")
    t.lf_checkout()
    base = t.git("rev-parse", "HEAD").strip()
    # In a verified subset, the base commit names the upstream commit it holds.
    m = re.search(r"\(([0-9a-f]{40})\)", t.git("log", "-1", "--format=%s", base))
    upstream = m.group(1) if m else base
    for number, fn in plan:
        fn(t)
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.patch"):
        old.unlink()
    names = t.git("format-patch", "--binary", "--no-signature", "--zero-commit", "--full-index",
                  "-o", str(out), f"{base}..HEAD").split()
    # Number files as the plan does (0001, 0002, 0003, 0004, 0006).
    paths = []
    for (number, _), name in zip(plan, names):
        src = Path(name)
        dst = out / (number + src.name[4:])
        src.rename(dst)
        paths.append(dst)
    (out / "series").write_text(
        "# VEIL patch series awaiting review, cut by veil-browser/tools/cut_patches.py\n"
        f"# against tor-browser {upstream}.\n"
        + ("# Apply in order.\n" if any(n == "0005" for n, _ in plan)
           else "# Apply in order. 0005 [update] is cut once VEIL's MAR certificates exist.\n")
        + "".join(p.name + "\n" for p in paths), encoding="utf-8", newline="\n")
    return paths


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__.strip().splitlines()[2].strip())
    try:
        for p in cut(Path(sys.argv[1]), Path(sys.argv[2])):
            print(p.name)
    except AnchorError as exc:
        sys.exit(f"cut_patches: upstream changed; fix the anchor:\n{exc}")
