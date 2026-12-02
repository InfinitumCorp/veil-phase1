"""Test helpers: RSA MAR certificates and signed MAR files, laid out as libmar writes them."""
from __future__ import annotations

import datetime as dt
import struct

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import padding, rsa
from cryptography.x509.oid import NameOID


def make_cert(name: str = "VEIL test MAR", bits: int = 2048):
    key = rsa.generate_private_key(public_exponent=65537, key_size=bits)
    subject = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)])
    now = dt.datetime(2026, 1, 1, tzinfo=dt.timezone.utc)
    cert = (x509.CertificateBuilder().subject_name(subject).issuer_name(subject)
            .public_key(key.public_key()).serial_number(1)
            .not_valid_before(now).not_valid_after(now + dt.timedelta(days=3650))
            .sign(key, hashes.SHA256()))
    return key, cert.public_bytes(serialization.Encoding.DER)


def make_mar(files: dict[str, bytes], *, channel: str = "veil-infinitum-release", version: str = "1.1.0",
             key=None, algorithm: int = 2, sig_count: int = 1) -> bytes:
    """A MAR with `sig_count` signatures by `key` (or unsigned placeholders when key is None)."""
    sig_len = (key.key_size // 8) if key else 256
    product = channel.encode() + b"\0" + version.encode() + b"\0"
    blocks = struct.pack(">I", 1) + struct.pack(">II", 8 + len(product), 1) + product
    header_len = 4 + 4 + 8 + 4 + sig_count * (8 + sig_len) + len(blocks)
    content, index, pos = b"", b"", header_len
    for name, body in files.items():
        index += struct.pack(">III", pos, len(body), 0o644) + name.encode() + b"\0"
        content += body
        pos += len(body)
    offset_to_index = pos
    index = struct.pack(">I", len(index)) + index
    total = offset_to_index + len(index)

    def assemble(sigs: list[bytes]) -> bytes:
        out = b"MAR1" + struct.pack(">IQI", offset_to_index, total, sig_count)
        for s in sigs:
            out += struct.pack(">II", algorithm, sig_len) + s
        return out + blocks + content + index

    placeholder = [b"\0" * sig_len] * sig_count
    if key is None:
        return assemble(placeholder)
    # Signed data = everything but the signature bytes, so it is the same with any placeholder.
    unsigned = assemble(placeholder)
    signed = b"MAR1" + struct.pack(">IQI", offset_to_index, total, sig_count)
    signed += struct.pack(">II", algorithm, sig_len) * sig_count
    signed += unsigned[20 + sig_count * (8 + sig_len):]
    sig = key.sign(signed, padding.PKCS1v15(), hashes.SHA384())
    return assemble([sig] * sig_count)
