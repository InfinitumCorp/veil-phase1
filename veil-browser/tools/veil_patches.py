#!/usr/bin/env python3
"""Manage the VEIL patch series on top of tor-browser.

    veil_patches.py lint  PATCH_DIR
    veil_patches.py apply PATCH_DIR TOR_BROWSER_CHECKOUT
    veil_patches.py new   PATCH_DIR --tag TAG --subject "..."

The series file lists patches in apply order. Each patch is git
format-patch output whose commit message carries VEIL trailers (see README).
"""
from __future__ import annotations

import argparse
import email.utils
import os
import re
import subprocess
import sys
import tempfile
from dataclasses import dataclass, field
from email import message_from_string, policy
from pathlib import Path

TAGS = {"branding", "chrome", "workspace", "update", "network", "fingerprint", "content"}
# Tags whose changes a website or the Tor network could observe, or that
# guard workspace isolation, need two independent reviewers.
TWO_REVIEWER_TAGS = {"network", "fingerprint", "content", "workspace"}

PATCH_PREFIX_RE = re.compile(r"^\[PATCH[^\]]*\]\s*")
TRAILER_RE = re.compile(r"^(VEIL-Tag|VEIL-Reason|Reviewed-by):[ \t]*(.*)$", re.M)
EMAIL_RE = re.compile(r"<([^<>@\s]+@[^<>\s]+)>")


@dataclass
class PatchInfo:
    path: Path
    subject: str = ""
    tag: str | None = None
    reason: str | None = None
    reviewers: list[str] = field(default_factory=list)
    errors: list[str] = field(default_factory=list)


def read_series(patch_dir: Path) -> list[Path]:
    series = patch_dir / "series"
    if not series.is_file():
        raise FileNotFoundError(f"{series} not found")
    entries = []
    for raw in series.read_text(encoding="utf-8").splitlines():
        line = raw.split("#", 1)[0].strip()
        if line:
            entries.append(patch_dir / line)
    return entries


def parse_patch(path: Path, pending: bool = False) -> PatchInfo:
    info = PatchInfo(path)
    text = path.read_text(errors="replace", encoding="utf-8")
    header = text.split("\n---\n", 1)[0]  # commit message part only

    info.subject = _header_subject(text)
    if not info.subject:
        info.errors.append("missing Subject")

    tags, reasons = [], []
    for key, value in TRAILER_RE.findall(header):
        value = value.strip()
        if key == "VEIL-Tag":
            tags.append(value)
        elif key == "VEIL-Reason":
            reasons.append(value)
        else:
            info.reviewers.append(value)

    if len(tags) != 1:
        info.errors.append(f"needs exactly one VEIL-Tag trailer (found {len(tags)})")
    else:
        info.tag = tags[0]
        if info.tag not in TAGS:
            info.errors.append(f"unknown VEIL-Tag '{info.tag}' (allowed: {', '.join(sorted(TAGS))})")

    if len(reasons) != 1 or not reasons[0]:
        info.errors.append("needs exactly one non-empty VEIL-Reason trailer")
    else:
        info.reason = reasons[0]

    emails = []
    for r in info.reviewers:
        em = EMAIL_RE.search(r)
        if not em:
            info.errors.append(f"Reviewed-by without an email: '{r}'")
        else:
            emails.append(em.group(1).lower())
    distinct = set(emails)
    if len(distinct) != len(emails):
        info.errors.append("the same reviewer is listed more than once")
    if not pending:
        # `new` writes placeholder trailers (first@example.invalid, "REPLACE ...").
        # Left in, they would pass as a review that never happened.
        placeholders = sorted(e for e in distinct if _reserved_domain(e))
        if placeholders:
            info.errors.append(f"placeholder reviewer(s), not a review: {', '.join(placeholders)}")
            distinct -= set(placeholders)
        if (info.reason or "").upper().startswith("REPLACE"):
            info.errors.append("VEIL-Reason is still the template's placeholder")
    needed = 2 if info.tag in TWO_REVIEWER_TAGS else 1
    # Pending patches are awaiting review: everything else is enforced.
    if len(distinct) < needed and not pending:
        info.errors.append(f"tag '{info.tag}' needs {needed} distinct reviewer(s), found {len(distinct)}")

    if "\ndiff --git " not in text:
        info.errors.append("contains no diff")
    return info


