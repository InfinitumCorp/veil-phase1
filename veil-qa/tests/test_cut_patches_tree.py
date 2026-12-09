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
