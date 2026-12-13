"""Gate 4: tampered, mis-signed, cross-channel and downgraded updates are rejected."""
import hashlib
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
    (art / "sha256sums.txt").write_text("".join(
        f"{hashlib.sha256(p.read_bytes()).hexdigest()}  {p.name}\n" for p in sorted(art.iterdir())),
        encoding="utf-8")
    write_pin(tmp_path, PIN)
    return tmp_path, keys, art


def write_pin(tmp, text):
    """work/pin.lock, and the copy build.sh puts beside the artifacts."""
    for p in (tmp / "pin.lock", tmp / "artifacts" / "pin.lock"):
        p.write_text(text, encoding="utf-8")


def create(channel, version, target, art, pin):
    """rm.create on artifacts whose pin.lock says build.sh built them for this."""
    stamp(art / "pin.lock", channel, target)
    return rm.create(channel, version, target, art, pin)


def stamp(beside, channel, target):
    if beside.is_file():
        kept = [l for l in beside.read_text(encoding="utf-8").splitlines()
                if not l.startswith(("channel=", "target="))]
        beside.write_text("\n".join([*kept, f"channel={channel}", f"target={target}"]) + "\n", encoding="utf-8")


def make(env, channel="release", version="1.1.0", signer=None):
    tmp, keys, art = env
    m = create(channel, version, "linux-x86_64", art, tmp / "pin.lock")
    return rm.sign(m, keys[signer or channel])


def test_good_release_verifies(env):
    tmp, _, art = env
    rm.verify(make(env), tmp / "channels.json", art, installed="1.0.3")


def test_manifest_records_upstream_pin(env):
    m = make(env)
    assert set(m["upstream"]) == set(rm.PIN_KEYS)
    assert {a["name"] for a in m["artifacts"]} == {
        "veil-1.1.0-linux-x86_64.tar.xz", "veil-1.1.0-linux-x86_64.mar"}


@pytest.mark.parametrize("change", ["edited", "added", "removed"])
def test_a_manifest_covers_only_what_build_sh_hashed(env, change):
    art = env[2]
    mar = art / "veil-1.1.0-linux-x86_64.mar"
    if change == "edited":
        mar.write_bytes(b"other bytes")
    elif change == "added":
        (art / "extra.exe").write_bytes(b"x")
    else:
        mar.unlink()
    with pytest.raises(rm.ManifestError, match="do not match sha256sums.txt"):
        make(env)


@pytest.mark.parametrize("extra, error", [
    ("{wrong}  veil-1.1.0-linux-x86_64.mar\n", "more than once"),
    ("not-a-hash  veil-1.1.0-linux-x86_64.mar\n", "not a sha256sum line"),
])
def test_sums_are_read_as_strictly_as_gate_1_reads_them(env, extra, error):
    """A second, earlier line for a file must not be outvoted by the right one."""
    art = env[2]
    sums = art / "sha256sums.txt"
    sums.write_text(extra.format(wrong="0" * 64) + sums.read_text(encoding="utf-8"), encoding="utf-8")
    with pytest.raises(rm.ManifestError, match=error):
        make(env)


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
        create("release", "1.2.0-alpha.1", "t", art, tmp / "pin.lock")
    with pytest.raises(rm.ManifestError):
        create("alpha", "1.2.0", "t", art, tmp / "pin.lock")


