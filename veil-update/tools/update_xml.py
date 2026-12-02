#!/usr/bin/env python3
"""Write the update.xml Mozilla's updater reads, from a verified release manifest.

The browser's updater (kept from Tor Browser) asks the channel's update URL
for an update.xml and then downloads the MAR it names. This tool is the only
way VEIL makes that file, and it refuses unless every release rule holds:

  * the manifest's signature is valid for its own channel's key,
  * every artifact on disk matches the manifest's size and SHA-256,
  * the channel's rollout hold has passed since the manifest was published,
    so independent builders had time to compare hashes,
  * the MAR is served from https:// (or http:// on a .onion address),
    never from a placeholder ``.invalid`` host,
  * the complete MAR is signed by the channel's MAR certificate (``mar_cert``
    in channels.json), for the channel's MAR id (``veil-infinitum-<channel>``)
    and the manifest's version, so VEIL never serves an update the browser's
    updater would refuse or one signed with another channel's key.

The updater checks the MAR signature again before installing; the SHA-512
written here is its download integrity check.

    update_xml.py build MANIFEST.json --channels CHANNELS.json --artifacts DIR \\
        --published-at 2026-12-01T09:00:00Z --mar-base-url https://HOST/PATH \\
        --platform-version 153.6.0 --build-id 20261201090000 [--installed V] -o update.xml

With ``--installed`` at or above the manifest's version the output is an
empty ``<updates/>``: "no update", never a downgrade.
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import sys
from pathlib import Path
from urllib.parse import quote, urlsplit
from xml.sax.saxutils import quoteattr

import mar as marlib
import release_manifest as rm

BUILD_ID_RE = re.compile(r"^\d{14}$")
PLATFORM_RE = re.compile(r"^\d+\.\d+(?:\.\d+)?$")


class UpdateXmlError(Exception):
    pass


def parse_utc(text: str) -> dt.datetime:
    """ISO 8601 with an explicit UTC offset; a naive time is refused."""
    try:
        t = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise UpdateXmlError(f"bad time '{text}' (want ISO 8601, e.g. 2026-12-01T09:00:00Z)")
    if t.tzinfo is None:
        raise UpdateXmlError(f"time '{text}' has no UTC offset")
    return t.astimezone(dt.timezone.utc)


def hold_hours(channels_path: Path, channel: str) -> float:
    cfg = json.loads(channels_path.read_text(encoding="utf-8"))
    try:
        hours = cfg["channels"][channel]["rollout_hold_hours"]
    except KeyError:
        raise UpdateXmlError(f"channel '{channel}' has no rollout_hold_hours in {channels_path.name}")
    if not isinstance(hours, (int, float)) or isinstance(hours, bool) or hours < 0:
        raise UpdateXmlError(f"rollout_hold_hours for '{channel}' must be a number >= 0")
    return float(hours)


MAR_ID_PREFIX = "veil-infinitum"  # veil-build/patches/pending/0001 (mar_id_prefix)


def mar_cert(channels_path: Path, channel: str) -> bytes:
    cfg = json.loads(channels_path.read_text(encoding="utf-8"))
    rel = cfg.get("channels", {}).get(channel, {}).get("mar_cert")
    if not rel:
        raise UpdateXmlError(f"channel '{channel}' has no mar_cert in {channels_path.name}")
    path = channels_path.parent / rel
    if not path.is_file():
        raise UpdateXmlError(f"{channel} MAR certificate {rel} is missing; it comes from VEIL's key ceremony")
    return path.read_bytes()


def check_mar_signature(path: Path, cert: bytes, channel: str, version: str) -> None:
    try:
        marlib.verify(path.read_bytes(), cert, channel=f"{MAR_ID_PREFIX}-{channel}", version=version)
    except marlib.MarError as exc:
        raise UpdateXmlError(f"{path.name}: {exc}")


def check_hold(published_at: dt.datetime, now: dt.datetime, hours: float) -> None:
    if published_at > now:
        raise UpdateXmlError("published-at is in the future")
    ready = published_at + dt.timedelta(hours=hours)
    if now < ready:
        raise UpdateXmlError(
            f"rollout hold not over: {hours:g} h from {published_at:%Y-%m-%dT%H:%M:%SZ} "
            f"ends {ready:%Y-%m-%dT%H:%M:%SZ}")


def check_base_url(url: str) -> str:
    parts = urlsplit(url)
    host = (parts.hostname or "").lower()
    if not host:
        raise UpdateXmlError(f"mar base URL '{url}' has no host")
    if host.endswith(".invalid") or host == "invalid":
        raise UpdateXmlError(f"mar base URL host '{host}' is a placeholder")
    if parts.username or parts.password:
        raise UpdateXmlError("mar base URL must not carry credentials")
    if parts.query or parts.fragment:
        raise UpdateXmlError("mar base URL must not have a query or fragment")
    if parts.scheme == "https":
        pass
    elif parts.scheme == "http" and host.endswith(".onion"):
        pass  # onion services authenticate the host themselves
    else:
        raise UpdateXmlError("mar base URL must be https:// (or http:// on a .onion host)")
    return url.rstrip("/") + "/"


def complete_mar(manifest: dict) -> dict:
    mars = [a for a in manifest.get("artifacts", []) if a["name"].endswith(".mar")]
    # tor-browser-build names incremental updates *.incremental.mar; Mozilla says "partial".
    complete = [a for a in mars
                if not a["name"].endswith(".incremental.mar") and "partial" not in a["name"].rsplit("/", 1)[-1]]
    if len(complete) != 1:
        raise UpdateXmlError(f"want exactly one complete .mar in the manifest, found {len(complete)}")
    return complete[0]


def sha512_file(path: Path) -> str:
    h = hashlib.sha512()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def no_update() -> str:
    return '<?xml version="1.0" encoding="UTF-8"?>\n<updates></updates>\n'


def build(manifest: dict, channels_path: Path, artifacts: Path, *, published_at: str,
          mar_base_url: str, platform_version: str, build_id: str,
          now: dt.datetime | None = None, installed: str | None = None,
          details_url: str | None = None, pin: Path | None = None) -> str:
    # Signature, channel key and every artifact hash first: nothing below
    # runs on a manifest that is not exactly what the channel key signed.
    rm.verify(manifest, channels_path, artifacts, pin=pin)
    channel, version = manifest["channel"], manifest["version"]

    if installed is not None and rm.parse_version(version) <= rm.parse_version(installed):
        return no_update()

    if not BUILD_ID_RE.match(build_id or ""):
        raise UpdateXmlError(f"bad build id '{build_id}' (want 14 digits, YYYYMMDDHHMMSS)")
    if not PLATFORM_RE.match(platform_version or ""):
        raise UpdateXmlError(f"bad platform version '{platform_version}'")
    base = check_base_url(mar_base_url)
    if details_url is not None:
        check_base_url(details_url)

    check_hold(parse_utc(published_at), now or dt.datetime.now(dt.timezone.utc),
               hold_hours(channels_path, channel))

    mar = complete_mar(manifest)
    check_mar_signature(artifacts / mar["name"], mar_cert(channels_path, channel), channel, version)
    attrs = [
        ("type", "minor"),
        ("displayVersion", version),
        ("appVersion", version),
        ("platformVersion", platform_version),
        ("buildID", build_id),
    ]
    if details_url:
        attrs.append(("detailsURL", details_url))
    update_attrs = " ".join(f"{k}={quoteattr(v)}" for k, v in attrs)
    patch_attrs = " ".join(f"{k}={quoteattr(v)}" for k, v in (
        ("type", "complete"),
        ("URL", base + quote(mar["name"])),
        ("size", str(mar["size"])),
        ("hashFunction", "SHA512"),
        ("hashValue", sha512_file(artifacts / mar["name"])),
    ))
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<updates>\n'
            f"  <update {update_attrs}>\n"
            f"    <patch {patch_attrs}/>\n"
            "  </update>\n</updates>\n")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="VEIL update.xml from a signed release manifest")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("build")
    p.add_argument("manifest", type=Path)
    p.add_argument("--channels", type=Path, required=True)
    p.add_argument("--artifacts", type=Path, required=True)
    p.add_argument("--published-at", required=True,
                   help="when the signed manifest was published (ISO 8601 UTC)")
    p.add_argument("--mar-base-url", required=True)
    p.add_argument("--platform-version", required=True, help="Firefox ESR version, e.g. 153.6.0")
    p.add_argument("--build-id", required=True)
    p.add_argument("--details-url")
    p.add_argument("--installed")
    p.add_argument("--pin", type=Path, help="pin.lock the build must match (from bootstrap.sh)")
    p.add_argument("--now", help=argparse.SUPPRESS)
    p.add_argument("-o", "--out", type=Path, required=True)
    args = ap.parse_args(argv)

    try:
        manifest = json.loads(args.manifest.read_text(encoding="utf-8"))
        xml = build(manifest, args.channels, args.artifacts,
                    published_at=args.published_at, mar_base_url=args.mar_base_url,
                    platform_version=args.platform_version, build_id=args.build_id,
                    now=parse_utc(args.now) if args.now else None,
                    installed=args.installed, details_url=args.details_url, pin=args.pin)
        args.out.write_text(xml, encoding="utf-8", newline="\n")
        print(f"wrote {args.out}")
        return 0
    except (UpdateXmlError, rm.ManifestError, OSError, json.JSONDecodeError, ValueError) as exc:
        print(f"update_xml: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
