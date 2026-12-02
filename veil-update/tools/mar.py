#!/usr/bin/env python3
"""Check a MAR update package's signature against a channel certificate.

    mar.py verify FILE.mar --cert certs/release-mar.der [--channel veil-infinitum-release] [--version 1.1.0]

Mozilla's updater (kept from Tor Browser) installs a MAR only if it is
signed by a certificate compiled into the browser. This tool runs the same
check before a MAR is published, so VEIL never serves an update that every
browser would refuse, or one signed by the wrong channel's key.

MAR layout (modules/libmar): "MAR1", offset to index (u32), total file size
(u64), signature count (u32), then per signature algorithm id (u32), length
(u32) and the signature bytes; then the additional blocks (count u32; each
size u32 including its 8-byte header, id u32, data) with the product info
block (id 1: channel NUL version NUL); then file data and the index.

The signed data is the whole file with only the signature bytes left out
(their algorithm id and length are signed). VEIL MARs carry exactly one
signature, algorithm 2 (RSA PKCS#1 v1.5 with SHA-384), the only one the
updater accepts. All integers are big-endian.
"""
from __future__ import annotations

import argparse
import struct
import sys
from dataclasses import dataclass, field
from pathlib import Path

MAR_ID = b"MAR1"
SIG_RSA_PKCS1_SHA384 = 2
MAX_SIGNATURES = 8
MAX_SIGNATURE_LENGTH = 2048
PRODUCT_INFO_BLOCK_ID = 1
MAX_ADDITIONAL_BLOCKS = 16


class MarError(Exception):
    pass


@dataclass
class Signature:
    algorithm: int
    data: bytes
    offset: int  # where the signature bytes start in the file


@dataclass
class Mar:
    size: int
    offset_to_index: int
    signatures: list[Signature]
    channel: str | None = None
    version: str | None = None
    entries: list[tuple[str, int, int, int]] = field(default_factory=list)  # name, offset, length, flags


def _u32(data: bytes, pos: int, what: str) -> int:
    if pos + 4 > len(data):
        raise MarError(f"truncated MAR reading {what}")
    return struct.unpack_from(">I", data, pos)[0]


def parse(data: bytes) -> Mar:
    if data[:4] != MAR_ID:
        raise MarError("not a MAR file (no MAR1 header)")
    offset_to_index = _u32(data, 4, "index offset")
    if len(data) < 20:
        raise MarError("MAR has no signature block (unsigned old-format MAR)")
    (size,) = struct.unpack_from(">Q", data, 8)
    if size != len(data):
        raise MarError(f"MAR header says {size} bytes, file has {len(data)}")
    count = _u32(data, 16, "signature count")
    if count > MAX_SIGNATURES:
        raise MarError(f"MAR has {count} signatures (at most {MAX_SIGNATURES})")
    pos, sigs = 20, []
    for i in range(count):
        alg = _u32(data, pos, "signature algorithm")
        length = _u32(data, pos + 4, "signature length")
        if length > MAX_SIGNATURE_LENGTH:
            raise MarError(f"signature {i} is {length} bytes (at most {MAX_SIGNATURE_LENGTH})")
        start = pos + 8
        if start + length > len(data):
            raise MarError(f"truncated MAR reading signature {i}")
        sigs.append(Signature(alg, data[start:start + length], start))
        pos = start + length
    mar = Mar(size, offset_to_index, sigs)

    nblocks = _u32(data, pos, "additional block count")
    if nblocks > MAX_ADDITIONAL_BLOCKS:
        raise MarError(f"MAR has {nblocks} additional blocks")
    pos += 4
    for _ in range(nblocks):
        bsize = _u32(data, pos, "block size")
        bid = _u32(data, pos + 4, "block id")
        if bsize < 8 or pos + bsize > len(data):
            raise MarError("bad additional block size")
        body = data[pos + 8:pos + bsize]
        if bid == PRODUCT_INFO_BLOCK_ID:
            parts = body.split(b"\0")
            if len(parts) < 3:
                raise MarError("product info block is not channel NUL version NUL")
            try:
                mar.channel, mar.version = parts[0].decode("ascii"), parts[1].decode("ascii")
            except UnicodeDecodeError:
                raise MarError("product info block is not ASCII")
        pos += bsize

    if not pos <= offset_to_index <= len(data) - 4:
        raise MarError("index offset points outside the file")
    index_size = _u32(data, offset_to_index, "index size")
    ipos, iend = offset_to_index + 4, offset_to_index + 4 + index_size
    if iend != len(data):
        raise MarError("index does not end at the end of the file")
    while ipos < iend:
        off, length, flags = struct.unpack_from(">III", data, ipos) if ipos + 12 <= iend else (None,) * 3
        if off is None:
            raise MarError("truncated index entry")
        nul = data.find(b"\0", ipos + 12, iend)
        if nul < 0:
            raise MarError("index entry name is not terminated")
        name = data[ipos + 12:nul].decode("utf-8", errors="strict")
        if off < pos or off + length > offset_to_index:
            raise MarError(f"{name}: data lies outside the content area")
        if name.startswith("/") or ".." in name.split("/") or "\\" in name:
            raise MarError(f"{name}: unsafe path in MAR index")
        mar.entries.append((name, off, length, flags))
        ipos = nul + 1
    return mar


