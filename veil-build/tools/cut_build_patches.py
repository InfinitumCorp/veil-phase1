#!/usr/bin/env python3
"""Cut VEIL's tor-browser-build patch series.

    python3 veil-build/tools/cut_build_patches.py TBB_TREE OUT_DIR

TBB_TREE is a git checkout of tor-browser-build at the pinned tag, on a clean
branch. Like veil-browser/tools/cut_patches.py, every edit is anchored on
exact upstream text and the output is byte-identical when re-run.

Why this series exists: tor-browser-build fetches tor-browser by its own
pinned tag from gitlab.torproject.org. Without these changes it would build
stock Tor Browser, not VEIL. The patch points the firefox project at the
VEIL branch that bootstrap.sh checked out and patched, by commit, and gives
VEIL its own update server and MAR channel IDs.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "veil-browser" / "tools"))
from cut_patches import AnchorError, Tree  # noqa: E402

# Placeholder until VEIL's update service exists (see veil-update/channels.json):
# an .invalid host can never resolve, so no update is fetched from anywhere else.
UPDATER_URL = "https://update.veil.invalid/update_3/"
MAR_ID_PREFIX = "veil-infinitum"
GEO_LOCK = Path(__file__).resolve().parents[2] / "veil-browser" / "data" / "geo" / "geo-lock.json"


def geosite_pin(lock: Path = GEO_LOCK) -> dict:
    """The geosite entry of VEIL's geo lockfile (URL and SHA-256), checked."""
    sys.path.insert(0, str(lock.resolve().parents[2] / "tools"))
    from fetch_geo import load_lock  # validates hosts, hash shape, allowed projects
    data = load_lock(lock)
    return next(d for d in data["datasets"] if d["id"] == "geosite")


def p0001_build_veil(t: Tree) -> None:
    cfg = "projects/firefox/config"
    t.replace(cfg, """\
git_hash: '[% c("var/project-name") %]-[% c("var/firefox_version") %]-[% c("var/browser_branch") %]-build[% c("var/browser_build") %]'
tag_gpg_id: 1
git_url: https://gitlab.torproject.org/tpo/applications/tor-browser.git
""", """\
# VEIL: build the VEIL branch that veil-build/bootstrap.sh checked out and
# patched, by commit. bootstrap.sh verified the upstream tag's signature
# before applying VEIL's patches, records both commits in pin.lock, and
# writes these two values into rbm.local.conf.
git_hash: '[% c("var/veil_browser_commit") %]'
tag_gpg_id: 0
git_url: '[% c("var/veil_browser_git_url") %]'
""")
    t.replace(cfg, """\
  updater_url: 'https://aus1.torproject.org/torbrowser/update_3/'
  mar_id_prefix: 'torbrowser-torproject'
""", f"""\
  # VEIL: VEIL's own update server and MAR channel IDs, so a VEIL install
  # never takes a Tor Browser update and vice versa.
  updater_url: '{UPDATER_URL}'
  mar_id_prefix: '{MAR_ID_PREFIX}'
""")
    t.replace(cfg, """\
  nightly:
    git_hash: '[% c("var/project-name") %]-[% c("var/firefox_version") %]-[% c("var/browser_branch") %]'
    tag_gpg_id: 0
""", """\
  nightly:
    git_hash: '[% c("var/veil_browser_commit") %]'
    tag_gpg_id: 0
""")
    t.replace(cfg, """\
      updater_url: 'https://nightlies.tbb.torproject.org/nightly-updates/updates/[% c("var/nightly_updates_publish_dir") %]'
""", f"""\
      updater_url: '{UPDATER_URL.replace("update_3/", "nightly/")}'
""")
    t.commit("update", "Build VEIL's tor-browser branch with VEIL update settings", """
tor-browser-build fetches tor-browser by its own pinned tag, so on its
own it would build stock Tor Browser. Point the firefox project at the
VEIL branch that bootstrap.sh checked out, verified and patched (by
commit, from rbm.local.conf), and give VEIL its own update URL and MAR
channel ID prefix.

The update URL is a placeholder on .invalid until VEIL's update service
exists, so a VEIL build can never fetch an update from anywhere else.""",
             "Without this, the build would produce Tor Browser instead of VEIL")


def p0002_geosite(t: Tree) -> None:
    pin = geosite_pin()
    t.insert_before("projects/browser/config", """  - project: manual
    name: manual
""", f"""  # VEIL: the pinned v2fly geosite list for optional ad and tracker
  # blocking (veil-browser/data/geo/geo-lock.json, tag {pin["tag"]}).
  - URL: {pin["url"]}
    name: veil-geosite
    sha256sum: {pin["sha256"]}
    enable: '[% !c("var/android") %]'
""")
    t.insert_after("projects/browser/build", """[% IF !c("var/macos") && c("var/tor-browser") -%]
  cp "$TBDIR/$EXTSPATH/{73a6fe31-595d-460b-a920-fcc0f8843232}.xpi" "$TBDIR/$PROFILEPATH/"
[% END %]
""", """
# VEIL: install the pinned geosite list where VeilGeoNavigation looks for
# it (veil-geo/ in the binary's directory; Contents/Resources on macOS). It
# is read only when veil.geosite.extraBlocking is true, and its SHA-256 is
# checked again against geo-lock.json before use.
[% IF !c("var/android") -%]
for tbdir in "${TBDIRS[@]}"
do
  [% IF c("var/macos") -%]
  geodir="$tbdir/Contents/Resources/veil-geo"
  [% ELSE -%]
  geodir="$tbdir/veil-geo"
  [% END -%]
  mkdir -p "$geodir"
  cp [% c('input_files_by_name/veil-geosite') %] "$geodir/geosite.dat"
done
[% END -%]
""")
    t.commit("content", "Ship the pinned geosite list in veil-geo/", f"""
VEIL's optional ad and tracker blocking (veil.geosite.extraBlocking, off
by default) reads geosite.dat from veil-geo/ beside the browser binary.
Fetch it as an rbm input file from the URL in geo-lock.json, checked
against the lock's SHA-256 ({pin["sha256"][:12]}...), and install it there
for every desktop target. Nothing reads it while the setting is off.""",
             "The blocking feature ships with its list instead of needing a manual copy")


SERIES = [("0001", p0001_build_veil), ("0002", p0002_geosite)]


def cut(tree: Path, out: Path) -> list[Path]:
    tree, out = tree.resolve(), out.resolve()
    t = Tree(tree)
    if t.git("status", "--porcelain").strip():
        raise SystemExit(f"{tree} has uncommitted changes")
    t.lf_checkout()
    base = t.git("rev-parse", "HEAD").strip()
    for _, fn in SERIES:
        fn(t)
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("*.patch"):
        old.unlink()
    names = t.git("format-patch", "--no-signature", "--zero-commit", "--full-index",
                  "-o", str(out), f"{base}..HEAD").split()
    paths = [Path(n) for n in names]
    (out / "series").write_text(
        "# VEIL tor-browser-build patch series awaiting review, cut by\n"
        f"# veil-build/tools/cut_build_patches.py against tor-browser-build {base}.\n"
        + "".join(p.name + "\n" for p in paths), encoding="utf-8", newline="\n")
    return paths


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__.strip().splitlines()[2].strip())
    try:
        for p in cut(Path(sys.argv[1]), Path(sys.argv[2])):
            print(p.name)
    except AnchorError as exc:
        sys.exit(f"cut_build_patches: upstream changed; fix the anchor:\n{exc}")
