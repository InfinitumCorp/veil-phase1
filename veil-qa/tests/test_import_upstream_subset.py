"""import_upstream_subset.py accepts only files whose git blob ids match the manifest."""
import io
import json
import subprocess
import tarfile

import pytest

import import_upstream_subset as ius


def make_tar(path, files, manifest_files=None):
    manifest = {"repo": "https://example.invalid/tor-browser.git", "commit": "c" * 40, "tag": "tor-browser-test",
                "files": manifest_files or [{"path": p, "id": ius.git_blob_id(d), "mode": "100644"} for p, d in files.items()]}
    with tarfile.open(path, "w") as tar:
        for name, data in [("MANIFEST.json", json.dumps(manifest).encode()), *files.items()]:
            info = tarfile.TarInfo(name); info.size = len(data)
            tar.addfile(info, io.BytesIO(data))


def test_blob_id_matches_git(tmp_path):
    f = tmp_path / "x"; f.write_bytes(b"hello\n")
    assert ius.git_blob_id(b"hello\n") == subprocess.run(["git", "hash-object", str(f)], capture_output=True, text=True).stdout.strip()


def test_imports_verified_files(tmp_path):
    files = {"browser/a.js": b"a\n", "toolkit/b/c.mjs": b"c\n"}
    make_tar(tmp_path / "s.tar", files)
    assert ius.import_subset(tmp_path / "s.tar", tmp_path / "work") == "c" * 40
    assert (tmp_path / "work" / "toolkit/b/c.mjs").read_bytes() == b"c\n"


def test_rejects_changed_file(tmp_path):
    make_tar(tmp_path / "s.tar", {"browser/a.js": b"tampered\n"},
             [{"path": "browser/a.js", "id": ius.git_blob_id(b"a\n"), "mode": "100644"}])
    with pytest.raises(ValueError, match="hash mismatch"):
        ius.import_subset(tmp_path / "s.tar", tmp_path / "work")


def test_rejects_unsafe_paths(tmp_path):
    make_tar(tmp_path / "s.tar", {"../evil": b"x"})
    with pytest.raises(ValueError, match="unsafe"):
        ius.import_subset(tmp_path / "s.tar", tmp_path / "work")


def test_crlf_files_and_exec_bits_survive_any_git_config(tmp_path):
    # Upstream has CRLF files (.bat etc.) and executable scripts. With
    # core.autocrlf=true (Git for Windows default) git add would rewrite the
    # CRLF file, and with core.fileMode=false the exec bit would be dropped.
    files = {"build/run.bat": b"@echo off\r\nexit 0\r\n", "mach": b"#!/bin/sh\necho hi\n"}
    manifest = [{"path": "build/run.bat", "id": ius.git_blob_id(files["build/run.bat"]), "mode": "100644"},
                {"path": "mach", "id": ius.git_blob_id(files["mach"]), "mode": "100755"}]
    make_tar(tmp_path / "s.tar", files, manifest)
    work = tmp_path / "work"
    ius.import_subset(tmp_path / "s.tar", work)
    tree = subprocess.run(["git", "-C", str(work), "ls-tree", "-r", "HEAD"],
                          capture_output=True, text=True, check=True).stdout
    entries = {line.split("\t", 1)[1]: line.split()[:3] for line in tree.splitlines()}
    assert entries["build/run.bat"] == ["100644", "blob", manifest[0]["id"]]
    assert entries["mach"] == ["100755", "blob", manifest[1]["id"]]


@pytest.mark.parametrize("bad", [r"a\..\evil", "C:evil", "/abs", "a/../../evil"])
def test_rejects_windows_style_unsafe_paths(tmp_path, bad):
    make_tar(tmp_path / "s.tar", {bad: b"x"})
    with pytest.raises(ValueError, match="unsafe"):
        ius.import_subset(tmp_path / "s.tar", tmp_path / "work")


