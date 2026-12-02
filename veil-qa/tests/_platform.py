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

# shutil.which("bash") finds WSL's System32/WindowsApps shim first. Prefer
# Git for Windows' MSYS bash, which is what tool_path() and the scripts need.
# Git\bin\bash.exe is the wrapper that puts /usr/bin on PATH even without
# -l. usr\bin\bash.exe is the raw MSYS binary and misses dirname unless it
# is a login shell, so it comes after the wrapper.
_GIT_BASH = (
    r"C:\Program Files\Git\bin\bash.exe",
    r"C:\Program Files\Git\usr\bin\bash.exe",
    r"C:\Program Files (x86)\Git\bin\bash.exe",
    r"C:\Program Files (x86)\Git\usr\bin\bash.exe",
)
_WSL_DIR_MARKERS = frozenset({"system32", "sysnative", "windowsapps"})


def _is_wsl_shim(path: str) -> bool:
    parts = {p.lower() for p in PureWindowsPath(path).parts}
    return bool(parts & _WSL_DIR_MARKERS)


def _find_bash() -> str:
    candidates = []
    for folder in os.environ.get("PATH", "").split(os.pathsep):
        candidate = os.path.join(folder, "bash.exe")
        if os.path.isfile(candidate):
            candidates.append(candidate)
    for candidate in _GIT_BASH:
        if os.path.isfile(candidate):
            candidates.append(candidate)
    for candidate in candidates:
        if not _is_wsl_shim(candidate):
            return candidate
    return shutil.which("bash") or "bash"


BASH = _find_bash() if WINDOWS else "bash"
PYTHON = sys.executable


def _tool_binary(tool: str):
    if tool == "bash" and WINDOWS and os.path.isfile(BASH):
        return BASH
    return shutil.which(tool)


def _is_msys(tool: str) -> bool:
    found = _tool_binary(tool)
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