# RFC 2606 / RFC 6761 names that never belong to a real mailbox.
_RESERVED_DOMAINS = ("example.com", "example.net", "example.org")
_RESERVED_TLDS = (".invalid", ".test", ".example", ".localhost")


def _reserved_domain(email: str) -> bool:
    domain = email.rsplit("@", 1)[-1].strip().rstrip(".").lower()
    return (domain in _RESERVED_DOMAINS or any(domain.endswith("." + d) for d in _RESERVED_DOMAINS)
            or any(domain.endswith(t) or domain == t[1:] for t in _RESERVED_TLDS))


def lint(patch_dir: Path, pending: bool = False) -> int:
    try:
        series = read_series(patch_dir)
    except FileNotFoundError as exc:
        print(f"lint: {exc}", file=sys.stderr)
        return 2

    failures = 0
    listed = set()
    for path in series:
        if path.name in listed:
            print(f"FAIL {path.name}: listed twice in series")
            failures += 1
            continue
        listed.add(path.name)
        if not path.is_file():
            print(f"FAIL {path.name}: listed in series but missing")
            failures += 1
            continue
        info = parse_patch(path, pending)
        if info.errors:
            failures += 1
            for err in info.errors:
                print(f"FAIL {path.name}: {err}")
        else:
            needed = 2 if info.tag in TWO_REVIEWER_TAGS else 1
            waiting = f" (awaiting {needed - len(set(info.reviewers))} review(s))" if pending and len(set(info.reviewers)) < needed else ""
            print(f"ok   {path.name} [{info.tag}] {info.subject}{waiting}")

    for stray in sorted(p.name for p in patch_dir.glob("*.patch")):
        if stray not in listed:
            print(f"FAIL {stray}: patch file not listed in series")
            failures += 1

    print(f"{len(series)} patch(es), {failures} failure(s)")
    return 1 if failures else 0


def _lf(source: Path, into: Path) -> Path:
    """Copy a patch with LF endings. `git am --keep-cr` hands CRLF to the binary-patch
    reader, which counts raw bytes, so any GIT binary patch block fails to parse on a
    CRLF checkout."""
    target = into / source.name
    target.write_bytes(source.read_bytes().replace(b"\r\n", b"\n"))
    return target


def apply(patch_dir: Path, checkout: Path, pending: bool = False) -> int:
    if lint(patch_dir, pending) != 0:
        print("apply: refusing to apply a series that fails lint", file=sys.stderr)
        return 1
    # Each patch is applied to the working tree (git apply never rewrites content, so
    # binary and whitespace-exact hunks survive), then committed on its own with its
    # subject. Author, author date and committer date come from the patch itself, so
    # every builder gets the same commit ids (they are recorded in pin.lock and
    # compared by compare_builds.py).
    start = subprocess.run([*_git(checkout), "rev-parse", "HEAD"],
                           capture_output=True, text=True).stdout.strip()
    with tempfile.TemporaryDirectory(prefix="veil-patches-") as tmp:
        for path in read_series(patch_dir):
            print(f"==> git apply {path.name}")
            attempt = _lf(path, Path(tmp))
            # --3way merges against the patch's blobs when the context has drifted. A hunk
            # anchored at line 1 carries no leading context and --3way cannot place it, so a
            # "…:1: patch does not apply" falls back to plain --unidiff-zero. A shallow clone
            # also lacks the patch's blobs, which is the same fallback.
            result = subprocess.run([*_git(checkout), "apply", "--unidiff-zero", "--3way", str(attempt)],
                                    capture_output=True, text=True, encoding="utf-8", errors="replace")
            if result.returncode != 0:
                # Hunk headers with a drifted line number: merge by content instead.
                stale = re.search(r"failed: (\S+):(\d+): patch does not apply", result.stderr)
                if stale:
                    target, wanted = stale.group(1), int(stale.group(2))
                    actual = _matching_line(Path(checkout) / target, _hunk_head(attempt, target))
                    if actual is not None:
                        fixed = _renumber(attempt, target, wanted - actual)
                        result = subprocess.run([*_git(checkout), "apply", "--unidiff-zero", "--3way", str(fixed)],
                                                capture_output=True, text=True, encoding="utf-8", errors="replace")
            if result.returncode != 0:
                print(f"apply: {path.name} did not apply; rebase it onto the new upstream", file=sys.stderr)
                sys.stderr.write(result.stderr)
                # Leave the checkout as it was before the series, not half-applied.
                subprocess.run([*_git(checkout), "reset", "-q", "--hard", start or "HEAD"])
                return 1
            subprocess.run([*_git(checkout), "add", "-A"], check=True)
            subprocess.run([*_git(checkout), "-c", "commit.gpgSign=false", "commit", "-q", "--no-verify",
                            "--allow-empty", "-m", _subject(path)], check=True, env=_commit_env(path))
    return 0


