"""Gate 4: update.xml is only written for a verified manifest after the rollout hold."""
import datetime as dt
import hashlib
import json
import shutil
import xml.etree.ElementTree as ET

import pytest
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey

import release_manifest as rm
from _mar import make_cert, make_mar
import update_xml as ux

PIN = "\n".join(f"{k}=v-{k}" for k in rm.PIN_KEYS) + "\n"
UTC = dt.timezone.utc
PUBLISHED = "2026-12-01T09:00:00Z"
AFTER_HOLD = dt.datetime(2026, 12, 2, 9, 0, 1, tzinfo=UTC)


@pytest.fixture(scope="module")
def mar_keys():
    return {ch: make_cert(ch) for ch in rm.CHANNELS}


@pytest.fixture
def env(tmp_path, root, mar_keys):
    keys = {}
    (tmp_path / "keys").mkdir()
    for ch in rm.CHANNELS:
        k = Ed25519PrivateKey.generate()
        keys[ch] = k
        (tmp_path / "keys" / f"{ch}.pub").write_bytes(k.public_key().public_bytes(
            serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo))
    shutil.copy(root / "veil-update" / "channels.json", tmp_path / "channels.json")
    (tmp_path / "certs").mkdir()
    for ch, (_, cert) in mar_keys.items():
        (tmp_path / "certs" / f"{ch}-mar.der").write_bytes(cert)
    art = tmp_path / "artifacts"
    art.mkdir()
    (art / "veil-1.1.0-linux-x86_64.tar.xz").write_bytes(b"browser bytes" * 100)
    (art / "veil-1.1.0-linux-x86_64.mar").write_bytes(
        make_mar({"updatev3.manifest": b"m", "veil": b"mar bytes" * 50}, key=mar_keys["release"][0]))
    (tmp_path / "pin.lock").write_text(PIN, encoding="utf-8", newline="\n")
    return tmp_path, keys, art


def signed(env, channel="release", version="1.1.0", signer=None):
    tmp, keys, art = env
    return rm.sign(rm.create(channel, version, "linux-x86_64", art, tmp / "pin.lock"),
                   keys[signer or channel])


def build(env, manifest, **kw):
    tmp, _, art = env
    args = dict(published_at=PUBLISHED, mar_base_url="https://cdn.example.org/veil/release",
                platform_version="153.6.0", build_id="20261201090000", now=AFTER_HOLD)
    args.update(kw)
    return ux.build(manifest, tmp / "channels.json", art, **args)


def test_good_release_produces_update_xml(env):
    _, _, art = env
    root = ET.fromstring(build(env, signed(env)))
    assert root.tag == "updates"
    (update,) = root
    assert update.get("appVersion") == "1.1.0"
    assert update.get("displayVersion") == "1.1.0"
    assert update.get("platformVersion") == "153.6.0"
    assert update.get("buildID") == "20261201090000"
    (patch,) = update
    mar = art / "veil-1.1.0-linux-x86_64.mar"
    assert patch.get("type") == "complete"
    assert patch.get("URL") == "https://cdn.example.org/veil/release/veil-1.1.0-linux-x86_64.mar"
    assert patch.get("size") == str(mar.stat().st_size)
    assert patch.get("hashFunction") == "SHA512"
    assert patch.get("hashValue") == hashlib.sha512(mar.read_bytes()).hexdigest()


def test_release_waits_for_the_rollout_hold(env):
    m = signed(env)
    with pytest.raises(ux.UpdateXmlError, match="rollout hold"):
        build(env, m, now=dt.datetime(2026, 12, 2, 8, 59, tzinfo=UTC))


def test_alpha_has_no_hold(env, mar_keys):
    _, _, art = env
    (art / "veil-1.1.0-linux-x86_64.mar").write_bytes(make_mar(
        {"veil": b"x"}, key=mar_keys["alpha"][0], channel="veil-infinitum-alpha", version="1.2.0-alpha.1"))
    m = signed(env, channel="alpha", version="1.2.0-alpha.1")
    xml = build(env, m, now=dt.datetime(2026, 12, 1, 9, 0, tzinfo=UTC))
    assert 'appVersion="1.2.0-alpha.1"' in xml


def test_future_publication_is_refused(env):
    with pytest.raises(ux.UpdateXmlError, match="future"):
        build(env, signed(env), published_at="2026-12-03T00:00:00Z")


def test_naive_time_is_refused(env):
    with pytest.raises(ux.UpdateXmlError, match="UTC offset"):
        build(env, signed(env), published_at="2026-12-01T09:00:00")


def test_wrong_channel_key_is_refused(env):
    with pytest.raises(rm.ManifestError, match="signature invalid"):
        build(env, signed(env, signer="nightly"))


def test_tampered_mar_is_refused(env):
    _, _, art = env
    m = signed(env)
    (art / "veil-1.1.0-linux-x86_64.mar").write_bytes(b"evil" * 50)
    with pytest.raises(rm.ManifestError):
        build(env, m)


@pytest.mark.parametrize("installed", ["1.1.0", "1.2.0"])
def test_up_to_date_client_gets_no_update(env, installed):
    xml = build(env, signed(env), installed=installed)
    assert list(ET.fromstring(xml)) == []


def test_older_client_gets_the_update(env):
    assert "<patch " in build(env, signed(env), installed="1.0.9")


