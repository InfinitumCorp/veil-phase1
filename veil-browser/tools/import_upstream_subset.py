#!/usr/bin/env python3
"""Import a verified subset of the tor-browser tree for cutting VEIL patches.

When the full repository can't be cloned (no access to gitlab.torproject.org),
the files the VEIL patches touch can be fetched one by one by their git blob
ids and packed as a tar with a MANIFEST.json ({repo, commit, tag, files:
[{path, id, mode}]}). This tool:

  1. checks every file's git blob hash against the id in the manifest, so a
     file that changed in transit (or was swapped) is rejected;
  2. creates a git repository holding those files at their upstream paths,
     committed as "upstream subset of <tag> (<commit>)".

Patches cut on top of that commit with `git format-patch` touch only these
files and carry identical context, so they apply to the full tree at the same
commit. bootstrap.sh's `apply` step is the final proof on the build machine.

    python3 import_upstream_subset.py SUBSET.tar WORK_DIR
"""
from __future__ import annotations

import hashlib
import json
import re
import subprocess
import sys
import tarfile
from pathlib import Path, PurePosixPath


def git_blob_id(data: bytes) -> str:
    return hashlib.sha1(b"blob %d\0" % len(data) + data).hexdigest()


def safe_path(path) -> bool:
    """A relative POSIX path that stays inside the work tree on every OS.

    Backslashes and colons are refused too: on Windows "a\\..\\x" climbs out
    and "C:x" is relative to drive C's current directory, not to WORK_DIR.
    Nothing may be written into the new repository's .git directory."""
    if not isinstance(path, str) or not path or any(c in path for c in "\\:\0"):
        return False
    # Spelled the way git lists it: "./a", "a//b", "a/./b" or "a/" would be
    # written to (and committed as) a different name than the manifest's, and
    # two spellings of one file would both pass the duplicate check.
    raw = path.split("/")
    if any(p in ("", ".") for p in raw):
        return False
    parts = PurePosixPath(path).parts
    return not path.startswith("/") and ".." not in parts and not any(_names_git_dir(p) for p in parts)


def _names_git_dir(part: str) -> bool:
    """True for every spelling a case-insensitive file system (Windows, macOS)
    reads as the repository's .git directory: ".GIT", ".git." and ".git "
    (Windows drops trailing dots and spaces) and the NTFS short name GIT~1.
    A file written there before `git init` would become the new repository's
    config or a hook that `git commit` runs."""
    name = part.rstrip(". ").casefold()
    return name == ".git" or re.fullmatch(r"git~\d+", name) is not None


def check_manifest(manifest) -> None:
    """{repo, commit, tag: text, files: [{path, id: 40 hex, mode?}]}, or ValueError."""
    if not isinstance(manifest, dict):
        raise ValueError("MANIFEST.json is not an object")
    for field in ("repo", "commit", "tag"):
        if not isinstance(manifest.get(field), str) or not manifest[field]:
            raise ValueError(f"MANIFEST.json: {field} missing or not text")
    files = manifest.get("files")
    if not isinstance(files, list) or not files:
        raise ValueError("MANIFEST.json: files missing or not a list")
    seen = set()
    for e in files:
        if (not isinstance(e, dict) or not isinstance(e.get("path"), str)
                or not isinstance(e.get("id"), str) or not re.fullmatch(r"[0-9a-f]{40}", e["id"])):
            raise ValueError(f"MANIFEST.json: bad file entry {e!r}")
        if e.get("mode", "100644") not in ("100644", "100755"):
            raise ValueError(f"MANIFEST.json: {e.get('path')!r} has mode {e.get('mode')!r}")
        # Case-folded: on Windows and macOS "A.js" and "a.js" are one file,
        # and the second would silently overwrite the first.
        key = e["path"].casefold()
        if key in seen:
            raise ValueError(f"MANIFEST.json: {e['path']!r} listed twice (names differing only in case count as one)")
        seen.add(key)


