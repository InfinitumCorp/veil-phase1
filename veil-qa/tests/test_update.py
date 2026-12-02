"""Gate 4: tampered, mis-signed, cross-channel and downgraded updates are rejected."""
import json
import shutil

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import release_manifest as rm

PIN = "\n".join(f"{k}=v-{k}" for k in rm.PIN_KEYS) + "\n"


def write_sums(art):
    """sha256sums.txt as veil-build/build.sh writes it: every file by relative path."""
    import hashlib
    files = sorted(p for p in art.rglob("*") if p.is_file() and p.name not in ("sha256sums.txt", "pin.lock"))
    (art / "sha256sums.txt").write_text("".join(
        f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.relative_to(art).as_posix()}\n" for p in files),
        encoding="utf-8", newline="\n")


@pytest.fixture
def env(tmp_path, root):
    keys = {}
    (tmp_path / "keys").mkdir()
    for ch in rm.CHANNELS:
        k = Ed25519PrivateKey.generate()
        keys[ch] = k
        (tmp_path / "keys" / f"{ch}.pub").write_bytes(k.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))
    shutil.copy(root / "veil-update" / "channels.json", tmp_path / "channels.json")
    art = tmp_path / "artifacts"
    art.mkdir()
    (art / "veil-1.1.0-linux-x86_64.tar.xz").write_bytes(b"browser bytes" * 100)
    (art / "veil-1.1.0-linux-x86_64.mar").write_bytes(b"mar bytes" * 50)
    write_sums(art)
    (tmp_path / "pin.lock").write_text(PIN, encoding="utf-8", newline="\n")
    return tmp_path, keys, art


def make(env, channel="release", version="1.1.0", signer=None):
    tmp, keys, art = env
    m = rm.create(channel, version, "linux-x86_64", art, tmp / "pin.lock")
    return rm.sign(m, keys[signer or channel])


def test_good_release_verifies(env):
    tmp, _, art = env
    rm.verify(make(env), tmp / "channels.json", art, installed="1.0.3")


def test_manifest_records_upstream_pin(env):
    m = make(env)
    assert set(m["upstream"]) == set(rm.PIN_KEYS)
    assert {a["name"] for a in m["artifacts"]} == {
        "veil-1.1.0-linux-x86_64.tar.xz", "veil-1.1.0-linux-x86_64.mar"}


def test_tampered_artifact_is_rejected(env):
    tmp, _, art = env
    m = make(env)
    p = art / "veil-1.1.0-linux-x86_64.mar"
    data = bytearray(p.read_bytes()); data[0] ^= 1; p.write_bytes(bytes(data))
    with pytest.raises(rm.ManifestError, match="hash mismatch"):
        rm.verify(m, tmp / "channels.json", art)


def test_edited_manifest_is_rejected(env):
    tmp, _, _ = env
    m = make(env)
    m["artifacts"][0]["sha256"] = "0" * 64
    with pytest.raises(rm.ManifestError, match="signature invalid"):
        rm.verify(m, tmp / "channels.json")


def test_unsigned_manifest_is_rejected(env):
    tmp, _, _ = env
    m = make(env); del m["signature"]
    with pytest.raises(rm.ManifestError, match="not signed"):
        rm.verify(m, tmp / "channels.json")


def test_alpha_key_cannot_sign_a_release(env):
    tmp, _, _ = env
    with pytest.raises(rm.ManifestError, match="release channel key"):
        rm.verify(make(env, signer="alpha"), tmp / "channels.json")


def test_retargeting_channel_breaks_signature(env):
    tmp, _, _ = env
    m = make(env, channel="alpha", version="1.2.0-alpha.1")
    m["channel"] = "release"
    with pytest.raises(rm.ManifestError):
        rm.verify(m, tmp / "channels.json")


@pytest.mark.parametrize("installed", ["1.1.0", "1.2.0", "2.0.0"])
def test_downgrade_and_replay_are_rejected(env, installed):
    tmp, _, _ = env
    with pytest.raises(rm.ManifestError, match="not newer"):
        rm.verify(make(env), tmp / "channels.json", installed=installed)


def test_missing_artifact_is_rejected(env):
    tmp, _, art = env
    m = make(env)
    (art / "veil-1.1.0-linux-x86_64.mar").unlink()
    with pytest.raises(rm.ManifestError, match="artifact missing"):
        rm.verify(m, tmp / "channels.json", art)


