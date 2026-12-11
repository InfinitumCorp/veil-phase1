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

def pytest_configure(config):
    """Short tracebacks unless asked otherwise (--tb=...).

    The default ("auto") prints the last frame long, with its arguments. When
    a subprocess.run(..., env={**os.environ, ...}) call fails, that frame is
    inside subprocess and its kwargs hold the whole environment: every API key
    and token of the machine or CI runner went into the test log."""
    if getattr(config.option, "tbstyle", "auto") == "auto":
        config.option.tbstyle = "short"


for tool_dir in ("veil-build/scripts", "veil-browser/tools", "veil-chrome/tools", "veil-update/tools"):
    sys.path.insert(0, str(ROOT / tool_dir))


@pytest.fixture
def root() -> Path:
    return ROOT
