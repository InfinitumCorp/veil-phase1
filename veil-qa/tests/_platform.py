"""Lets the suites run on Windows build hosts as well as Linux CI.

On Windows, `subprocess.run(["bash", ...])` finds WSL's bash in System32
before Git for Windows' bash, and the MSYS tools (bash, gpg) that ship with
Git for Windows want POSIX-style paths such as /c/Users/... in their
arguments and environment. On Linux and macOS these helpers change nothing.
"""
import os
import shutil
import sys
from pathlib import PureWindowsPath

WINDOWS = sys.platform == "win32"

# The bash on PATH, not the System32 WSL launcher.
BASH = (shutil.which("bash") or "bash") if WINDOWS else "bash"
PYTHON = sys.executable


def _is_msys(tool: str) -> bool:
    found = shutil.which(tool)
    if not found:
        return False
    parts = [p.lower() for p in PureWindowsPath(found).parts]
    return "usr" in parts and "bin" in parts


def tool_path(path, tool: str = "bash") -> str:
    """`path` as `tool` expects it: a drive path such as C:/x/y becomes /c/x/y for an MSYS tool on Windows."""
    p = os.fspath(path)
    if not (WINDOWS and _is_msys(tool)):
        return p
    w = PureWindowsPath(p)
    if not w.drive or not w.drive.endswith(":"):
        return w.as_posix()
    return "/" + w.drive[0].lower() + "/" + "/".join(w.parts[1:])


_CHROME_NAMES = ("google-chrome", "google-chrome-stable", "chromium", "chromium-browser")
_CHROME_PATHS = (
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
)


def find_chrome():
    """A Chrome or Chromium to drive headless, or None. $VEIL_QA_CHROME wins."""
    override = os.environ.get("VEIL_QA_CHROME")
    if override:
        return override if os.path.isfile(override) else None
    for name in _CHROME_NAMES:
        found = shutil.which(name)
        if found:
            return found
    local = os.environ.get("LOCALAPPDATA")
    extra = (os.path.join(local, "Google", "Chrome", "Application", "chrome.exe"),) if local else ()
    for candidate in (*_CHROME_PATHS, *extra):
        if os.path.isfile(candidate):
            return candidate
    return None
