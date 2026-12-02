"""upstream_watch.py finds Tor Browser releases newer than the pin and their 72-hour deadline."""
import datetime as dt
import os
import shutil
import subprocess

import pytest

import upstream_watch as uw

UTC = dt.timezone.utc
TAGS = ["tbb-16.0a14-build1", "tbb-16.0-build1", "tbb-16.0-build2", "tbb-16.0.1-build1",
        "tbb-16.0.1-build2", "tbb-16.0.2-build1", "tbb-15.0.26-build1", "tbb-16.5a1-build1",
        "tor-browser-153.6.0esr-16.0-1-build3"]


def test_only_newer_final_releases_with_their_highest_build():
    found = uw.newer_releases(TAGS, "16.0")
    assert [(r.name, r.tag) for r in found] == [("16.0.2", "tbb-16.0.2-build1"), ("16.0.1", "tbb-16.0.1-build2")]
    assert uw.newer_releases(TAGS, "16.0.2") == []
    assert [r.name for r in uw.newer_releases(TAGS + ["tbb-16.5-build1"], "16.0.2")] == ["16.5"]


def test_version_compare_is_numeric():
    assert [r.name for r in uw.newer_releases(["tbb-16.0.10-build1", "tbb-16.0.9-build1"], "16.0.9")] == ["16.0.10"]
    with pytest.raises(ValueError):
        uw.parse_version("16.0a1")


def test_tagger_date_is_read_in_utc():
    body = "object abc\ntype commit\ntag t\ntagger Up <up@example.test> 1800000000 +0300\n\nmsg\n"
    assert uw.parse_tagger_date(body) == dt.datetime(2027, 1, 15, 8, 0, tzinfo=UTC)
    assert uw.parse_tagger_date("object abc\n") is None


def test_report_status_and_deadline():
    tagged = dt.datetime(2026, 12, 1, 0, 0, tzinfo=UTC)
    r = uw.Release("tbb-16.0.1-build1", (16, 0, 1), tagged)
    status, lines = uw.report([r], tagged + dt.timedelta(hours=10), 72)
    assert status == 1 and "due 2026-12-04 00:00 UTC, 62.0 h left" in lines[0]
    status, lines = uw.report([r], tagged + dt.timedelta(hours=80), 72)
    assert status == 3 and "OVERDUE by 8.0 h" in lines[0]
    assert uw.report([], tagged, 72) == (0, ["VEIL is on the newest Tor Browser release."])
    status, lines = uw.report([uw.Release("tbb-16.0.1-build1", (16, 0, 1))], tagged, 72)
    assert status == 3 and "date unknown" in lines[0]


@pytest.mark.skipif(shutil.which("git") is None, reason="needs git")
def test_end_to_end_against_a_local_upstream(tmp_path, capsys):
    work, bare = tmp_path / "work", tmp_path / "up.git"
    env = {**os.environ, "GIT_COMMITTER_DATE": "2026-12-01T00:00:00Z", "GIT_AUTHOR_DATE": "2026-12-01T00:00:00Z"}
    g = ["git", "-C", str(work), "-c", "user.name=Up", "-c", "user.email=up@example.test",
         "-c", "tag.gpgSign=false", "-c", "commit.gpgSign=false"]
    subprocess.run(["git", "init", "-q", str(work)], check=True)
    subprocess.run(g + ["commit", "-q", "--allow-empty", "-m", "base"], check=True, env=env)
    for t in ("tbb-16.0-build1", "tbb-16.0.1-build1"):
        subprocess.run(g + ["tag", "-a", "-m", t, t], check=True, env=env)
    subprocess.run(["git", "clone", "-q", "--bare", str(work), str(bare)], check=True)
    conf = tmp_path / "veil.conf"
    conf.write_text(f"TOR_BROWSER_VERSION=16.0\nTOR_BROWSER_BUILD_URL=file://{bare.as_posix()}\n",
                    encoding="utf-8", newline="\n")

    assert uw.main(["--conf", str(conf), "--now", "2026-12-02T00:00:00+00:00"]) == 1
    out = capsys.readouterr().out
    assert "Tor Browser 16.0.1 (tbb-16.0.1-build1): VEIL release due 2026-12-04 00:00 UTC, 48.0 h left" in out
    assert uw.main(["--conf", str(conf), "--now", "2026-12-05T00:00:00+00:00"]) == 3

    conf.write_text(f"TOR_BROWSER_VERSION=16.0.1\nTOR_BROWSER_BUILD_URL=file://{bare.as_posix()}\n",
                    encoding="utf-8", newline="\n")
    assert uw.main(["--conf", str(conf)]) == 0
