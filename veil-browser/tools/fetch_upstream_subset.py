#!/usr/bin/env python3
"""Fetch the tor-browser files VEIL's patches touch, by git blob id.

    python3 veil-browser/tools/fetch_upstream_subset.py SUBSET.tar
    python3 veil-browser/tools/import_upstream_subset.py SUBSET.tar WORK_DIR

The pending patches are written with --full-index, so every change to an
upstream file names that file's exact upstream blob id. This tool reads those
ids, downloads each blob from gitlab.torproject.org's API (no clone of the
Firefox-sized repository), checks every download against its id, and writes
the tar with MANIFEST.json that import_upstream_subset.py expects. A blob
that does not hash to its id stops the run and nothing is written.

The tar is upstream source; it is a build input and is never committed.
"""
from __future__ import annotations

import argparse
import hashlib
import io
import json
import re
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
    args = ap.parse_args(argv)
    tag = args.tag
    if tag is None:
        conf = (ROOT / "veil-build" / "veil.conf").read_text(encoding="utf-8")
        m = re.search(r"^TOR_BROWSER_TAG=(\S+)$", conf, re.M)
        tag = m.group(1) if m else "unknown"
    try:
        commit, patches = series_patches(args.pending)
        files = upstream_files(patches)
        n = build_subset(args.out, commit, tag, files)
    except (FetchError, OSError) as exc:
        print(f"fetch_upstream_subset: {exc}", file=sys.stderr)
        return 1
    print(f"wrote {args.out}: {n} files of {tag} ({commit}), each checked against its blob id")
    return 0


if __name__ == "__main__":
    sys.exit(main())