def _git(checkout) -> list[str]:
    """git in `checkout`, with the settings that change what gets committed pinned:
    a builder with core.autocrlf=true (the Git for Windows default) or
    apply.whitespace=fix would otherwise commit other bytes, and other commit ids,
    than everyone else."""
    return ["git", "-C", str(checkout), "-c", "core.autocrlf=false", "-c", "core.safecrlf=false",
            "-c", "apply.whitespace=nowarn"]


def _headers(text: str):
    """The patch's mail headers, unfolded and RFC 2047-decoded (git format-patch folds a
    header over 78 characters onto continuation lines and encodes one that isn't ASCII)."""
    text = text.replace("\r\n", "\n")
    return message_from_string(text.split("\n\n", 1)[0] + "\n\n", policy=policy.default)


def _header_subject(text: str) -> str:
    """The commit subject from the Subject: header, without the [PATCH n/m] prefix."""
    try:
        subject = str(_headers(text).get("Subject", "") or "")
    except (TypeError, ValueError):  # a malformed header: no usable subject
        subject = ""
    return PATCH_PREFIX_RE.sub("", " ".join(subject.split()))


def _commit_env(path: Path) -> dict[str, str]:
    """Environment for committing `path`: its From:/Date: as author, and the same date as
    committer date, so the commit id depends only on the tree, the parent and the patch."""
    msg = _headers(path.read_text(encoding="utf-8", errors="replace"))
    name, addr = email.utils.parseaddr(str(msg.get("From", "")))
    env = dict(os.environ)
    env["GIT_AUTHOR_NAME"] = name or "VEIL"
    env["GIT_AUTHOR_EMAIL"] = addr or "veil@veil.invalid"
    env.setdefault("GIT_COMMITTER_NAME", "VEIL bootstrap")
    env.setdefault("GIT_COMMITTER_EMAIL", "bootstrap@veil.invalid")
    date = str(msg.get("Date", "")).strip()
    try:
        stamp = email.utils.parsedate_to_datetime(date)
    except (TypeError, ValueError):
        stamp = None
    # A patch without a usable date gets a fixed one: still the same on every builder.
    when = f"{int(stamp.timestamp())} {stamp.strftime('%z')}" if stamp and stamp.tzinfo else "946684800 +0000"
    env["GIT_AUTHOR_DATE"] = env["GIT_COMMITTER_DATE"] = when
    return env


def _hunk_head(patch: Path, target: str) -> str:
    """First context (or removed) line of the first hunk that touches `target`.

    Only that hunk is read: a hunk with no such line (a pure addition, which
    --unidiff-zero patches have) gives "", never a line from the next hunk or
    the next file's "--- a/..." header."""
    in_file = started = False
    for line in patch.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("diff --git "):
            if started:
                break
            in_file = False
        elif line.startswith("+++ b/") and not started:
            in_file = line[6:] == target
        elif in_file and line.startswith("@@"):
            if started:
                break
            started = True
        elif started and line[:1] in (" ", "-"):
            return line[1:]
    return ""


def _matching_line(path: Path, needle: str) -> int | None:
    """1-based line in `path` equal to `needle`, or None."""
    if not needle or not path.exists():
        return None
    for number, line in enumerate(path.read_text(encoding="utf-8", errors="replace").splitlines(), 1):
        if line == needle:
            return number
    return None