def load(tar_path: Path) -> tuple[dict, dict[str, bytes]]:
    with tarfile.open(tar_path) as tar:
        members = {m.name: m for m in tar.getmembers() if m.isfile()}
        if "MANIFEST.json" not in members:
            raise ValueError("MANIFEST.json missing")
        manifest = json.loads(tar.extractfile(members["MANIFEST.json"]).read())
        check_manifest(manifest)
        data = {}
        for entry in manifest["files"]:
            path = entry["path"]
            if not safe_path(path):
                raise ValueError(f"unsafe path {path!r}")
            if path not in members:
                raise ValueError(f"{path} listed in manifest but not in archive")
            data[path] = tar.extractfile(members[path]).read()
    return manifest, data


def verify(manifest: dict, data: dict[str, bytes]) -> list[str]:
    return [f"{e['path']}: expected {e['id']}, got {git_blob_id(data[e['path']])}"
            for e in manifest["files"] if git_blob_id(data[e["path"]]) != e["id"]]


def import_subset(tar_path: Path, work: Path) -> str:
    manifest, data = load(tar_path)
    bad = verify(manifest, data)
    if bad:
        raise ValueError("hash mismatch:\n  " + "\n  ".join(bad))
    if work.exists() and any(work.iterdir()):
        raise ValueError(f"{work} is not empty")
    work.mkdir(parents=True, exist_ok=True)
    for e in manifest["files"]:
        dest = work / e["path"]
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data[e["path"]])
        if e.get("mode") == "100755":
            dest.chmod(0o755)
    # Commit the bytes exactly as fetched: no CRLF conversion (core.autocrlf
    # is true by default in Git for Windows) and modes from the manifest, not
    # the file system (core.fileMode is false on Windows).
    git = ["git", "-C", str(work), "-c", "user.name=Upstream subset", "-c", "user.email=upstream@invalid",
           "-c", "commit.gpgSign=false", "-c", "core.autocrlf=false", "-c", "core.safecrlf=false"]
    subprocess.run(["git", "init", "-q", "-b", "upstream", str(work)], check=True)
    # A .gitattributes inside the subset must not convert or filter anything on add.
    info = work / ".git" / "info"
    info.mkdir(parents=True, exist_ok=True)
    (info / "attributes").write_text("* -text -filter -ident -working-tree-encoding\n", encoding="utf-8", newline="\n")
    subprocess.run(git + ["add", "-A"], check=True)
    executables = [e["path"] for e in manifest["files"] if e.get("mode") == "100755"]
    if executables:
        subprocess.run(git + ["update-index", "--chmod=+x", "--", *executables], check=True)
    msg = (f"upstream subset of {manifest['tag']} ({manifest['commit']})\n\n"
           f"{len(manifest['files'])} files from {manifest['repo']}, each checked against its git blob id.")
    subprocess.run(git + ["commit", "-q", "-m", msg], check=True)
    # Prove the tree matches upstream file by file: git's own blob ids must equal the manifest's.
    listed = subprocess.run(git + ["ls-tree", "-r", "-z", "HEAD"], capture_output=True, check=True).stdout
    tree = {}
    for record in listed.decode("utf-8").split("\0"):
        if record:
            meta, name = record.split("\t", 1)
            mode, _kind, blob = meta.split()
            tree[name] = (mode, blob)
    for e in manifest["files"]:
        want = ("100755" if e.get("mode") == "100755" else "100644", e["id"])
        if tree.get(e["path"]) != want:
            raise ValueError(f"{e['path']}: committed as {tree.get(e['path'])}, expected {want}")
    return manifest["commit"]


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__.strip().splitlines()[-1])
    try:
        commit = import_subset(Path(sys.argv[1]), Path(sys.argv[2]))
    except (ValueError, OSError, tarfile.TarError, subprocess.CalledProcessError) as exc:
        sys.exit(f"import_upstream_subset: {exc}")
    print(f"imported and verified subset of {commit}")
