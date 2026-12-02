"""Patch 0005 [update]: VEIL's MAR certificates replace Tor's, one pair per channel."""
import json
import shutil
import subprocess

import pytest

import cut_patches as cp
import fetch_upstream_subset as fus
from _mar import make_cert

MOZ_BUILD = '''primary_cert = GENERATED_FILES["primaryCert.h"]

if CONFIG["MOZ_UPDATE_CHANNEL"] in ("alpha", "beta", "release", "esr"):
    primary_cert.inputs += ["release_primary.der"]
    secondary_cert.inputs += ["release_secondary.der"]
elif CONFIG["MOZ_UPDATE_CHANNEL"] in (
    "nightly",
):
    primary_cert.inputs += ["nightly_aurora_level3_primary.der"]
    secondary_cert.inputs += ["nightly_aurora_level3_secondary.der"]
else:
    primary_cert.inputs += ["dep1.der"]
'''


@pytest.fixture(scope="module")
def certs():
    return {f"{ch}-{i}": make_cert(f"{ch} {i}", bits=4096)[1]
            for ch in cp.MAR_CERT_FILES for i in ("p", "s")}


@pytest.fixture
def update_dir(tmp_path, root):
    d = tmp_path / "veil-update"
    (d / "certs").mkdir(parents=True)
    shutil.copy(root / "veil-update" / "channels.json", d / "channels.json")
    (d / "tools").mkdir()
    shutil.copy(root / "veil-update" / "tools" / "mar.py", d / "tools" / "mar.py")
    return d


def install(update_dir, certs):
    for ch, (primary, secondary) in cp.mar_cert_paths(update_dir).items():
        primary.write_bytes(certs[f"{ch}-p"])
        secondary.write_bytes(certs[f"{ch}-s"])


def test_no_certificates_means_no_0005(update_dir, root):
    assert cp.mar_certs(update_dir) is None
    assert [n for n, _ in cp.series(update_dir)] == [n for n, _ in cp.SERIES]
    assert "0005" not in [n for n, _ in cp.SERIES]
    assert not any((root / "veil-update" / "certs").glob("*.der")) or cp.mar_certs() is not None


def test_series_with_certificates_inserts_0005_in_order(update_dir, certs):
    install(update_dir, certs)
    assert [n for n, _ in cp.series(update_dir)] == ["0001", "0002", "0003", "0004", "0005", "0006", "0007", "0008", "0009", "0010", "0011"]


def test_partial_set_is_refused(update_dir, certs):
    install(update_dir, certs)
    cp.mar_cert_paths(update_dir)["alpha"][1].unlink()
    with pytest.raises(cp.CertError, match="alpha-mar-secondary"):
        cp.mar_certs(update_dir)


def test_reused_key_is_refused(update_dir, certs):
    install(update_dir, certs)
    paths = cp.mar_cert_paths(update_dir)
    paths["alpha"][0].write_bytes(certs["release-p"])
    with pytest.raises(cp.CertError, match="same key"):
        cp.mar_certs(update_dir)


def test_small_key_pem_and_private_key_are_refused(update_dir, certs):
    install(update_dir, certs)
    p = cp.mar_cert_paths(update_dir)["nightly"][0]
    p.write_bytes(make_cert("small", bits=2048)[1])
    with pytest.raises(cp.CertError, match="2048 bits"):
        cp.mar_certs(update_dir)
    p.write_bytes(b"-----BEGIN CERTIFICATE-----\nAAAA\n-----END CERTIFICATE-----\n")
    with pytest.raises(cp.CertError, match="not PEM"):
        cp.mar_certs(update_dir)
    p.write_bytes(b"0\x82junk PRIVATE KEY")
    with pytest.raises(cp.CertError, match="private key"):
        cp.mar_certs(update_dir)


def git(tree, *args):
    subprocess.run(["git", "-C", str(tree), "-c", "commit.gpgSign=false", *args], check=True,
                   capture_output=True)


def test_p0005_replaces_certificates_and_splits_alpha(tmp_path, update_dir, certs):
    install(update_dir, certs)
    tree = tmp_path / "tb"
    upd = tree / cp.UPDATER
    upd.mkdir(parents=True)
    (upd / "moz.build").write_text(MOZ_BUILD, encoding="utf-8", newline="\n")
    for name in ("release_primary.der", "release_secondary.der",
                 "nightly_aurora_level3_primary.der", "nightly_aurora_level3_secondary.der"):
        (upd / name).write_bytes(b"tor " + name.encode())
    git(tree, "init", "-q")
    git(tree, "add", "-A")
    git(tree, "-c", "user.name=t", "-c", "user.email=t@example.org", "commit", "-qm", "base")

    cp.p0005_mar_certs(cp.Tree(tree), cp.mar_certs(update_dir))
    for ch, (primary, secondary) in cp.MAR_CERT_FILES.items():
        assert (upd / primary).read_bytes() == certs[f"{ch}-p"]
        assert (upd / secondary).read_bytes() == certs[f"{ch}-s"]
    text = (upd / "moz.build").read_text(encoding="utf-8")
    alpha = text.index('== "alpha"')
    assert text.index('["alpha_primary.der"]') > alpha
    assert '("beta", "release", "esr")' in text and '"alpha", "beta"' not in text
    msg = subprocess.run(["git", "-C", str(tree), "log", "-1", "--format=%B"], capture_output=True,
                         text=True, check=True).stdout
    assert "VEIL-Tag: update" in msg
    assert subprocess.run(["git", "-C", str(tree), "status", "--porcelain"], capture_output=True,
                          text=True).stdout == ""


def test_p0005_refuses_upstream_certificate(tmp_path, update_dir, certs):
    install(update_dir, certs)
    tree = tmp_path / "tb"
    upd = tree / cp.UPDATER
    upd.mkdir(parents=True)
    (upd / "release_primary.der").write_bytes(certs["release-p"])
    with pytest.raises(cp.CertError, match="already upstream"):
        cp.p0005_mar_certs(cp.Tree(tree), cp.mar_certs(update_dir))


def test_channels_name_distinct_primary_and_secondary(root):
    cfg = json.loads((root / "veil-update" / "channels.json").read_text(encoding="utf-8"))["channels"]
    names = [c[k] for c in cfg.values() for k in ("mar_cert", "mar_cert_secondary")]
    assert len(set(names)) == 6 and all(n.startswith("certs/") and n.endswith(".der") for n in names)


def test_subset_carries_the_files_0005_will_touch(root):
    commit, patches = fus.series_patches(root / "veil-browser" / "patches" / "pending")
    files = fus.with_planned(commit, fus.upstream_files(patches))
    paths = {f["path"] for f in files}
    for name in ("moz.build", "release_primary.der", "release_secondary.der",
                 "nightly_aurora_level3_primary.der", "nightly_aurora_level3_secondary.der"):
        assert f"{cp.UPDATER}/{name}" in paths
    with pytest.raises(fus.FetchError, match="PLANNED_FILES"):
        fus.with_planned("0" * 40, fus.upstream_files(patches))