def test_cli_round_trip(env):
    tmp, keys, art = env
    key_path = tmp / "release.key"
    key_path.write_bytes(keys["release"].private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    out = tmp / "manifest.json"
    stamp(art / "pin.lock", "release", "linux-x86_64")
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
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["artifacts"][0]["name"] = name
    with pytest.raises(rm.ManifestError, match="bad artifact name"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json", art)


def test_artifact_entries_need_size_and_hash(env):
    tmp, keys, art = env
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    del m["artifacts"][0]["size"]
    with pytest.raises(rm.ManifestError, match="bad size or hash"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json", art)


def test_a_manifest_must_list_artifacts(env):
    tmp, keys, art = env
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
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
    # A later line must not overrule an earlier one: the pin is ambiguous.
    ("release", "1.2.0", "veil_patches=reviewed\nupstream_verified=no\nupstream_verified=yes\n", "upstream_verified twice"),
    ("release", "1.2.0", "veil_patches=pending-review\nupstream_verified=yes\nveil_patches=reviewed\n", "veil_patches twice"),
])
def test_manifests_refuse_unreviewed_or_unverified_builds(env, channel, version, extra, error):
    tmp, _, art = env
    write_pin(tmp, BASE_PIN + extra)
    with pytest.raises(rm.ManifestError, match=error):
        create(channel, version, "linux-x86_64", art, tmp / "pin.lock")


def test_pending_patches_may_go_to_nightly(env):
    tmp, _, art = env
    write_pin(tmp, BASE_PIN + "veil_patches=pending-review\nupstream_verified=yes\n")
    m = create("nightly", "1.2.0-nightly.1", "linux-x86_64", art, tmp / "pin.lock")
    assert set(m["upstream"]) == set(rm.PIN_KEYS)


def test_pre_release_suffix_must_name_the_channel(env):
    tmp, keys, art = env
    with pytest.raises(rm.ManifestError, match="-alpha.N suffix"):
        create("alpha", "1.2.0-nightly.1", "linux-x86_64", art, tmp / "pin.lock")
    # verify enforces the same rule: a manifest signed with the alpha key may
    # not carry a plain release version (an alpha build must never look like
    # a release, e.g. to a client that later moves to the release channel).
    m = create("alpha", "1.2.0-alpha.1", "linux-x86_64", art, tmp / "pin.lock")
    for version in ("1.3.0", "1.3.0-nightly.1"):
        m["version"] = version
        with pytest.raises(rm.ManifestError, match="-alpha.N suffix"):
            rm.verify(rm.sign(m, keys["alpha"]), tmp / "channels.json", art)


@pytest.mark.parametrize("version", ["1.2.0\n", " 1.2.0", "01.2.0x", 120, None,
                                     "١.2.0", "1.2.0-alpha.３"])   # non-ASCII digits
def test_bad_version_values_are_manifest_errors(version):
    with pytest.raises(rm.ManifestError, match="bad version"):
        rm.parse_version(version)


def test_non_string_version_in_a_signed_manifest_is_refused_cleanly(env, capsys):
    tmp, keys, art = env
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["version"] = 2
    path = tmp / "m.json"
    path.write_text(json.dumps(rm.sign(m, keys["release"])), encoding="utf-8")
    assert rm.main(["verify", str(path), "--channels", str(tmp / "channels.json")]) == 1
    assert "bad version" in capsys.readouterr().err


@pytest.mark.parametrize("name", ["veil.tar.xz:evil", "C:veil.tar.xz"])
def test_artifact_names_cannot_name_windows_streams_or_drives(env, name):
    tmp, keys, art = env
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["artifacts"][0]["name"] = name
    with pytest.raises(rm.ManifestError, match="bad artifact name"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json", art)


def test_duplicate_artifact_names_are_refused(env):
    tmp, keys, art = env
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    m["artifacts"].append(dict(m["artifacts"][0], sha256="0" * 64))
    with pytest.raises(rm.ManifestError, match="listed twice"):
        rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json")


def test_sizes_must_be_plain_non_negative_integers(env):
    tmp, keys, art = env
    for size in (True, -1):
        m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
        m["artifacts"][0]["size"] = size
        with pytest.raises(rm.ManifestError, match="bad size or hash"):
            rm.verify(rm.sign(m, keys["release"]), tmp / "channels.json")


def test_cli_sign_and_verify_refuse_non_object_json(env, capsys):
    tmp, _, _ = env
    path = tmp / "m.json"
    path.write_text("[1, 2]", encoding="utf-8")
    key = tmp / "k.pem"
    key.write_bytes(Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    assert rm.main(["sign", str(path), str(key)]) == 1
    assert rm.main(["verify", str(path), "--channels", str(tmp / "channels.json")]) == 1
    assert "release_manifest:" in capsys.readouterr().err


@pytest.mark.parametrize("cfg", ['{"channels": []}', '{"channels": "release"}', '[]',
                                 '{"channels": {"release": {"manifest_key": 7}}}'])
def test_misshapen_channels_file_is_an_error_not_a_crash(env, cfg):
    tmp, _, _ = env
    (tmp / "channels.json").write_text(cfg, encoding="utf-8")
    with pytest.raises(rm.ManifestError):
        rm.verify(make(env), tmp / "channels.json")


@pytest.mark.parametrize("target", [None, "", 7, "linux x86_64", "../x"])
def test_a_signed_manifest_without_a_plain_target_is_refused_cleanly(env, capsys, target):
    tmp, keys, art = env
    m = create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")
    if target is None:
        del m["target"]
    else:
        m["target"] = target
    path = tmp / "m.json"
    path.write_text(json.dumps(rm.sign(m, keys["release"])), encoding="utf-8")
    assert rm.main(["verify", str(path), "--channels", str(tmp / "channels.json")]) == 1
    assert "bad target" in capsys.readouterr().err


@pytest.mark.parametrize("target", ["", "linux x86_64"])
def test_create_refuses_a_bad_target(env, target):
    tmp, _, art = env
    with pytest.raises(rm.ManifestError, match="bad target"):
        rm.create("release", "1.1.0", target, art, tmp / "pin.lock")


def _encrypted_key(path, passphrase=b"correct horse"):
    k = Ed25519PrivateKey.generate()
    path.write_bytes(k.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                     serialization.BestAvailableEncryption(passphrase)))
    return k


def test_cli_sign_opens_an_encrypted_key_with_the_passphrase_from_the_environment(env, capsys, monkeypatch):
    tmp, _, art = env
    key_path = tmp / "release.key"
    k = _encrypted_key(key_path)
    (tmp / "keys" / "release.pub").write_bytes(k.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))
    m = tmp / "m.json"
    m.write_text(json.dumps(create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")), encoding="utf-8")

    monkeypatch.delenv(rm.PASSPHRASE_ENV, raising=False)
    assert rm.main(["sign", str(m), str(key_path)]) == 1          # was a TypeError traceback
    assert "encrypted" in capsys.readouterr().err
    monkeypatch.setenv(rm.PASSPHRASE_ENV, "wrong")
    assert rm.main(["sign", str(m), str(key_path)]) == 1
    assert "wrong passphrase" in capsys.readouterr().err
    monkeypatch.setenv(rm.PASSPHRASE_ENV, "correct horse")
    assert rm.main(["sign", str(m), str(key_path)]) == 0
    assert "correct horse" not in capsys.readouterr().out
    assert rm.main(["verify", str(m), "--channels", str(tmp / "channels.json"), "--channel", "release"]) == 0


def test_cli_sign_refuses_a_passphrase_for_a_plain_key(env, capsys, monkeypatch):
    tmp, _, art = env
    key = tmp / "k.pem"
    key.write_bytes(Ed25519PrivateKey.generate().private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
    m = tmp / "m.json"
    m.write_text(json.dumps(create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")), encoding="utf-8")
    monkeypatch.setenv(rm.PASSPHRASE_ENV, "x")
    assert rm.main(["sign", str(m), str(key)]) == 1
    assert "not encrypted" in capsys.readouterr().err


def test_a_missing_or_unreadable_channel_key_is_a_clear_error(env):
    # No channel key is committed until the HSM makes it: verify must say so,
    # not print a bare file-not-found or a PEM parser error.
    tmp, keys, art = env
    m = rm.sign(create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock"), keys["release"])
    pub = tmp / "keys" / "release.pub"
    pub.unlink()
    with pytest.raises(rm.ManifestError, match="has no manifest key yet"):
        rm.verify(m, tmp / "channels.json")
    pub.write_text("not a key", encoding="utf-8")
    with pytest.raises(rm.ManifestError, match="not a PEM public key"):
        rm.verify(m, tmp / "channels.json")


@pytest.mark.parametrize("extra", ['"version": "9.9.9", ', '"artifacts": [], ', '"channel": "alpha", '])
def test_cli_refuses_a_signed_manifest_with_a_repeated_key(env, capsys, extra):
    # json.loads keeps the last of two equal keys, so a key slipped in before
    # the signed one would verify here while a first-key client read it.
    tmp, _, art = env
    path = tmp / "m.json"
    signed = json.dumps(make(env))
    path.write_text(signed, encoding="utf-8")
    args = ["verify", str(path), "--channels", str(tmp / "channels.json"), "--artifacts", str(art)]
    assert rm.main(args) == 0
    path.write_text("{" + extra + signed[1:], encoding="utf-8")
    assert rm.main(args) == 1
    assert "more than once" in capsys.readouterr().err


def test_cli_refuses_nan_in_a_manifest(env, capsys):
    tmp, _, _ = env
    path = tmp / "m.json"
    path.write_text('{"schema": NaN}', encoding="utf-8")
    assert rm.main(["verify", str(path), "--channels", str(tmp / "channels.json")]) == 1
    assert "not JSON" in capsys.readouterr().err
def test_the_pin_must_be_the_one_beside_the_artifacts(env):
    tmp, _, art = env
    # A later, clean bootstrap's pin must not vouch for an unreviewed build.
    (art / "pin.lock").write_text(BASE_PIN + "veil_patches=pending-review\nupstream_verified=no\n", encoding="utf-8")
    with pytest.raises(rm.ManifestError, match="not the pin these artifacts were built from"):
        create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")


@pytest.mark.parametrize("name", ["pin.lock", "sha256sums.txt"])
def test_a_manifest_needs_what_build_sh_wrote(env, name):
    tmp, _, art = env
    (art / name).unlink()
    with pytest.raises(rm.ManifestError, match=f"no {name}"):
        create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")


@pytest.mark.parametrize("built_channel,built_target", [
    ("nightly", "linux-x86_64"), ("release", "windows-x86_64"), (None, None),
])
def test_a_build_for_another_channel_or_platform_is_not_signed(env, built_channel, built_target):
    tmp, _, art = env
    if built_channel:
        stamp(art / "pin.lock", built_channel, built_target)
    with pytest.raises(rm.ManifestError, match="these artifacts were built for"):
        rm.create("release", "1.1.0", "linux-x86_64", art, tmp / "pin.lock")


@pytest.mark.parametrize("rel", ["", "/etc/veil/release.pub", "../keys/release.pub", "keys/../keys/release.pub",
                                 "./keys/release.pub", "keys//release.pub", "keys\\release.pub",
                                 "C:keys/release.pub", "c:/keys/release.pub", "keys/release.pub\0", 7, None])
def test_manifest_key_must_be_a_plain_path_inside_the_channels_directory(env, rel):
    # Whoever can edit channels.json must not be able to point a channel at
    # a public key elsewhere on the machine (or one they planted outside).
    tmp, keys, art = env
    m = make(env)
    cfg = json.loads((tmp / "channels.json").read_text(encoding="utf-8"))
    cfg["channels"]["release"]["manifest_key"] = rel
    (tmp / "channels.json").write_text(json.dumps(cfg), encoding="utf-8")
    with pytest.raises(rm.ManifestError, match="manifest_key"):
        rm.verify(m, tmp / "channels.json")


def test_manifest_key_cannot_escape_through_a_symlink(env, tmp_path_factory):
    tmp, keys, art = env
    m = make(env)
    outside = tmp_path_factory.mktemp("outside")
    (tmp / "keys" / "release.pub").replace(outside / "release.pub")
    (tmp / "keys" / "release.pub").symlink_to(outside / "release.pub")
    with pytest.raises(rm.ManifestError, match="points outside"):
        rm.verify(m, tmp / "channels.json")
    # A link that stays inside the directory is still fine.
    (tmp / "keys" / "release.pub").unlink()
    (outside / "release.pub").replace(tmp / "release-real.pub")
    (tmp / "keys" / "release.pub").symlink_to(tmp / "release-real.pub")
    rm.verify(m, tmp / "channels.json")


def test_committed_channel_paths_pass_the_confinement_rules(root):
    channels = root / "veil-update" / "channels.json"
    cfg = json.loads(channels.read_text(encoding="utf-8"))
    for name, ch in cfg["channels"].items():
        for field in ("manifest_key", "mar_cert"):
            rm.channel_file(channels, name, field, ch[field])


def _set_channel_key(tmp, channel, rel):
    cfg = json.loads((tmp / "channels.json").read_text(encoding="utf-8"))
    cfg["channels"][channel]["manifest_key"] = rel
    (tmp / "channels.json").write_text(json.dumps(cfg), encoding="utf-8")


def test_two_channels_may_not_share_a_manifest_key(env):
    # Same file named twice, or the same key under two names: either way an
    # alpha signature would pass as a release one.
    tmp, keys, _ = env
    alpha_signed_release = rm.sign(make(env, "release"), keys["alpha"])
    _set_channel_key(tmp, "release", "keys/alpha.pub")
    with pytest.raises(rm.ManifestError, match="share one manifest key"):
        rm.verify(alpha_signed_release, tmp / "channels.json")
    _set_channel_key(tmp, "release", "keys/release.pub")
    shutil.copy(tmp / "keys" / "alpha.pub", tmp / "keys" / "release.pub")
    with pytest.raises(rm.ManifestError, match="share one manifest key"):
        rm.verify(alpha_signed_release, tmp / "channels.json")


def test_distinct_channel_keys_still_verify(env):
    # The shared-key check must not refuse a normal channels.json.
    tmp, _, _ = env
    rm.verify(make(env), tmp / "channels.json")


def test_a_channels_file_naming_a_channel_twice_is_refused(env):
    # json.loads keeps the last of two "release" entries, so an appended one
    # could swap the reviewed key; repeated keys are refused instead.
    tmp, _, _ = env
    m = make(env)
    text = (tmp / "channels.json").read_text(encoding="utf-8")
    text = text.replace('"channels": {', '"channels": {"release": {"manifest_key": "keys/alpha.pub"}, ', 1)
    assert text != (tmp / "channels.json").read_text(encoding="utf-8")
    (tmp / "channels.json").write_text(text, encoding="utf-8")
    with pytest.raises(rm.ManifestError, match="more than once"):
        rm.verify(m, tmp / "channels.json")


def test_the_shipped_channels_file_has_distinct_key_paths(root):
    cfg = rm.load_manifest((root / "veil-update" / "channels.json").read_text(encoding="utf-8"))
    rels = [spec["manifest_key"] for spec in cfg["channels"].values()]
    assert len(set(rels)) == len(rels)
