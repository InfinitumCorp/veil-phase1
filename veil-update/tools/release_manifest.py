#!/usr/bin/env python3
"""Create, sign and verify VEIL release manifests.

A release manifest is published (and independently checked) before an
update is served. It lists every artifact's hash and size, the upstream pin
the build came from, and is signed with the channel's Ed25519 manifest key.
Separate keys per channel mean an alpha key can never sign a release.

    release_manifest.py create  --channel C --version V --target T --artifacts DIR --pin PIN.LOCK -o OUT.json
    release_manifest.py sign    MANIFEST.json PRIVKEY
    release_manifest.py verify  MANIFEST.json --channels CHANNELS.json [--channel C] [--target T]
                                [--artifacts DIR] [--installed VERSION]

verify fails on: bad signature, a key from another channel, an artifact whose
hash or size differs, a missing artifact, a key named twice in the
manifest, or a version not newer than the installed one (downgrade or replay). The manifest names its own channel, and
its signature is checked with that channel's key, so a client must also say
which channel it follows (--channel): otherwise a manifest signed with the
alpha key, saying "alpha", would be accepted by a release client. --target
likewise refuses a valid manifest built for another platform.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sys
from pathlib import Path

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey, Ed25519PublicKey)

CHANNELS = ("release", "alpha", "nightly")
# re.ASCII: \d must not accept other scripts' digits ("١.٢.٠" is not 1.2.0).
VERSION_RE = re.compile(r"^(\d+)\.(\d+)\.(\d+)(?:-(alpha|nightly)\.(\d+))?$", re.ASCII)
PIN_KEYS = ("tor_browser_version", "tor_browser_build_tag", "tor_browser_build_commit",
            "tor_browser_tag", "tor_browser_commit", "veil_browser_head")


class ManifestError(Exception):
    pass


def parse_version(v: str) -> tuple:
    """MAJOR.MINOR.PATCH with optional -alpha.N / -nightly.N pre-release.

    A pre-release sorts before the plain version it leads to:
    1.2.0-alpha.3 < 1.2.0-nightly.1 < 1.2.0
    """
    m = VERSION_RE.fullmatch(v) if isinstance(v, str) else None
    if not m:
        raise ManifestError(f"bad version '{v}' (want MAJOR.MINOR.PATCH[-alpha.N|-nightly.N])")
    major, minor, patch, pre, num = m.groups()
    pre_rank = {"alpha": 0, "nightly": 1, None: 2}[pre]
    return int(major), int(minor), int(patch), pre_rank, int(num or 0)


def check_channel_version(channel: str, parsed: tuple) -> None:
    """release versions are plain; alpha/nightly versions carry their own
    channel's suffix (an alpha manifest can't claim a release or nightly version)."""
    pre = {0: "alpha", 1: "nightly", 2: None}[parsed[3]]
    if channel == "release":
        if pre is not None:
            raise ManifestError("release channel versions cannot carry a pre-release suffix")
    elif pre != channel:
        raise ManifestError(f"{channel} versions need a -{channel}.N suffix")


def check_target(target) -> None:
    """A platform name such as linux-x86_64: a client compares it with its own,
    so an empty or non-string target could never be matched (or printed)."""
    if not isinstance(target, str) or not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._-]*", target, re.ASCII):
        raise ManifestError(f"bad target {target!r} (want a platform name such as linux-x86_64)")


def _unique_keys(pairs: list) -> dict:
    keys = [k for k, _ in pairs]
    dupes = sorted({k for k in keys if keys.count(k) > 1})
    if dupes:
        raise ManifestError(f"manifest names {', '.join(dupes)} more than once")
    return dict(pairs)


def _no_constant(name: str):
    raise ManifestError(f"manifest holds {name}, which is not JSON")


def load_manifest(text: str):
    """Parse a manifest. The signature covers the canonical form of what
    json.loads keeps, and json.loads keeps the last of two equal keys: a
    signed manifest with an extra "version" placed before the signed one
    would still verify here, while a client that keeps the first would read
    the extra one. Repeated keys (and NaN/Infinity) are refused instead."""
    return json.loads(text, object_pairs_hook=_unique_keys, parse_constant=_no_constant)


def canonical(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def read_pin(path: Path) -> dict:
    pin = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        if "=" in line:
            k, v = line.split("=", 1)
            k = k.strip()
            # "upstream_verified=no" then "=yes" must not pass the provenance
            # check: a pin that says two things is refused, not read last-wins.
            if k in pin:
                raise ManifestError(f"pin.lock names {k} twice")
            pin[k] = v.strip()
    missing = [k for k in PIN_KEYS if not pin.get(k)]
    if missing:
        raise ManifestError(f"pin.lock missing {missing}")
    return pin


def check_provenance(channel: str, pin: dict) -> None:
    """Only builds from signature-checked upstream sources are served on any
    channel, and the release channel only serves reviewed VEIL patches
    (bootstrap.sh records both in pin.lock)."""
    if pin.get("upstream_verified") != "yes":
        raise ManifestError("pin.lock: upstream tags were not signature-checked "
                            "(bootstrap.sh --skip-verify, or an old pin.lock); re-run bootstrap.sh")
    if channel == "release" and pin.get("veil_patches") != "reviewed":
        raise ManifestError("pin.lock: the release channel needs the reviewed VEIL patch series, "
                            f"not '{pin.get('veil_patches', 'unknown')}'")


def check_against_sums(hashes: dict, sums: Path) -> None:
    listed = {}
    for line in sums.read_text(encoding="utf-8").splitlines():
        if not line.strip():
            continue
        parts = line.strip().split(maxsplit=1)
        if len(parts) != 2 or not re.fullmatch(r"[0-9a-fA-F]{64}", parts[0]):
            raise ManifestError(f"{sums.name}: not a sha256sum line: {line!r}")
        name = parts[1].lstrip("*")
        # Read as compare_builds.py reads it (Gate 1): a name listed twice
        # says two things, and last-wins would sign whichever came second.
        if name in listed:
            raise ManifestError(f"{sums.name} lists {name} more than once")
        listed[name] = parts[0].lower()
    wrong = sorted(n for n in set(hashes) | set(listed) if hashes.get(n) != listed.get(n))
    if wrong:
        raise ManifestError(f"artifacts do not match {sums.name}: {', '.join(wrong)}")


def create(channel: str, version: str, target: str, artifacts: Path, pin: Path) -> dict:
    if channel not in CHANNELS:
        raise ManifestError(f"unknown channel '{channel}'")
    check_channel_version(channel, parse_version(version))
    check_target(target)
    upstream = read_pin(pin)
    check_provenance(channel, upstream)
    # build.sh leaves its own copy of the pin beside what it built. --pin from
    # a later bootstrap would vouch for these files with another tree's record.
    beside = artifacts / "pin.lock"
    if not beside.is_file():
        raise ManifestError(f"no pin.lock in {artifacts}; use the directory build.sh wrote")
    built = read_pin(beside)
    # build.sh adds these two to its copy; work/pin.lock doesn't have them.
    own = ("channel", "target")
    if {k: v for k, v in built.items() if k not in own} != {k: v for k, v in upstream.items() if k not in own}:
        raise ManifestError(f"{pin} is not the pin these artifacts were built from ({beside} differs)")
    for key, wanted in (("channel", channel), ("target", target)):
        if built.get(key) != wanted:
            raise ManifestError(f"these artifacts were built for {key} '{built.get(key, 'unrecorded')}', "
                                f"not '{wanted}' ({beside}; re-run build.sh if it records none)")
    files = sorted(p for p in artifacts.iterdir()
                   if p.is_file() and p.name not in ("sha256sums.txt", "pin.lock"))
    if not files:
        raise ManifestError(f"no artifacts in {artifacts}")
    hashes = {p.name: sha256_file(p) for p in files}
    # build.sh's sums are what the two builders compared (Gate 1): sign those
    # files, not ones changed, added or lost since.
    sums = artifacts / "sha256sums.txt"
    if not sums.is_file():
        raise ManifestError(f"no sha256sums.txt in {artifacts}; use the directory build.sh wrote")
    check_against_sums(hashes, sums)
    return {
        "schema": 1,
        "channel": channel,
        "version": version,
        "target": target,
        "upstream": {k: upstream[k] for k in PIN_KEYS},
        "artifacts": [{"name": p.name, "sha256": hashes[p.name], "size": p.stat().st_size}
                      for p in files],
    }


def sign(manifest: dict, key: Ed25519PrivateKey) -> dict:
    if not isinstance(manifest, dict):
        raise ManifestError("manifest is not a JSON object")
    body = {k: v for k, v in manifest.items() if k != "signature"}
    sig = key.sign(canonical(body))
    return {**body, "signature": base64.b64encode(sig).decode()}


PASSPHRASE_ENV = "VEIL_SIGNING_KEY_PASSPHRASE"


def load_private_key(data: bytes) -> Ed25519PrivateKey:
    """An Ed25519 signing key in PEM. A key encrypted at rest is opened with
    the passphrase in $VEIL_SIGNING_KEY_PASSPHRASE (never on the command line,
    where other users could read it from the process list)."""
    pw = os.environ.get(PASSPHRASE_ENV)
    try:
        key = serialization.load_pem_private_key(data, password=pw.encode() if pw else None)
    except TypeError:
        # cryptography raises TypeError both for an encrypted key without a
        # passphrase and for a passphrase given with a plain key.
        raise ManifestError(f"the signing key is encrypted: set {PASSPHRASE_ENV}" if not pw
                            else f"the signing key is not encrypted: unset {PASSPHRASE_ENV}")
    except ValueError:
        raise ManifestError("could not read the signing key (wrong passphrase, or not a PEM private key)")
    if not isinstance(key, Ed25519PrivateKey):
        raise ManifestError("not an Ed25519 private key")
    return key


_DRIVE_RE = re.compile(r"^[A-Za-z]:")


def channel_file(channels_path: Path, channel: str, field: str, rel) -> Path:
    """Resolve a file named in channels.json (manifest_key, mar_cert).

    It must be a plain relative path inside the channels.json directory:
    a key path that is absolute, climbs out with '..', or follows a symlink
    out of the directory would let whoever edits channels.json (or plants a
    link) swap in a public key that lives elsewhere on the builder or client.
    """
    if (not isinstance(rel, str) or not rel or "\0" in rel or "\\" in rel
            or rel.startswith("/") or _DRIVE_RE.match(rel)):
        raise ManifestError(f"channel '{channel}' {field} is not a relative file name")
    parts = rel.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ManifestError(f"channel '{channel}' {field} must not contain '.', '..' or empty segments")
    base = channels_path.parent.resolve()
    path = base.joinpath(*parts)
    try:
        path.resolve().relative_to(base)
    except ValueError:
        raise ManifestError(f"channel '{channel}' {field} points outside {base.name or base}")
    return path


def _read_public_key(path: Path, rel: str) -> Ed25519PublicKey:
    try:
        key = serialization.load_pem_public_key(path.read_bytes())
    except ValueError:
        raise ManifestError(f"{rel} is not a PEM public key")
    if not isinstance(key, Ed25519PublicKey):
        raise ManifestError(f"{rel} is not an Ed25519 key")
    return key


def _raw(key: Ed25519PublicKey) -> bytes:
    return key.public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)


def load_channel_key(channels_path: Path, channel: str) -> Ed25519PublicKey:
    # load_manifest refuses repeated JSON keys: with json.loads a second
    # "release" entry would silently win over the reviewed one.
    cfg = load_manifest(channels_path.read_text(encoding="utf-8"))
    try:
        channels = cfg["channels"]
        rel = channels[channel]["manifest_key"]
    except (KeyError, TypeError):                     # TypeError: wrong shape (a list, a string)
        raise ManifestError(f"channel '{channel}' not defined in {channels_path.name}")
    path = channel_file(channels_path, channel, "manifest_key", rel)
    if not path.is_file():
        # No channel key is committed until the HSM generates it (see README).
        raise ManifestError(f"channel '{channel}' has no manifest key yet: {rel} is missing")
    key = _read_public_key(path, rel)
    # Separate keys per channel are what stop an alpha key signing a release:
    # a channels.json naming one key (or one key file) twice undoes that.
    for other, spec in channels.items():
        if other == channel or not isinstance(spec, dict):
            continue
        orel = spec.get("manifest_key")
        if not isinstance(orel, str):
            continue
        opath = channel_file(channels_path, other, "manifest_key", orel)
        if not opath.is_file():
            continue
        if _raw(_read_public_key(opath, orel)) == _raw(key):
            raise ManifestError(f"channels '{channel}' and '{other}' share one manifest key; "
                                "each channel needs its own")
    return key


def verify(manifest: dict, channels_path: Path, artifacts: Path | None = None,
           installed: str | None = None, *, expected_channel: str | None = None,
           expected_target: str | None = None) -> None:
    if not isinstance(manifest, dict) or manifest.get("schema") != 1:
        raise ManifestError("unsupported manifest schema")
    channel = manifest.get("channel")
    if channel not in CHANNELS:
        raise ManifestError(f"unknown channel '{channel}'")
    if expected_channel is not None and channel != expected_channel:
        raise ManifestError(f"manifest is for the {channel} channel, not {expected_channel}")
    sig_b64 = manifest.get("signature")
    if not isinstance(sig_b64, str):
        raise ManifestError("manifest is not signed")
    try:
        sig = base64.b64decode(sig_b64, validate=True)
    except ValueError:
        raise ManifestError("signature is not valid base64")
    body = {k: v for k, v in manifest.items() if k != "signature"}
    try:
        load_channel_key(channels_path, channel).verify(sig, canonical(body))
    except InvalidSignature:
        raise ManifestError(f"signature invalid for the {channel} channel key")

    check_target(manifest.get("target"))
    if expected_target is not None and manifest.get("target") != expected_target:
        raise ManifestError(f"manifest is for {manifest.get('target')}, not {expected_target}")

    new_version = parse_version(manifest.get("version"))
    check_channel_version(channel, new_version)

    entries = manifest.get("artifacts")
    if not isinstance(entries, list) or not entries:
        raise ManifestError("manifest lists no artifacts")
    seen = set()
    for art in entries:
        name = art.get("name") if isinstance(art, dict) else None
        # ':' would name a drive ("C:x") or an NTFS stream ("x:y") on Windows
        if (not isinstance(name, str) or not name or name in (".", "..")
                or any(c in name for c in "/\\:\0")):
            raise ManifestError(f"bad artifact name {name!r}")
        if name in seen:
            raise ManifestError(f"artifact {name} listed twice")
        seen.add(name)
        size, digest = art.get("size"), art.get("sha256")
        if (type(size) is not int or size < 0
                or not isinstance(digest, str) or not re.fullmatch(r"[0-9a-f]{64}", digest)):
            raise ManifestError(f"bad size or hash for {name}")
    if installed is not None and new_version <= parse_version(installed):
        raise ManifestError(
            f"version {manifest['version']} is not newer than installed {installed} (downgrade or replay)")

    if artifacts is not None:
        for art in entries:
            path = artifacts / art["name"]
            if not path.is_file():
                raise ManifestError(f"artifact missing: {art['name']}")
            if path.stat().st_size != art["size"]:
                raise ManifestError(f"size mismatch: {art['name']}")
            if sha256_file(path) != art["sha256"]:
                raise ManifestError(f"hash mismatch: {art['name']}")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="VEIL release manifests")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("create")
    p.add_argument("--channel", required=True); p.add_argument("--version", required=True)
    p.add_argument("--target", required=True); p.add_argument("--artifacts", type=Path, required=True)
    p.add_argument("--pin", type=Path, required=True); p.add_argument("-o", "--out", type=Path, required=True)
    p = sub.add_parser("sign"); p.add_argument("manifest", type=Path); p.add_argument("key", type=Path)
    p = sub.add_parser("verify"); p.add_argument("manifest", type=Path)
    p.add_argument("--channels", type=Path, required=True)
    p.add_argument("--channel", choices=CHANNELS, help="the channel this client follows")
    p.add_argument("--target", help="the platform this client runs on")
    p.add_argument("--artifacts", type=Path); p.add_argument("--installed")
    args = ap.parse_args(argv)

    try:
        if args.cmd == "create":
            m = create(args.channel, args.version, args.target, args.artifacts, args.pin)
            args.out.write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(f"wrote {args.out} ({len(m['artifacts'])} artifacts, unsigned)")
        elif args.cmd == "sign":
            key = load_private_key(args.key.read_bytes())
            m = sign(load_manifest(args.manifest.read_text(encoding="utf-8")), key)
            args.manifest.write_text(json.dumps(m, indent=2) + "\n", encoding="utf-8", newline="\n")
            print(f"signed {args.manifest}")
        else:
            m = load_manifest(args.manifest.read_text(encoding="utf-8"))
            verify(m, args.channels, args.artifacts, args.installed,
                   expected_channel=args.channel, expected_target=args.target)
            print(f"ok: {m['channel']} {m['version']} for {m['target']}, signature valid")
        return 0
    except (ManifestError, OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"release_manifest: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