@pytest.mark.parametrize("url", [
    "http://cdn.example.org/veil",
    "https://update.veil.invalid/release",
    "ftp://cdn.example.org/",
    "https://user:pw@cdn.example.org/",
    "https://cdn.example.org/veil?x=1",
    "https:///nohost",
])
def test_bad_mar_urls_are_refused(env, url):
    with pytest.raises(ux.UpdateXmlError):
        build(env, signed(env), mar_base_url=url)


def test_onion_may_use_http(env):
    onion = "http://" + "a" * 56 + ".onion/release"
    assert onion + "/veil-1.1.0" in build(env, signed(env), mar_base_url=onion)


@pytest.mark.parametrize("build_id", ["2026120109", "abc", ""])
def test_bad_build_id_is_refused(env, build_id):
    with pytest.raises(ux.UpdateXmlError, match="build id"):
        build(env, signed(env), build_id=build_id)


def test_needs_exactly_one_complete_mar(env):
    tmp, keys, art = env
    (art / "second.mar").write_bytes(b"x")
    with pytest.raises(ux.UpdateXmlError, match="exactly one complete"):
        build(env, signed(env))


def test_xml_attributes_are_escaped(env):
    xml = build(env, signed(env), details_url='https://example.org/notes/"<x>&')
    (update,) = ET.fromstring(xml)
    assert update.get("detailsURL") == 'https://example.org/notes/"<x>&'


def test_details_url_rules_match_mar_url(env):
    with pytest.raises(ux.UpdateXmlError):
        build(env, signed(env), details_url="http://example.org/notes")


def test_cli(env, tmp_path):
    tmp, keys, art = env
    manifest = tmp / "manifest.json"
    manifest.write_text(json.dumps(signed(env)), encoding="utf-8", newline="\n")
    out = tmp / "update.xml"
    assert ux.main(["build", str(manifest), "--channels", str(tmp / "channels.json"),
                    "--artifacts", str(art), "--published-at", PUBLISHED,
                    "--mar-base-url", "https://cdn.example.org/veil", "--platform-version", "153.6.0",
                    "--build-id", "20261201090000", "--now", "2026-12-03T00:00:00Z",
                    "-o", str(out)]) == 0
    assert out.read_bytes().startswith(b'<?xml version="1.0" encoding="UTF-8"?>\n<updates>\n')
    assert ux.main(["build", str(manifest), "--channels", str(tmp / "channels.json"),
                    "--artifacts", str(art), "--published-at", PUBLISHED,
                    "--mar-base-url", "https://cdn.example.org/veil", "--platform-version", "153.6.0",
                    "--build-id", "20261201090000", "--now", "2026-12-01T10:00:00Z",
                    "-o", str(out)]) == 1


def test_update_xml_refuses_a_build_of_another_upstream(env):
    tmp, _, _ = env
    m = signed(env)
    assert ET.fromstring(build(env, m, pin=tmp / "pin.lock")).tag == "updates"
    other = tmp / "other.lock"
    other.write_bytes((tmp / "pin.lock").read_bytes().replace(b"v-tor_browser_tag", b"v-other-tag"))
    with pytest.raises(rm.ManifestError, match="upstream pin differs"):
        build(env, m, pin=other)


def resign_mar(env, data):
    tmp, keys, art = env
    (art / "veil-1.1.0-linux-x86_64.mar").write_bytes(data)
    return signed(env)


def test_mar_signed_by_another_channel_is_refused(env, mar_keys):
    m = resign_mar(env, make_mar({"veil": b"x"}, key=mar_keys["alpha"][0]))
    with pytest.raises(ux.UpdateXmlError, match="does not verify"):
        build(env, m)


def test_mar_for_another_channel_id_or_version_is_refused(env, mar_keys):
    key = mar_keys["release"][0]
    m = resign_mar(env, make_mar({"veil": b"x"}, key=key, channel="torbrowser-torproject-release"))
    with pytest.raises(ux.UpdateXmlError, match="channel"):
        build(env, m)
    m = resign_mar(env, make_mar({"veil": b"x"}, key=key, version="1.0.9"))
    with pytest.raises(ux.UpdateXmlError, match="product version"):
        build(env, m)


def test_unsigned_mar_is_refused(env):
    m = resign_mar(env, make_mar({"veil": b"x"}, key=None, sig_count=0))
    with pytest.raises(ux.UpdateXmlError, match="exactly one signature"):
        build(env, m)


def test_missing_channel_certificate_is_refused(env):
    tmp, _, _ = env
    (tmp / "certs" / "release-mar.der").unlink()
    with pytest.raises(ux.UpdateXmlError, match="key ceremony"):
        build(env, signed(env))


def test_committed_channels_name_a_mar_cert_per_channel(root):
    cfg = json.loads((root / "veil-update" / "channels.json").read_text(encoding="utf-8"))
    certs = {ch: c["mar_cert"] for ch, c in cfg["channels"].items()}
    assert set(certs) == set(rm.CHANNELS)
    assert len(set(certs.values())) == len(certs)


def test_incremental_mars_are_not_the_complete_update(env, mar_keys):
    tmp, _, art = env
    (art / "veil-1.0.0-1.1.0-linux-x86_64.incremental.mar").write_bytes(b"inc")
    (art / "sub").mkdir()
    (art / "sub" / "veil-partial.mar").write_bytes(b"p")
    root = ET.fromstring(build(env, signed(env)))
    (update,) = root
    (patch,) = update
    assert patch.get("URL").endswith("/veil-1.1.0-linux-x86_64.mar")
