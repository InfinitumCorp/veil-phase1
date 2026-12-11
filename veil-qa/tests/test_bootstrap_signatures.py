"""bootstrap.sh builds only from upstream tags signed by an allowed key.

Local "upstream" repos with tags signed by throwaway keys stand in for
gitlab.torproject.org. The run stops after the signature step (the copy has no
patch series), so these tests only look at what the signature gate decided.
"""
import os
import shutil
import subprocess
import tempfile

import pytest

import resolve_upstream as ru
from conftest import BASH

pytestmark = pytest.mark.skipif(shutil.which("gpg") is None or shutil.which("git") is None, reason="needs git and gpg")

BUILD_TAG = "tbb-16.0-build1"
BROWSER_TAG = "tor-browser-153.6.0esr-16.0-1-build3"


def sh(*cmd, cwd=None, env=None):
    return subprocess.run(cmd, cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout


@pytest.fixture
def keys():
    """Two signing keys in one throwaway keyring: 'upstream' and 'other'."""
    home = tempfile.mkdtemp(prefix="vb")
    os.chmod(home, 0o700)
    env = {**os.environ, "GNUPGHOME": ru.gpg_home(home)}
    try:
        fprs = {}
        for who in ("upstream", "other"):
            sh("gpg", "--batch", "--passphrase", "", "--quick-gen-key", f"{who} <{who}@example.test>",
               "ed25519", "sign", "never", env=env)
            fprs[who] = [l.split(":")[9] for l in sh("gpg", "--with-colons", "--list-secret-keys", f"{who}@example.test",
                                                     env=env).splitlines() if l.startswith("fpr:")][0]
        yield env, fprs
    finally:
        subprocess.run(["gpgconf", "--kill", "gpg-agent"], env=env, capture_output=True)
        shutil.rmtree(home, ignore_errors=True)


def upstream(path, tag, env, key=None, signed_name=None):
    """A bare repo with refs/tags/<tag>. signed_name: the tag object inside
    carries that name instead (an old signed tag re-published as <tag>)."""
    work = path.with_suffix(".work")
    sh("git", "init", "-q", str(work))
    g = ["git", "-C", str(work), "-c", "user.name=Up", "-c", "user.email=up@example.test",
         "-c", "gpg.format=openpgp", "-c", "commit.gpgSign=false"] + (["-c", f"user.signingkey={key}"] if key else [])
    sh(*g, "commit", "-q", "--allow-empty", "-m", "base", env=env)
    if signed_name:
        sh(*g, "tag", "-s" if key else "-a", "-m", signed_name, signed_name, env=env)
        obj = sh("git", "-C", str(work), "rev-parse", f"refs/tags/{signed_name}").strip()
        sh("git", "-C", str(work), "update-ref", f"refs/tags/{tag}", obj)
    else:
        sh(*g, "tag", "-s" if key else "-a", "-m", tag, tag, env=env)
    sh("git", "clone", "-q", "--bare", str(work), str(path))
    return path.as_uri()


def bootstrap(root, tmp_path, env, build_key, browser_key, allowed, keyring_keys, browser_signed_name=None):
    copy = tmp_path / "veil"
    shutil.copytree(root / "veil-build", copy / "veil-build", ignore=shutil.ignore_patterns("*.gpg"))
    for name, fpr in keyring_keys.items():
        (copy / "veil-build" / "keys" / f"{name}.gpg").write_bytes(
            subprocess.run(["gpg", "--export", fpr], env=env, check=True, capture_output=True).stdout)
    conf = copy / "veil-build" / "veil.conf"
    values = {
        "TOR_BROWSER_BUILD_URL": upstream(tmp_path / "build.git", BUILD_TAG, env, build_key),
        "TOR_BROWSER_URL": upstream(tmp_path / "browser.git", BROWSER_TAG, env, browser_key, browser_signed_name),
        "TOR_BROWSER_BUILD_TAG": BUILD_TAG,
        "TOR_BROWSER_TAG": BROWSER_TAG,
        "UPSTREAM_SIGNER_FPRS": f'"{" ".join(allowed)}"',
    }
    lines = conf.read_text(encoding="utf-8").splitlines()
    for k, v in values.items():
        lines = [f"{k}={v}" if l.startswith(f"{k}=") else l for l in lines]
    conf.write_text("\n".join(lines) + "\n", encoding="utf-8")
    # A short work dir: bootstrap's own keyring lives in it, and gpg-agent's
    # socket path has an OS length limit.
    work = tempfile.mkdtemp(prefix="vw")
    try:
        run_env = {k: v for k, v in os.environ.items() if k != "GNUPGHOME"}
        # Hand bash a POSIX path (Git for Windows' bash can't chmod "C:\...").
        # A subdirectory bash creates itself: on Windows, MSYS can't chmod
        # inside the directory Python's mkdtemp made.
        run_env["WORK_DIR"] = ru.gpg_home(work) + "/w"
        return subprocess.run([BASH, str(copy / "veil-build" / "bootstrap.sh")], capture_output=True,
                              text=True, env=run_env, timeout=300)
    finally:
        subprocess.run(["gpgconf", "--kill", "gpg-agent"], capture_output=True,
                       env={**os.environ, "GNUPGHOME": ru.gpg_home(os.path.join(work, "w", ".gnupg-upstream"))})
        shutil.rmtree(work, ignore_errors=True)


def passed_signature_gate(r):
    return (r.stdout.count("==> verifying signature on") == 2 and "signature check failed" not in r.stderr
            and "not signed by an allowed" not in r.stderr)


def test_tags_signed_by_allowed_keys_pass(root, tmp_path, keys):
    env, fpr = keys
    r = bootstrap(root, tmp_path, env, fpr["upstream"], fpr["upstream"], [fpr["upstream"]], {"upstream": fpr["upstream"]})
    assert passed_signature_gate(r), r.stdout + r.stderr


def test_lowercase_fingerprint_in_conf_still_matches(root, tmp_path, keys):
    env, fpr = keys
    r = bootstrap(root, tmp_path, env, fpr["upstream"], fpr["upstream"], [fpr["upstream"].lower()],
                  {"upstream": fpr["upstream"]})
    assert passed_signature_gate(r), r.stdout + r.stderr


def test_key_in_keyring_but_not_allowed_is_refused(root, tmp_path, keys):
    env, fpr = keys
    r = bootstrap(root, tmp_path, env, fpr["upstream"], fpr["other"], [fpr["upstream"]],
                  {"upstream": fpr["upstream"], "other": fpr["other"]})
    assert r.returncode != 0
    assert f"{BROWSER_TAG} is not signed by an allowed upstream key" in r.stderr


def test_unsigned_tag_is_refused(root, tmp_path, keys):
    env, fpr = keys
    r = bootstrap(root, tmp_path, env, None, fpr["upstream"], [fpr["upstream"]], {"upstream": fpr["upstream"]})
    assert r.returncode != 0
    assert f"signature check failed for {BUILD_TAG}" in r.stderr


def test_unknown_signer_is_refused(root, tmp_path, keys):
    env, fpr = keys
    r = bootstrap(root, tmp_path, env, fpr["other"], fpr["upstream"], [fpr["upstream"], fpr["other"]],
                  {"upstream": fpr["upstream"]})
    assert r.returncode != 0
    assert f"signature check failed for {BUILD_TAG}" in r.stderr


def test_short_key_id_in_conf_does_not_match(root, tmp_path, keys):
    env, fpr = keys
    r = bootstrap(root, tmp_path, env, fpr["upstream"], fpr["upstream"], [fpr["upstream"][-16:]],
                  {"upstream": fpr["upstream"]})
    assert r.returncode != 0
    assert "full 40-character" in r.stderr


def test_an_older_signed_tag_republished_under_the_pinned_name_is_refused(root, tmp_path, keys):
    env, fpr = keys
    old = "tor-browser-153.5.0esr-15.0-1-build1"
    r = bootstrap(root, tmp_path, env, fpr["upstream"], fpr["upstream"], [fpr["upstream"]], {"upstream": fpr["upstream"]},
                  browser_signed_name=old)
    assert r.returncode != 0
    assert f"refs/tags/{BROWSER_TAG} holds a signed tag named '{old}'" in r.stderr, r.stdout + r.stderr
