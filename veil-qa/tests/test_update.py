"""Gate 4: tampered, mis-signed, cross-channel and downgraded updates are rejected."""
import json
import shutil

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import release_manifest as rm

BASE_PIN = "\n".join(f"{k}=v-{k}" for k in rm.PIN_KEYS) + "\n"
PIN = BASE_PIN + "veil_patches=reviewed\nupstream_verified=yes\n"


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
    (art / "sha256sums.txt").write_text("ignored", encoding="utf-8")
    (tmp_path / "pin.lock").write_text(PIN, encoding="utf-8")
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


def test_client_refuses_a_manifest_for_another_channel(env):
    # A manifest signed with the alpha key and saying "alpha" is valid on its
    # own; a release client must still refuse it.
    tmp, _, art = env
    m = make(env, channel="alpha", version="1.2.0-alpha.1")
    rm.verify(m, tmp / "channels.json", art)                          # fine for an alpha client
    with pytest.raises(rm.ManifestError, match="alpha channel, not release"):
        rm.verify(m, tmp / "channels.json", art, expected_channel="release")
    rm.verify(make(env), tmp / "channels.json", art, expected_channel="release")


def test_client_refuses_a_manifest_for_another_platform(env):
    tmp, _, art = env
    with pytest.raises(rm.ManifestError, match="not windows-x86_64"):
        rm.verify(make(env), tmp / "channels.json", art, expected_target="windows-x86_64")
    rm.verify(make(env), tmp / "channels.json", art, expected_target="linux-x86_64")


@pytest.mark.parametrize("name", ["../veil.tar.xz", "sub/veil.tar.xz", "..", "", None])
def test_artifact_names_are_plain_file_names(env, name):
    tmp, keys, art = env
    m = rm.create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["artifacts"][0]["name"] = name
    with pytest.raises(rm.ManifestError, match="bad artifact name"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json", art)


def test_artifact_entries_need_size_and_hash(env):
    tmp, keys, art = env
    m = rm.create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    del m["artifacts"][0]["size"]
    with pytest.raises(rm.ManifestError, match="bad size or hash"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json", art)


def test_a_manifest_must_list_artifacts(env):
    tmp, keys, art = env
    m = rm.create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["artifacts"] = []
    with pytest.raises(rm.ManifestError, match="no artifacts"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json")


def test_cli_verify_takes_channel_and_target(env, capsys):
    tmp, _, art = env
    path = tmp / "m.json"
    path.write_text(json.dumps(make(env, channel="alpha", version="1.2.0-alpha.1")), encoding="utf-8")
    base = ["verify", str(path), "--channels", str(tmp / "channels.json"), "--artifacts", str(art)]
    assert rm.main(base + ["--channel", "alpha", "--target", "linux-x86_64"]) == 0
    assert rm.main(base + ["--channel", "release"]) == 1
    assert "not release" in capsys.readouterr().err


@pytest.mark.parametrize("channel,version,extra,error", [
    ("release", "1.2.0", "veil_patches=pending-review\nupstream_verified=yes\n", "reviewed VEIL patch series"),
    ("release", "1.2.0", "veil_patches=reviewed\nupstream_verified=no\n", "signature-checked"),
    ("nightly", "1.2.0-nightly.1", "veil_patches=pending-review\n", "signature-checked"),
])
def test_manifests_refuse_unreviewed_or_unverified_builds(env, channel, version, extra, error):
    tmp, _, art = env
    (tmp / "pin.lock").write_text(BASE_PIN + extra, encoding="utf-8")
    with pytest.raises(rm.ManifestError, match=error):
        rm.create(channel, version, "linux-x86_64", art, tmp / "pin.lock")


def test_pending_patches_may_go_to_nightly(env):
    tmp, _, art = env
    (tmp / "pin.lock").write_text(BASE_PIN + "veil_patches=pending-review\nupstream_verified=yes\n", encoding="utf-8")
    m = rm.create("nightly", "1.2.0-nightly.1", "linux-x86_64", art, tmp / "pin.lock")
    assert set(m["upstream"]) == set(rm.PIN_KEYS)
