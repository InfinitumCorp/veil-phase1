import os
import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]

# On Windows a bare "bash" in subprocess resolves through System32 first, which
# is WSL's bash and cannot open C:\ paths. Use the bash found on PATH instead.
BASH = shutil.which("bash") or "bash"


def browser_path():
    """A Chrome or Chromium for the real-browser tests, or None.

    $VEIL_TEST_CHROME wins; then the usual command names on PATH; then the
    standard install locations on Windows and macOS.
    """
    env = os.environ.get("VEIL_TEST_CHROME")
    if env:
        return env if Path(env).is_file() else None
    for name in ("google-chrome", "chromium", "chromium-browser", "chrome"):
        path = shutil.which(name)
        if path:
            return path
    candidates = [Path("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"),
                  Path("/Applications/Chromium.app/Contents/MacOS/Chromium")]
    for var in ("PROGRAMFILES", "PROGRAMFILES(X86)", "LOCALAPPDATA"):
        base = os.environ.get(var)
        if base:
            candidates.append(Path(base) / "Google" / "Chrome" / "Application" / "chrome.exe")
    for c in candidates:
        if c.is_file():
            return str(c)
    return None

for tool_dir in ("veil-build/scripts", "veil-browser/tools", "veil-chrome/tools", "veil-update/tools"):
    sys.path.insert(0, str(ROOT / tool_dir))


@pytest.fixture
def root() -> Path:
    return ROOT


CHANGE_ID = "Change-Id: I0123456789abcdef0123456789abcdef01234567"


@pytest.fixture
def hostile_git(tmp_path_factory, monkeypatch):
    """A builder's own global git config that would change VEIL's commits if the
    tools let it: commit-msg and prepare-commit-msg hooks that add a Gerrit
    Change-Id line, a global ignore file listing build/ and *.svg, and a Latin-1
    commit encoding. Checked here to really take effect, so tests using it can't
    pass vacuously."""
    import subprocess
    d = tmp_path_factory.mktemp("hostile-git")
    hooks = d / "hooks"
    hooks.mkdir()
    for name in ("commit-msg", "prepare-commit-msg"):
        hook = hooks / name
        hook.write_bytes(('#!/bin/sh\necho "%s" >> "$1"\n' % CHANGE_ID).encode())
        hook.chmod(0o755)
    (d / "ignore").write_bytes(b"build/\n*.svg\n")
    (d / "gitconfig").write_text(
        f"[core]\n\thooksPath = {hooks.as_posix()}\n\texcludesFile = {(d / 'ignore').as_posix()}\n"
        "[i18n]\n\tcommitEncoding = ISO-8859-1\n"
        "[user]\n\tname = Builder\n\temail = builder@example.invalid\n", encoding="utf-8")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(d / "gitconfig"))
    probe = d / "probe"
    subprocess.run(["git", "init", "-q", str(probe)], check=True)
    (probe / "build").mkdir()
    (probe / "build" / "f").write_bytes(b"x\n")
    subprocess.run(["git", "-C", str(probe), "add", "-A"], check=True)
    subprocess.run(["git", "-C", str(probe), "-c", "commit.gpgSign=false", "commit", "-q", "--allow-empty", "-m", "probe"],
                   check=True)
    message = subprocess.run(["git", "-C", str(probe), "log", "-1", "--format=%B"],
                             capture_output=True, text=True, check=True).stdout
    tracked = subprocess.run(["git", "-C", str(probe), "ls-files"], capture_output=True, text=True, check=True).stdout
    assert CHANGE_ID in message and tracked == "", (message, tracked)
    return d
