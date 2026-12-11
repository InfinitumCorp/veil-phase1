"""A failing subprocess call in a test must not print the environment.

pytest's default traceback ("auto") shows the last frame long, with its
arguments; for a failed subprocess.run(..., env={**os.environ, ...}) that
frame's kwargs are every secret in the environment. conftest.py makes short
tracebacks the default; an explicit --tb is left alone."""
from types import SimpleNamespace

import conftest


def test_default_traceback_is_short():
    config = SimpleNamespace(option=SimpleNamespace(tbstyle="auto"))
    conftest.pytest_configure(config)
    assert config.option.tbstyle == "short"


def test_an_explicit_traceback_style_is_kept():
    for style in ("long", "line", "no", "native"):
        config = SimpleNamespace(option=SimpleNamespace(tbstyle=style))
        conftest.pytest_configure(config)
        assert config.option.tbstyle == style


def test_this_run_uses_short_tracebacks(pytestconfig):
    assert pytestconfig.option.tbstyle != "auto"
