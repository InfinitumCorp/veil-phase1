"""Gate 4: a MAR is published only if the channel's certificate signed it."""
import struct

import pytest

import mar
from _mar import make_cert, make_mar

FILES = {"updatev3.manifest": b"manifest", "firefox": b"\x7fELF" + b"x" * 300}


@pytest.fixture(scope="module")
def keys():
    return make_cert("release"), make_cert("alpha")


def test_good_mar_verifies(keys):
    (key, cert), _ = keys
    data = make_mar(FILES, key=key)
    m = mar.verify(data, cert, channel="veil-infinitum-release", version="1.1.0")
    assert [e[0] for e in m.entries] == list(FILES)
    name, off, length, _ = m.entries[1]
    assert data[off:off + length] == FILES["firefox"]


def test_other_channel_key_is_refused(keys):
    (key, _), (_, alpha_cert) = keys
    with pytest.raises(mar.MarError, match="does not verify"):
        mar.verify(make_mar(FILES, key=key), alpha_cert)


def test_any_changed_byte_is_refused(keys):
    (key, cert), _ = keys
    data = bytearray(make_mar(FILES, key=key))
    m = mar.parse(bytes(data))
    sig_end = m.signatures[0].offset + len(m.signatures[0].data)
    for pos in (5, 17, sig_end + 10, len(data) - 30, len(data) - 2):
        bad = bytearray(data)
        bad[pos] ^= 1
        with pytest.raises(mar.MarError):
            mar.verify(bytes(bad), cert)


def test_wrong_channel_or_version_is_refused(keys):
    (key, cert), _ = keys
    data = make_mar(FILES, key=key, channel="torbrowser-torproject-release")
    with pytest.raises(mar.MarError, match="channel"):
        mar.verify(data, cert, channel="veil-infinitum-release")
    with pytest.raises(mar.MarError, match="product version"):
        mar.verify(make_mar(FILES, key=key), cert, version="1.2.0")


def test_unsigned_and_sha1_and_double_signed_are_refused(keys):
    (key, cert), _ = keys
    with pytest.raises(mar.MarError, match="exactly one"):
        mar.verify(make_mar(FILES, key=None, sig_count=0), cert)
    with pytest.raises(mar.MarError, match="algorithm 1"):
        mar.verify(make_mar(FILES, key=key, algorithm=1), cert)
    with pytest.raises(mar.MarError, match="exactly one"):
        mar.verify(make_mar(FILES, key=key, sig_count=2), cert)


def test_malformed_files_are_refused():
    good = make_mar(FILES)
    for bad, msg in [
        (b"MAR0" + good[4:], "not a MAR"),
        (good[:-1], "says"),
        (good[:4] + struct.pack(">I", 3) + good[8:], "index offset"),
        (b"MAR1" + struct.pack(">IQI", 0, 20, 9), "signatures"),
    ]:
        with pytest.raises(mar.MarError, match=msg):
            mar.parse(bad)


def test_unsafe_index_paths_are_refused():
    for name in ("../escape", "/abs", "a\\b"):
        with pytest.raises(mar.MarError, match="unsafe"):
            mar.parse(make_mar({name: b"x"}))


def test_non_rsa_or_garbage_cert_is_refused(keys):
    (key, _), _ = keys
    with pytest.raises(mar.MarError, match="not DER"):
        mar.verify(make_mar(FILES, key=key), b"-----BEGIN CERTIFICATE-----")


def test_cli(keys, tmp_path):
    (key, cert), _ = keys
    (tmp_path / "c.der").write_bytes(cert)
    (tmp_path / "u.mar").write_bytes(make_mar(FILES, key=key))
    args = ["verify", str(tmp_path / "u.mar"), "--cert", str(tmp_path / "c.der")]
    assert mar.main(args + ["--channel", "veil-infinitum-release"]) == 0
    assert mar.main(args + ["--channel", "veil-infinitum-alpha"]) == 1
