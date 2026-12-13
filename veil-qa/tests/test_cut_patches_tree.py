"""cut_patches.Tree edits upstream files without touching their line endings."""
import shutil
import subprocess

import pytest

from cut_patches import Tree


def test_replace_keeps_crlf_line_endings(tmp_path):
    f = tmp_path / "build" / "win.bat"
    f.parent.mkdir()
    f.write_bytes(b"@echo off\r\nset A=1\r\nexit 0\r\n")
    Tree(tmp_path).replace("build/win.bat", "set A=1", "set A=2")
    assert f.read_bytes() == b"@echo off\r\nset A=2\r\nexit 0\r\n"


def test_write_text_is_utf8_with_lf(tmp_path):
    Tree(tmp_path).write("x/y.txt", "VEIL™\n")
    assert (tmp_path / "x" / "y.txt").read_bytes() == "VEIL™\n".encode("utf-8")


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_git_never_converts_line_endings(tmp_path):
    # Git for Windows defaults to core.autocrlf=true; commits made by the cutter
    # must hold exactly the bytes it wrote, whatever the user's git config says.
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    subprocess.run(["git", "-C", str(tmp_path), "config", "core.autocrlf", "true"], check=True)
    t = Tree(tmp_path)
    t.write("a.txt", "one\ntwo\n")
    t.commit("test", "add a", "body", "test")
    blob = subprocess.run(["git", "-C", str(tmp_path), "cat-file", "blob", "HEAD:a.txt"],
                          capture_output=True, check=True).stdout
    assert blob == b"one\ntwo\n"
    t.write("b.bat", b"x\r\ny\r\n")
    t.commit("test", "add b", "body", "test")
    blob = subprocess.run(["git", "-C", str(tmp_path), "cat-file", "blob", "HEAD:b.bat"],
                          capture_output=True, check=True).stdout
    assert blob == b"x\r\ny\r\n"


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_commit_messages_are_utf8_on_any_locale(tmp_path):
    subprocess.run(["git", "init", "-q", str(tmp_path)], check=True)
    t = Tree(tmp_path)
    t.write("a.txt", "a\n")
    t.commit("test", "Add SCALVS.ai™", "ÆTHER™ body", "test")
    raw = subprocess.run(["git", "-C", str(tmp_path), "cat-file", "commit", "HEAD"],
                         capture_output=True, check=True).stdout
    assert "Add SCALVS.ai™\n\nÆTHER™ body\n".encode("utf-8") in raw
    assert b"\r" not in raw


def _clean_repo(path):
    subprocess.run(["git", "init", "-q", str(path)], check=True)
    (path / "up.txt").write_bytes(b"upstream\n")
    t = Tree(path)
    t.commit("test", "upstream", "base", "test")
    return t, t.git("rev-parse", "HEAD").strip()


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_a_failed_series_leaves_the_tree_as_it_was(tmp_path):
    from cut_patches import AnchorError

    t, base = _clean_repo(tmp_path)

    def first(tree):
        tree.write("veil/new.txt", "new\n")
        tree.replace("up.txt", "upstream", "veil")
        tree.commit("chrome", "first", "body", "test")

    def second(tree):
        tree.write("veil/half.txt", "half\n")
        tree.replace("up.txt", "moved anchor", "x")

    with pytest.raises(AnchorError):
        t.apply_series([("0001", first), ("0002", second)])
    assert t.git("rev-parse", "HEAD").strip() == base
    assert t.git("status", "--porcelain", "--ignored").strip() == ""
    assert (tmp_path / "up.txt").read_bytes() == b"upstream\n"
    # ... so the same series can be cut again once the anchor is fixed.
    assert t.apply_series([("0001", first)]) == base


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_a_dirty_tree_is_refused_and_left_alone(tmp_path):
    t, base = _clean_repo(tmp_path)
    (tmp_path / "mine.txt").write_text("work in progress", encoding="utf-8")
    with pytest.raises(SystemExit, match="uncommitted changes"):
        t.apply_series([])
    assert (tmp_path / "mine.txt").read_text(encoding="utf-8") == "work in progress"


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_cutting_outside_a_git_checkout_is_a_message_not_a_traceback(tmp_path):
    import os
    import sys
    from pathlib import Path
    root = Path(__file__).resolve().parents[2]
    # pytest's temp dir may itself sit inside some git checkout (a CI workspace,
    # a home directory under git); stop git's upward search above tmp_path so
    # the test really runs outside one.
    env = {**os.environ, "GIT_CEILING_DIRECTORIES": str(tmp_path.parent)}
    for tool in ("veil-browser/tools/cut_patches.py", "veil-build/tools/cut_build_patches.py"):
        r = subprocess.run([sys.executable, "-I", str(root / tool), str(tmp_path), str(tmp_path / "out")],
                           capture_output=True, text=True, env=env)
        assert r.returncode == 1
        assert "Traceback" not in r.stderr
        assert "git status --porcelain failed" in r.stderr


def test_a_branding_failure_is_make_brandings_message_not_a_git_error(tmp_path):
    pytest.importorskip("PIL")
    import cut_patches
    # No browser/branding/tb-release: make_branding stops with its own reason.
    with pytest.raises(SystemExit) as info:
        cut_patches.p0001_branding(Tree(tmp_path))
    message = str(info.value)
    assert message.startswith("cut_patches: branding failed")
    assert "is this a tor-browser tree?" in message
    assert "git" not in message.split("\n")[0]