def _renumber(patch: Path, target: str, delta: int) -> Path:
    """Copy of `patch` with every hunk offset for `target` shifted by `delta`."""
    out, in_file = [], False
    for line in patch.read_text(encoding="utf-8", errors="replace").splitlines():
        if line.startswith("diff --git "):
            in_file = False
        elif line.startswith("+++ b/"):
            in_file = line[6:] == target
        elif in_file and line.startswith("@@"):
            line = re.sub(r"^@@ -(\d+)", lambda m: f"@@ -{max(1, int(m.group(1)) + delta)}", line)
            line = re.sub(r" \+(\d+)", lambda m: f" +{max(1, int(m.group(1)) + delta)}", line, count=1)
        out.append(line)
    fixed = patch.with_name(patch.stem + f".{delta:+d}" + patch.suffix)
    fixed.write_text("\n".join(out) + "\n", encoding="utf-8")
    return fixed


def _subject(path: Path) -> str:
    """The patch's commit subject line, without the [PATCH n/m] prefix."""
    return _header_subject(path.read_text(encoding="utf-8", errors="replace")) or path.stem


def new(patch_dir: Path, tag: str, subject: str) -> int:
    if tag not in TAGS:
        print(f"new: unknown tag '{tag}'", file=sys.stderr)
        return 2
    subject = subject.strip()
    # The subject becomes a mail header line: a line break in it would start a
    # header or trailer of its own (a second VEIL-Tag, say).
    if not subject or any(ord(c) < 0x20 or ord(c) == 0x7f for c in subject):
        print("new: the subject must be one non-empty line", file=sys.stderr)
        return 2
    if not patch_dir.is_dir():
        print(f"new: {patch_dir} is not a directory", file=sys.stderr)
        return 2
    series = read_series(patch_dir) if (patch_dir / "series").exists() else []
    # After the highest number in use, not the count: a series may skip one (0005).
    # Patch files not (yet) in the series count too, so none is overwritten.
    names = [p.name for p in series] + [p.name for p in patch_dir.glob("*.patch")]
    numbers = [int(m.group(1)) for m in (re.match(r"(\d+)-", n) for n in names) if m]
    number = max(numbers, default=0) + 1
    # A subject with no ASCII letters or digits (Russian, say) still names the file.
    slug = re.sub(r"[^a-z0-9]+", "-", subject.lower()).strip("-")[:48].strip("-") or "patch"
    path = patch_dir / f"{number:04d}-{slug}.patch"
    reviewers = "Reviewed-by: FIRST REVIEWER <first@example.invalid>\n"
    if tag in TWO_REVIEWER_TAGS:
        reviewers += "Reviewed-by: SECOND REVIEWER <second@example.invalid>\n"
    path.write_text(
        "From 0000000000000000000000000000000000000000 Mon Sep 17 00:00:00 2001\n"
        "From: AUTHOR <author@example.invalid>\n"
        f"Subject: [PATCH] {subject}\n\n"
        "Describe the change.\n\n"
        f"VEIL-Tag: {tag}\n"
        "VEIL-Reason: REPLACE with one line on why this is needed\n"
        f"{reviewers}"
        "---\n"
        "Replace this template with `git format-patch` output for the commit.\n", encoding="utf-8", newline="\n")
    listing = patch_dir / "series"
    # A series whose last line has no newline would run into the new entry.
    lead = "\n" if listing.exists() and listing.read_bytes()[-1:] not in (b"", b"\n") else ""
    with listing.open("a", encoding="utf-8", newline="\n") as fh:
        fh.write(lead + path.name + "\n")
    print(f"created {path} (template: replace with real format-patch output)")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Manage the VEIL patch series")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("lint"); p.add_argument("patch_dir", type=Path)
    p.add_argument("--pending", action="store_true", help="series awaiting review: don't require Reviewed-by")
    p = sub.add_parser("apply"); p.add_argument("patch_dir", type=Path); p.add_argument("checkout", type=Path)
    p.add_argument("--pending", action="store_true", help="apply a series awaiting review (development only)")
    p = sub.add_parser("new"); p.add_argument("patch_dir", type=Path)
    p.add_argument("--tag", required=True); p.add_argument("--subject", required=True)
    args = ap.parse_args(argv)
    if args.cmd == "lint":
        return lint(args.patch_dir, args.pending)
    if args.cmd == "apply":
        return apply(args.patch_dir, args.checkout, args.pending)
    return new(args.patch_dir, args.tag, args.subject)


if __name__ == "__main__":
    sys.exit(main())
