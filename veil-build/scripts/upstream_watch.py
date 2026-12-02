#!/usr/bin/env python3
"""Watch for Tor Browser releases newer than VEIL's pin (the 72-hour rule).

An upstream security release must reach VEIL users within 72 hours of its
tag; missing that is a security incident (veil-update/README.md).

    python3 veil-build/scripts/upstream_watch.py [--conf veil.conf] [--hours 72]

Lists tor-browser-build's release tags (no alphas), keeps the ones newer than
TOR_BROWSER_VERSION in veil.conf, reads each tag's own date from the tag
object, and prints the VEIL deadline and the time left. Exit status: 0 when
VEIL is on the newest release, 1 when a newer release exists within its
deadline, 3 when a deadline has passed, 2 on a usage or network error.

It changes nothing. Moving the pin is resolve_upstream.py's job, in a
reviewed commit.
"""
from __future__ import annotations

import argparse
import datetime as dt
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass
from pathlib import Path

import resolve_upstream as ru

RELEASE_TAG = re.compile(r"^tbb-(\d+)\.(\d+)(?:\.(\d+))?-build(\d+)$")


@dataclass
class Release:
    tag: str
    version: tuple[int, int, int]
    tagged_at: dt.datetime | None = None

    @property
    def name(self) -> str:
        major, minor, patch = self.version
        return f"{major}.{minor}" + (f".{patch}" if patch else "")


def parse_version(text: str) -> tuple[int, int, int]:
    m = re.fullmatch(r"(\d+)\.(\d+)(?:\.(\d+))?", text.strip())
    if not m:
        raise ValueError(f"not a Tor Browser release version: {text!r}")
    return int(m.group(1)), int(m.group(2)), int(m.group(3) or 0)


def newer_releases(tags, pinned: str) -> list[Release]:
    """Release versions above `pinned`, newest first, each with its highest build tag."""
    base = parse_version(pinned)
    best: dict[tuple, tuple[int, str]] = {}
    for name in tags:
        m = RELEASE_TAG.match(name)
        if not m:
            continue
        version = (int(m.group(1)), int(m.group(2)), int(m.group(3) or 0))
        build = int(m.group(4))
        if version > base and build > best.get(version, (-1, ""))[0]:
            best[version] = (build, name)
    return [Release(tag, v) for v, (_, tag) in sorted(best.items(), reverse=True)]


def parse_tagger_date(tag_object: str) -> dt.datetime | None:
    """The date on the `tagger` line of a `git cat-file tag` body, in UTC."""
    m = re.search(r"^tagger .* (\d+) ([+-]\d{4})$", tag_object, re.M)
    if not m:
        return None
    return dt.datetime.fromtimestamp(int(m.group(1)), dt.timezone.utc)


def tag_date(url: str, tag: str) -> dt.datetime | None:
    """Fetch only the tag object and read when it was tagged."""
    with tempfile.TemporaryDirectory() as d:
        subprocess.run(["git", "init", "-q", d], check=True)
        r = subprocess.run(["git", "-C", d, "fetch", "-q", "--no-tags", "--depth=1", "--filter=tree:0", url,
                            f"refs/tags/{tag}:refs/tags/{tag}"], capture_output=True, text=True)
        if r.returncode != 0:
            raise RuntimeError(f"could not fetch {tag}: {r.stderr.strip()}")
        body = subprocess.run(["git", "-C", d, "cat-file", "tag", tag], capture_output=True, text=True).stdout
        return parse_tagger_date(body)


def report(releases: list[Release], now: dt.datetime, hours: float) -> tuple[int, list[str]]:
    """Exit status and lines to print for the releases newer than the pin."""
    if not releases:
        return 0, ["VEIL is on the newest Tor Browser release."]
    lines, status = [], 1
    for r in releases:
        if r.tagged_at is None:
            lines.append(f"Tor Browser {r.name} ({r.tag}): tag date unknown; treat as due now")
            status = 3
            continue
        due = r.tagged_at + dt.timedelta(hours=hours)
        left = due - now
        when = due.strftime("%Y-%m-%d %H:%M UTC")
        if left.total_seconds() <= 0:
            lines.append(f"Tor Browser {r.name} ({r.tag}): VEIL release was due {when}: OVERDUE by "
                         f"{_hours(-left)}; handle as a security incident")
            status = 3
        else:
            lines.append(f"Tor Browser {r.name} ({r.tag}): VEIL release due {when}, {_hours(left)} left")
    lines.append("Move the pin with resolve_upstream.py in a reviewed commit, then recut and rebuild.")
    return status, lines


def _hours(delta: dt.timedelta) -> str:
    return f"{delta.total_seconds() / 3600:.1f} h"


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--conf", type=Path, default=ru.CONF)
    p.add_argument("--hours", type=float, default=72.0, help="release target after an upstream tag")
    p.add_argument("--now", help=argparse.SUPPRESS)
    a = p.parse_args(argv)

    conf = ru.read_conf(a.conf)
    pinned, url = conf.get("TOR_BROWSER_VERSION"), conf.get("TOR_BROWSER_BUILD_URL")
    if not pinned or not url:
        print("veil.conf needs TOR_BROWSER_VERSION and TOR_BROWSER_BUILD_URL", file=sys.stderr)
        return 2
    now = dt.datetime.fromisoformat(a.now) if a.now else dt.datetime.now(dt.timezone.utc)
    try:
        releases = newer_releases(ru.ls_remote_tags(url), pinned)
        for r in releases:
            r.tagged_at = tag_date(url, r.tag)
    except (subprocess.CalledProcessError, RuntimeError, ValueError) as e:
        print(f"upstream_watch: {e}", file=sys.stderr)
        return 2
    status, lines = report(releases, now, a.hours)
    print(f"Pinned: Tor Browser {pinned}")
    for line in lines:
        print(line)
    return status


if __name__ == "__main__":
    sys.exit(main())