def test_version_ordering():
    assert rm.parse_version("1.2.0-alpha.3") < rm.parse_version("1.2.0")
    assert rm.parse_version("1.2.0-alpha.3") < rm.parse_version("1.2.0-alpha.10")
    assert rm.parse_version("1.10.0") > rm.parse_version("1.9.9")
    with pytest.raises(rm.ManifestError):
        rm.parse_version("1.2")


def test_channel_and_version_suffix_must_agree(env):
    tmp, _, art = env
    with pytest.raises(rm.ManifestError):
        rm.create("release", "1.2.0-alpha.1", "t", art, tmp / "pin.lock")
    with pytest.raises(rm.ManifestError):
        rm.create("alpha", "1.2.0", "t", art, tmp / "pin.lock")


def test_cli_round_trip(env):
    tmp, keys, art = env
    key_path = tmp / "release.key"
    key_path.write_bytes(keys["release"].private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    out = tmp / "manifest.json"
    assert rm.main(["create", "--channel", "release", "--version", "1.1.0", "--target", "linux-x86_64",
                    "--artifacts", str(art), "--pin", str(tmp / "pin.lock"), "-o", str(out)]) == 0
    assert rm.main(["sign", str(out), str(key_path)]) == 0
    assert rm.main(["verify", str(out), "--channels", str(tmp / "channels.json"),
                    "--artifacts", str(art), "--installed", "1.0.0"]) == 0
    assert "signature" in json.loads(out.read_text(encoding="utf-8"))


def test_pin_must_match_the_build_being_verified(env):
    tmp, _, art = env
    m = make(env)
    rm.verify(m, tmp / "channels.json", art, pin=tmp / "pin.lock")
    other = tmp / "other.lock"
    other.write_text(PIN.replace("v-tor_browser_commit", "v-elsewhere"), encoding="utf-8", newline="\n")
    with pytest.raises(rm.ManifestError, match="tor_browser_commit"):
        rm.verify(m, tmp / "channels.json", art, pin=other)


def test_cli_verify_checks_the_pin(env, tmp_path):
    tmp, keys, art = env
    out = tmp / "m.json"
    out.write_text(json.dumps(make(env)), encoding="utf-8", newline="\n")
    base = ["verify", str(out), "--channels", str(tmp / "channels.json")]
    assert rm.main(base + ["--pin", str(tmp / "pin.lock")]) == 0
    bad = tmp / "bad.lock"
    bad.write_text(PIN.replace("v-tor_browser_version", "v-15.0"), encoding="utf-8", newline="\n")
    assert rm.main(base + ["--pin", str(bad)]) == 1


def test_nested_artifacts_are_recorded_by_path(env):
    tmp, keys, art = env
    (art / "a").mkdir()
    (art / "b").mkdir()
    (art / "a" / "sha256sums-unsigned-build.txt").write_text("a", encoding="utf-8", newline="\n")
    (art / "b" / "sha256sums-unsigned-build.txt").write_text("b", encoding="utf-8", newline="\n")
    write_sums(art)
    m = make(env)
    names = [a["name"] for a in m["artifacts"]]
    assert "a/sha256sums-unsigned-build.txt" in names and "b/sha256sums-unsigned-build.txt" in names
    rm.verify(m, tmp / "channels.json", art)
    (art / "b" / "sha256sums-unsigned-build.txt").write_text("B", encoding="utf-8", newline="\n")
    with pytest.raises(rm.ManifestError, match="mismatch: b/"):
        rm.verify(m, tmp / "channels.json", art)


def test_sha256sums_must_match_the_files(env):
    tmp, keys, art = env
    (art / "late.txt").write_text("added after the build", encoding="utf-8", newline="\n")
    with pytest.raises(rm.ManifestError, match="not listed .*late.txt"):
        make(env)
    write_sums(art)
    (art / "late.txt").write_text("changed", encoding="utf-8", newline="\n")
    with pytest.raises(rm.ManifestError, match="hash differs .*late.txt"):
        make(env)


@pytest.mark.parametrize("name", ["../escape", "/etc/passwd", "a/../../b", "a\\b", "C:x", "", "a//b", None])
def test_artifact_names_cannot_leave_the_folder(env, name):
    tmp, keys, art = env
    m = rm.create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["artifacts"][0]["name"] = name
    m = rm.sign(m, keys["release"])
    with pytest.raises(rm.ManifestError, match="bad artifact name"):
        rm.verify(m, tmp / "channels.json", art)
