import shutil
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]

# On Windows a bare "bash" in subprocess resolves through System32 first, which
# is WSL's bash and cannot open C:\ paths. Use the bash found on PATH instead.
BASH = shutil.which("bash") or "bash"

for tool_dir in ("veil-build/scripts", "veil-browser/tools", "veil-chrome/tools", "veil-update/tools"):
    sys.path.insert(0, str(ROOT / tool_dir))


@pytest.fixture
def root() -> Path:
    return ROOT