def signed_data(data: bytes, mar: Mar) -> bytes:
    """The bytes the signature covers: the file without the signature bytes."""
    out, pos = [], 0
    for s in mar.signatures:
        out.append(data[pos:s.offset])
        pos = s.offset + len(s.data)
    out.append(data[pos:])
    return b"".join(out)


def load_cert(cert: bytes):
    from cryptography import x509
    from cryptography.hazmat.primitives.asymmetric import rsa
    try:
        c = x509.load_der_x509_certificate(cert)
    except ValueError as exc:
        raise MarError(f"certificate is not DER X.509: {exc}")
    key = c.public_key()
    if not isinstance(key, rsa.RSAPublicKey):
        raise MarError("MAR certificate must hold an RSA key")
    return key


def verify(data: bytes, cert: bytes, *, channel: str | None = None, version: str | None = None) -> Mar:
    from cryptography.exceptions import InvalidSignature
    from cryptography.hazmat.primitives import hashes
    from cryptography.hazmat.primitives.asymmetric import padding

    mar = parse(data)
    if len(mar.signatures) != 1:
        raise MarError(f"VEIL MARs carry exactly one signature, this one has {len(mar.signatures)}")
    sig = mar.signatures[0]
    if sig.algorithm != SIG_RSA_PKCS1_SHA384:
        raise MarError(f"signature algorithm {sig.algorithm} is not RSA-PKCS1-SHA384 (2)")
    key = load_cert(cert)
    try:
        key.verify(sig.data, signed_data(data, mar), padding.PKCS1v15(), hashes.SHA384())
    except InvalidSignature:
        raise MarError("MAR signature does not verify under the channel certificate")
    if channel is not None and mar.channel != channel:
        raise MarError(f"MAR channel is '{mar.channel}', expected '{channel}'")
    if version is not None and mar.version != version:
        raise MarError(f"MAR product version is '{mar.version}', expected '{version}'")
    return mar


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.strip().splitlines()[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    v = sub.add_parser("verify")
    v.add_argument("mar", type=Path)
    v.add_argument("--cert", type=Path, required=True, help="channel MAR certificate (DER)")
    v.add_argument("--channel", help="expected MAR channel id, e.g. veil-infinitum-release")
    v.add_argument("--version", help="expected product version")
    args = ap.parse_args(argv)
    try:
        mar = verify(args.mar.read_bytes(), args.cert.read_bytes(), channel=args.channel, version=args.version)
    except (MarError, OSError) as exc:
        print(f"mar: {exc}", file=sys.stderr)
        return 1
    print(f"{args.mar.name}: signature OK, channel {mar.channel}, version {mar.version}, {len(mar.entries)} files")
    return 0


if __name__ == "__main__":
    sys.exit(main())