@pytest.mark.parametrize("bad", [".git/hooks/post-commit", ".GIT/hooks/post-commit", ".Git/config",
                                 "a/.git./config", ".git /config", "GIT~1/hooks/post-commit", "git~2/config"])
def test_rejects_every_spelling_of_the_git_directory(tmp_path, bad):
    # On Windows and macOS ".GIT" is ".git": a hook written there would run at
    # the import's own `git commit`.
    make_tar(tmp_path / "s.tar", {bad: b"#!/bin/sh\necho owned\n"})
    with pytest.raises(ValueError, match="unsafe"):
        ius.import_subset(tmp_path / "s.tar", tmp_path / "work")
    assert not (tmp_path / "work").exists()


@pytest.mark.parametrize("ok", [".github/workflows/x.yml", "a/.gitignore", "gitx/y", "a/git~/b"])
def test_names_that_only_look_like_git_are_fine(ok):
    assert ius.safe_path(ok)


GOOD_ID = "e" * 40


@pytest.mark.parametrize("manifest", [
    [],
    {"files": "x"},
    {"repo": "r", "commit": "c", "tag": "t", "files": [["browser/a.js"]]},
    {"repo": "r", "commit": "c", "tag": "t", "files": [{"path": "browser/a.js", "id": 5}]},
    {"repo": "r", "commit": "c", "tag": "t", "files": []},
    {"repo": 1, "commit": "c", "tag": "t", "files": [{"path": "browser/a.js", "id": GOOD_ID}]},
    {"repo": "r", "commit": "c", "tag": "t", "files": [{"path": "browser/a.js", "id": GOOD_ID, "mode": "120000"}]},
    {"repo": "r", "commit": "c", "tag": "t", "files": [{"path": "browser/a.js", "id": GOOD_ID},
                                                       {"path": "browser/a.js", "id": GOOD_ID}]},
])
def test_misshapen_manifest_is_a_value_error(tmp_path, manifest):
    # A list, a missing field or a symlink mode was a TypeError/KeyError traceback
    # (or a confusing "committed as" mismatch) instead of a clear refusal.
    raw = json.dumps(manifest).encode()
    with tarfile.open(tmp_path / "s.tar", "w") as tar:
        for name, data in [("MANIFEST.json", raw), ("browser/a.js", b"a\n")]:
            info = tarfile.TarInfo(name); info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    with pytest.raises(ValueError, match="MANIFEST.json"):
        ius.import_subset(tmp_path / "s.tar", tmp_path / "work")
    assert not (tmp_path / "work").exists()


def test_command_line_reports_errors_without_a_traceback(tmp_path, root):
    import sys
    make_tar(tmp_path / "s.tar", {"browser/a.js": b"a\n"},
             [{"path": "browser/a.js", "id": ius.git_blob_id(b"other\n"), "mode": "100644"}])
    r = subprocess.run([sys.executable, str(root / "veil-browser/tools/import_upstream_subset.py"),
                        str(tmp_path / "s.tar"), str(tmp_path / "work")], capture_output=True, text=True)
    assert r.returncode == 1
    assert "hash mismatch" in r.stderr and "Traceback" not in r.stderr


def test_imports_files_the_builders_global_ignore_lists(tmp_path, hostile_git):
    # The builder's core.excludesFile ("build/", "*.svg") made git add skip upstream
    # files, so the import failed its own tree check; their hooks could edit the commit.
    from conftest import CHANGE_ID
    files = {"build/moz.configure/init.configure": b"x\n", "browser/branding/logo.svg": b"<svg/>\n"}
    make_tar(tmp_path / "s.tar", files)
    work = tmp_path / "work"
    assert ius.import_subset(tmp_path / "s.tar", work) == "c" * 40
    listed = subprocess.run(["git", "-C", str(work), "ls-files"], capture_output=True, text=True, check=True).stdout
    assert sorted(listed.split()) == sorted(files)
    message = subprocess.run(["git", "-C", str(work), "log", "-1", "--format=%B"],
                             capture_output=True, text=True, check=True).stdout
    assert CHANGE_ID not in message
