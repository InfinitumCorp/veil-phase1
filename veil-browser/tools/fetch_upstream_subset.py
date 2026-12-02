#!/usr/bin/env python3
"""Fetch the tor-browser files VEIL's patches touch, by git blob id.

    python3 veil-browser/tools/fetch_upstream_subset.py SUBSET.tar
    python3 veil-browser/tools/fetch_upstream_subset.py SUBSET.tar --tag NEW_TAG --rebase-onto TREES_DIR
    python3 veil-browser/tools/import_upstream_subset.py SUBSET.tar WORK_DIR

The pending patches are written with --full-index, so every change to an
upstream file names that file's exact upstream blob id. This tool reads those
ids, downloads each blob from gitlab.torproject.org's API (no clone of the
Firefox-sized repository), checks every download against its id, and writes
the tar with MANIFEST.json that import_upstream_subset.py expects. A blob
that does not hash to its id stops the run and nothing is written.

With --rebase-onto, the same paths are taken at a newer signed upstream tag
instead, with blob ids read from that tag's tree (see rebase_files).

The tar is upstream source; it is a build input and is never committed.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
import subprocess
import sys
import tarfile
import time
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Callable

ROOT = Path(__file__).resolve().parents[2]
PENDING = ROOT / "veil-browser" / "patches" / "pending"
COMPONENT = "browser/components/veil/"
PROJECT = "tpo/applications/tor-browser"
REPO = "https://gitlab.torproject.org/tpo/applications/tor-browser.git"
API = "https://gitlab.torproject.org/api/v4/projects/{project}/repository/blobs/{blob}/raw"
MAX_BYTES = 16 * 1024 * 1024
ZERO = "0" * 40

DIFF_RE = re.compile(r"^diff --git a/(\S+) b/\S+$")
INDEX_RE = re.compile(r"^index ([0-9a-f]{40})\.\.[0-9a-f]{40}(?: (\d{6}))?$")
SERIES_BASE_RE = re.compile(r"against tor-browser ([0-9a-f]{40})")


# Upstream files a patch planned but not yet cut will touch: 0005 [update]
# replaces the MAR certificates once VEIL's key ceremony has made them. They
# are fetched with the rest so cut_patches.py can cut 0005 on the subset.
# Blob ids are at PLANNED_BASE; after a rebase, rebase_files reads new ones.
PLANNED_BASE = "a78fdb0765d143721ca0a9587ae738c0f9694df2"
PLANNED_FILES = [
    {"path": "toolkit/mozapps/update/updater/moz.build", "id": "fb5999b4af099b20f73a8ada811a3bc3f0e7c52e", "mode": "100644"},
    {"path": "toolkit/mozapps/update/updater/nightly_aurora_level3_primary.der", "id": "d579cf801e1a3ef89e743a2cfa13ccdd1375a39d", "mode": "100644"},
    {"path": "toolkit/mozapps/update/updater/nightly_aurora_level3_secondary.der", "id": "7cbfa77d06e7a30ff9ba8be81bc483aa21f48c02", "mode": "100644"},
    {"path": "toolkit/mozapps/update/updater/release_primary.der", "id": "0103a171de88ab508c0110510e8dc99ff649b80c", "mode": "100644"},
    {"path": "toolkit/mozapps/update/updater/release_secondary.der", "id": "fcee3944e9b7ad5b35f766296054f01c68cdbb73", "mode": "100644"},
]


def with_planned(base: str, files: list[dict]) -> list[dict]:
    """files plus PLANNED_FILES the series does not touch yet (only at PLANNED_BASE)."""
    have = {f["path"] for f in files}
    missing = [f for f in PLANNED_FILES if f["path"] not in have]
    if missing and base != PLANNED_BASE:
        raise FetchError(f"PLANNED_FILES are pinned to {PLANNED_BASE[:12]}, the series to {base[:12]}; "
                         "update PLANNED_FILES (or use --rebase-onto)")
    return sorted(files + missing, key=lambda f: f["path"])


class FetchError(Exception):
    pass


def git_blob_id(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def upstream_files(patches: list[Path]) -> list[dict]:
    """Upstream files the series changes, with their blob id before VEIL's first change.

    New files (zero pre-image) and VEIL's own component are not upstream.
    """
    files: dict[str, dict] = {}
    for patch in patches:
        path = None
        for line in patch.read_text(encoding="utf-8", errors="replace").splitlines():
            m = DIFF_RE.match(line)
            if m:
                path = m.group(1)
                continue
            m = INDEX_RE.match(line)
            if m and path:
                pre, mode = m.group(1), m.group(2)
                if pre != ZERO and path not in files and not path.startswith(COMPONENT):
                    if mode is None:
                        raise FetchError(f"{patch.name}: {path} has no file mode on its index line")
                    files[path] = {"path": path, "id": pre, "mode": mode}
                path = None
    return [files[p] for p in sorted(files)]


def series_patches(pending: Path) -> tuple[str, list[Path]]:
    series = (pending / "series").read_text(encoding="utf-8")
    m = SERIES_BASE_RE.search(series)
    if not m:
        raise FetchError("series does not name the tor-browser commit it was cut against")
    names = [l.strip() for l in series.splitlines() if l.strip() and not l.startswith("#")]
    return m.group(1), [pending / n for n in names]


def rebase_files(files: list[dict], git_dir: Path, tag: str) -> tuple[str, list[dict]]:
    """The same upstream paths at a newer signed tag, with that tag's blob ids.

    git_dir holds the tag's trees but no file contents, which takes about a
    minute to fetch for tor-browser (see --rebase-onto). Blob ids then come
    from the tag's own tree, so every download is still checked against an
    id that the signed tag commits to, not against what the API says.
    """
    def git(*args: str) -> str:
        r = subprocess.run(["git", "-C", str(git_dir), *args], capture_output=True, text=True)
        if r.returncode != 0:
            raise FetchError(f"git {' '.join(args)}: {r.stderr.strip()}")
        return r.stdout
    commit = git("rev-parse", "--verify", f"refs/tags/{tag}^{{commit}}").strip()
    out = []
    for f in files:
        line = git("ls-tree", commit, "--", f["path"]).strip()
        m = re.match(r"^(\d{6}) blob ([0-9a-f]{40})\t", line)
        if not m:
            raise FetchError(f"{f['path']} is not a file at {tag}; recut the patches by hand")
        out.append({"path": f["path"], "id": m.group(2), "mode": m.group(1)})
    return commit, out


def fetch_tag_trees(git_dir: Path, tag: str) -> None:
    """Fetch only `tag`, its commit and trees (no blobs, no history) into git_dir."""
    if not (git_dir / ".git").exists() and not (git_dir / "HEAD").exists():
        subprocess.run(["git", "init", "-q", str(git_dir)], check=True)
    r = subprocess.run(["git", "-C", str(git_dir), "fetch", "-q", "--depth=1", "--filter=blob:none", "--no-tags",
                        REPO, f"refs/tags/{tag}:refs/tags/{tag}"], capture_output=True, text=True)
    if r.returncode != 0:
        raise FetchError(f"could not fetch {tag}: {r.stderr.strip()}")


def gitlab_fetch(blob: str) -> bytes:
    url = API.format(project=urllib.parse.quote(PROJECT, safe=""), blob=blob)
    req = urllib.request.Request(url, headers={"User-Agent": "veil-fetch-upstream-subset"})
    last: Exception | None = None
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = resp.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise FetchError(f"blob {blob} is larger than {MAX_BYTES} bytes")
            return data
        except FetchError:
            raise
        except Exception as exc:  # network errors: retry, then give up
            last = exc
            time.sleep(1 + attempt)
    raise FetchError(f"could not fetch blob {blob}: {last}")


def build_subset(out: Path, commit: str, tag: str, files: list[dict],
                 fetch: Callable[[str], bytes] = gitlab_fetch) -> int:
    data = {}
    for f in files:
        body = fetch(f["id"])
        got = git_blob_id(body)
        if got != f["id"]:
            raise FetchError(f"{f['path']}: blob hashes to {got}, expected {f['id']}")
        data[f["path"]] = body
    manifest = {"repo": REPO, "commit": commit, "tag": tag, "files": files}
    tmp = out.with_suffix(out.suffix + ".part")
    with tarfile.open(tmp, "w", format=tarfile.PAX_FORMAT) as tar:
        items = [("MANIFEST.json", json.dumps(manifest, indent=2).encode())]
        items += [(p, data[p]) for p in sorted(data)]
        for name, body in items:
            info = tarfile.TarInfo(name)
            info.size = len(body)
            info.mtime = 0
            tar.addfile(info, io.BytesIO(body))
    tmp.replace(out)
    return len(files)


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    ap.add_argument("out", type=Path, help="tar to write")
    ap.add_argument("--pending", type=Path, default=PENDING)
    ap.add_argument("--tag", default=None, help="upstream tag name (default: from veil-build/veil.conf)")
    ap.add_argument("--rebase-onto", metavar="GIT_DIR",
                    help="fetch the same files at --tag (a newer signed upstream tag) instead of the "
                         "commit the series was cut against; GIT_DIR caches that tag's trees")
    args = ap.parse_args(argv)
    tag = args.tag
    if tag is None:
        conf = (ROOT / "veil-build" / "veil.conf").read_text(encoding="utf-8")
        m = re.search(r"^TOR_BROWSER_TAG=(\S+)$", conf, re.M)
        tag = m.group(1) if m else "unknown"
    try:
        commit, patches = series_patches(args.pending)
        files = with_planned(commit, upstream_files(patches))
        if args.rebase_onto:
            git_dir = Path(args.rebase_onto)
            git_dir.mkdir(parents=True, exist_ok=True)
            fetch_tag_trees(git_dir, tag)
            commit, files = rebase_files(files, git_dir, tag)
        n = build_subset(args.out, commit, tag, files)
    except (FetchError, OSError) as exc:
        print(f"fetch_upstream_subset: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {args.out}: {n} files of {tag} ({commit}), each checked against its blob id")
    return 0


if __name__ == "__main__":
    sys.exit(main())
