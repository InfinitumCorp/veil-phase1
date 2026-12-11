"""The build scripts refuse unsafe states instead of building from them."""
import os
import shutil
import subprocess

from conftest import BASH


def run(script, env_extra=None, *args):
    env = {**os.environ, **(env_extra or {})}
    return subprocess.run([BASH, str(script), *args], capture_output=True, text=True, env=env)


def test_scripts_parse(root):
    for script in ("bootstrap.sh", "build.sh"):
        assert subprocess.run([BASH, "-n", str(root / "veil-build" / script)]).returncode == 0


def _copy_with_conf(root, tmp_path, **values):
    copy = tmp_path / "veil"
    shutil.copytree(root / "veil-build", copy / "veil-build")
    conf = copy / "veil-build" / "veil.conf"
    lines = conf.read_text(encoding="utf-8").splitlines()
    for k, v in values.items():
        lines = [f"{k}={v}" if l.startswith(f"{k}=") else l for l in lines]
    conf.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return copy


def test_bootstrap_refuses_unconfirmed_tag(root, tmp_path):
    copy = _copy_with_conf(root, tmp_path, TOR_BROWSER_TAG="CHANGE-ME-run-resolve_upstream")
    r = run(copy / "veil-build" / "bootstrap.sh", {"WORK_DIR": str(tmp_path / "work")})
    assert r.returncode != 0
    assert "TOR_BROWSER_TAG is not confirmed" in r.stderr


def test_bootstrap_refuses_unconfirmed_build_tag(root, tmp_path):
    copy = _copy_with_conf(root, tmp_path, TOR_BROWSER_BUILD_TAG="CHANGE-ME-run-resolve_upstream")
    r = run(copy / "veil-build" / "bootstrap.sh", {"WORK_DIR": str(tmp_path / "work")})
    assert r.returncode != 0
    assert "TOR_BROWSER_BUILD_TAG is not confirmed" in r.stderr


def test_bootstrap_refuses_missing_signer_keys(root, tmp_path):
    copy = _copy_with_conf(root, tmp_path, UPSTREAM_SIGNER_FPRS="")
    r = run(copy / "veil-build" / "bootstrap.sh", {"WORK_DIR": str(tmp_path / "work")})
    assert r.returncode != 0
    assert "UPSTREAM_SIGNER_FPRS is empty" in r.stderr


def test_build_requires_bootstrap(root, tmp_path):
    r = run(root / "veil-build" / "build.sh", {"WORK_DIR": str(tmp_path)}, "linux-x86_64")
    assert r.returncode != 0 and "run bootstrap.sh first" in r.stderr


def test_build_rejects_unknown_channel(root, tmp_path):
    r = run(root / "veil-build" / "build.sh", {"WORK_DIR": str(tmp_path)}, "linux-x86_64", "beta")
    assert r.returncode == 2


def test_pin_names_tor_browser_16(root):
    conf = (root / "veil-build" / "veil.conf").read_text(encoding="utf-8")
    assert "TOR_BROWSER_VERSION=16.0" in conf
    assert "TOR_BROWSER_ESR=153.6.0esr" in conf


def test_pin_is_confirmed_and_signed(root):
    import resolve_upstream as ru
    conf = ru.read_conf(root / "veil-build" / "veil.conf")
    assert conf["TOR_BROWSER_BUILD_TAG"] == "tbb-16.0-build1"
    assert conf["TOR_BROWSER_TAG"] == "tor-browser-153.6.0esr-16.0-1-build3"
    assert ru.tag_patterns("16.0", "153.6.0esr")["TOR_BROWSER_TAG"].match(conf["TOR_BROWSER_TAG"])
    fprs = conf["UPSTREAM_SIGNER_FPRS"].strip('"').split()
    assert "B134686F5A2C8DCA475AB4034B60306A5EA28FAE" in fprs and "6621290E449B26AFB029C3BFF21A8411E6B9D00F" in fprs


def test_shipped_keys_cover_pinned_signers(root, tmp_path):
    if shutil.which("gpg") is None:
        import pytest; pytest.skip("needs gpg")
    import resolve_upstream as ru
    fprs = ru.read_conf(root / "veil-build" / "veil.conf")["UPSTREAM_SIGNER_FPRS"].strip('"').split()
    env = {**os.environ, "GNUPGHOME": ru.gpg_home(tmp_path)}
    os.chmod(tmp_path, 0o700)
    out = subprocess.run(["gpg", "--batch", "--with-colons", "--show-keys", *map(str, (root / "veil-build" / "keys").glob("*.gpg"))],
                         capture_output=True, text=True, env=env).stdout
    shipped = {l.split(":")[9] for l in out.splitlines() if l.startswith("fpr:")}
    assert set(fprs) <= shipped


def _fake_tbb(tmp_path):
    """A work dir after bootstrap plus a stub `make` that 'builds' one artifact."""
    import time
    work = tmp_path / "work"
    (work / "tor-browser-build" / "release").mkdir(parents=True)
    (work / "pin.lock").write_text("tor_browser_commit=abc\n", encoding="utf-8")
    old = time.time() - 60
    os.utime(work / "pin.lock", (old, old))
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    (bin_dir / "make").write_text(
        '#!/usr/bin/env bash\n'
        'if [[ "$3" == help ]]; then echo "release-linux-x86_64"; exit 0; fi\n'
        'echo "built $3 $RANDOM" > "$2/release/veil-$3.tar.xz"\n', encoding="utf-8", newline="\n")
    (bin_dir / "make").chmod(0o755)
    env = {"WORK_DIR": str(work), "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}"}
    return work, env


def _sums(out):
    return [line.split(maxsplit=1)[1].lstrip("*") for line in (out / "sha256sums.txt").read_text(encoding="utf-8").splitlines()]


def test_build_collects_only_this_runs_artifacts(root, tmp_path):
    work, env = _fake_tbb(tmp_path)
    out = work / "out" / "release" / "linux-x86_64"
    out.mkdir(parents=True)
    (out / "stale-from-last-week.tar.xz").write_text("old", encoding="utf-8")
    for _ in range(2):          # a second run must not hash the first run's pin.lock or sums
        r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
        assert r.returncode == 0, r.stderr
        assert _sums(out) == ["veil-release-linux-x86_64.tar.xz"]
        assert (out / "pin.lock").read_text(encoding="utf-8").endswith("channel=release\ntarget=linux-x86_64\n")


def test_build_collects_only_this_targets_artifacts(root, tmp_path):
    """Building a second target must not pick up the first target's artifacts
    (both are newer than pin.lock, but only one belongs to this build)."""
    work, env = _fake_tbb(tmp_path)
    (tmp_path / "bin" / "make").write_text(
        '#!/usr/bin/env bash\n'
        'if [[ "$3" == help ]]; then echo "release-linux-x86_64 release-windows-x86_64"; exit 0; fi\n'
        'echo "built $3 $RANDOM" > "$2/release/veil-$3.tar.xz"\n', encoding="utf-8", newline="\n")
    for target in ("linux-x86_64", "windows-x86_64"):
        r = run(root / "veil-build" / "build.sh", env, target)
        assert r.returncode == 0, r.stderr
        assert _sums(work / "out" / "release" / target) == [f"veil-release-{target}.tar.xz"]
    assert not list(work.glob(".build-stamp*"))


def test_build_rejects_path_like_targets(root, tmp_path):
    work, env = _fake_tbb(tmp_path)
    for target in ("../../evil", "linux x86", "-rf"):
        r = run(root / "veil-build" / "build.sh", env, target)
        assert r.returncode == 2, target
        assert "bad target" in r.stderr


def test_build_without_artifacts_fails_clearly(root, tmp_path):
    work, env = _fake_tbb(tmp_path)
    (tmp_path / "bin" / "make").write_text(
        '#!/usr/bin/env bash\n[[ "$3" == help ]] && echo "release-linux-x86_64"\nexit 0\n',
        encoding="utf-8", newline="\n")
    r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
    assert r.returncode == 1 and "no artifacts" in r.stderr


def test_bootstrap_work_dir_needs_a_value(root):
    r = run(root / "veil-build" / "bootstrap.sh", None, "--work-dir")
    assert r.returncode == 2 and "--work-dir needs a directory" in r.stderr


def test_bootstrap_makes_a_relative_work_dir_absolute(root, tmp_path):
    # rbm.local.conf gives rbm this path; rbm runs inside tor-browser-build,
    # so a relative path there would point at the wrong place. The run stops
    # at the missing signer keys, after the work dir is resolved.
    copy = _copy_with_conf(root, tmp_path)
    for k in (copy / "veil-build" / "keys").glob("*.gpg"):
        k.unlink()
    r = subprocess.run([BASH, str(copy / "veil-build" / "bootstrap.sh"), "--work-dir", "rel/work"],
                       capture_output=True, text=True, cwd=tmp_path)
    line = next(l for l in r.stdout.splitlines() if l.startswith("==> work directory: "))
    path = line.split(": ", 1)[1]
    assert path.startswith("/") and path.endswith("/rel/work")
    assert (tmp_path / "rel" / "work").is_dir()


def test_bootstrap_refuses_a_quote_in_the_work_dir(root, tmp_path):
    # Through the environment: Git for Windows' bash reads a ' on its Windows
    # command line as shell quoting. The copy has no signer keys, so even a
    # regression stops before any network access.
    copy = _copy_with_conf(root, tmp_path)
    for k in (copy / "veil-build" / "keys").glob("*.gpg"):
        k.unlink()
    r = subprocess.run([BASH, str(copy / "veil-build" / "bootstrap.sh")], capture_output=True, text=True,
                       cwd=tmp_path, env={**os.environ, "WORK_DIR": "it's"}, timeout=60)
    assert r.returncode != 0 and "must not contain a quote" in r.stderr


def test_build_refuses_two_artifacts_with_the_same_name(root, tmp_path):
    """Artifacts are collected flat; a name clash must stop the build, not
    let the file system's listing order decide which file is hashed."""
    work, env = _fake_tbb(tmp_path)
    (tmp_path / "bin" / "make").write_text(
        '#!/usr/bin/env bash\n'
        'if [[ "$3" == help ]]; then echo "release-linux-x86_64"; exit 0; fi\n'
        'mkdir -p "$2/release/en-US" "$2/release/ru"\n'
        'echo en > "$2/release/en-US/veil.tar.xz"; echo ru > "$2/release/ru/veil.tar.xz"\n',
        encoding="utf-8", newline="\n")
    r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
    assert r.returncode == 1, r.stdout + r.stderr
    assert "same name" in r.stderr and "veil.tar.xz" in r.stderr
    assert not list((work / "out" / "release" / "linux-x86_64").iterdir())


def test_build_refuses_an_artifact_named_like_its_own_files(root, tmp_path):
    work, env = _fake_tbb(tmp_path)
    (tmp_path / "bin" / "make").write_text(
        '#!/usr/bin/env bash\n'
        'if [[ "$3" == help ]]; then echo "release-linux-x86_64"; exit 0; fi\n'
        'echo x > "$2/release/veil.tar.xz"; echo y > "$2/release/sha256sums.txt"\n',
        encoding="utf-8", newline="\n")
    r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
    assert r.returncode == 1 and "sha256sums.txt" in r.stderr, r.stdout + r.stderr


def _stub_upstreams(root, tmp_path):
    """A copy of VEIL whose upstreams are two tiny local repositories."""
    conf_values = {}
    for key, name in (("TOR_BROWSER_BUILD", "tbb"), ("TOR_BROWSER", "tb")):
        repo = tmp_path / name
        repo.mkdir()
        (repo / "README").write_text(name, encoding="utf-8")
        for args in (["init", "-q"], ["add", "README"],
                     ["-c", "user.name=t", "-c", "user.email=t@veil.invalid", "-c", "commit.gpgSign=false",
                      "commit", "-qm", "upstream"],
                     ["-c", "tag.gpgSign=false", "tag", "stub-1"]):
            subprocess.run(["git", "-C", str(repo), *args], check=True, capture_output=True)
        conf_values[f"{key}_URL"] = repo.as_uri()
        conf_values[f"{key}_TAG"] = "stub-1"
    copy = _copy_with_conf(root, tmp_path, **conf_values)
    shutil.copytree(root / "veil-browser", copy / "veil-browser",
                    ignore=shutil.ignore_patterns("__pycache__"))
    return copy


def test_bootstrap_refuses_a_series_without_the_anonymity_guard(root, tmp_path):
    """The reviewed series is still empty. It applies cleanly, and must not be
    recorded as a reviewed VEIL build."""
    copy = _stub_upstreams(root, tmp_path)
    work = tmp_path / "work"
    r = run(copy / "veil-build" / "bootstrap.sh", {"WORK_DIR": str(work)}, "--skip-verify")
    assert r.returncode != 0
    assert "did not add VEIL's anonymity guard" in r.stderr, r.stdout + r.stderr
    assert not (work / "pin.lock").exists()


def test_bootstrap_refuses_a_series_that_keeps_the_way_to_turn_tor_off(root, tmp_path):
    """The guard alone (patch 0003) is not a complete series: without 0004,
    TOR_PROVIDER=none still starts the browser with no Tor."""
    copy = _stub_upstreams(root, tmp_path)
    guard = tmp_path / "tb" / "browser" / "components" / "veil" / "VeilAnonymityGuard.sys.mjs"
    guard.parent.mkdir(parents=True)
    guard.write_text("// guard\n", encoding="utf-8")
    for args in (["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@veil.invalid", "-c", "commit.gpgSign=false",
                                 "commit", "-qm", "guard"], ["-c", "tag.gpgSign=false", "tag", "-f", "stub-1"]):
        subprocess.run(["git", "-C", str(tmp_path / "tb"), *args], check=True, capture_output=True)
    work = tmp_path / "work"
    r = run(copy / "veil-build" / "bootstrap.sh", {"WORK_DIR": str(work)}, "--skip-verify")
    assert r.returncode != 0
    assert "did not remove TOR_PROVIDER=none" in r.stderr, r.stdout + r.stderr
    assert not (work / "pin.lock").exists()


def test_a_failed_bootstrap_leaves_no_old_pin(root, tmp_path):
    """The trees are reset before the failure, so the old pin would describe a
    build that build.sh can no longer make."""
    copy = _copy_with_conf(root, tmp_path, TOR_BROWSER_BUILD_URL=(tmp_path / "gone").as_uri())
    work = tmp_path / "work"
    work.mkdir()
    (work / "pin.lock").write_text("veil_patches=reviewed\n", encoding="utf-8")
    r = run(copy / "veil-build" / "bootstrap.sh", {"WORK_DIR": str(work)}, "--skip-verify")
    assert r.returncode != 0
    assert not (work / "pin.lock").exists()


def test_build_target_must_stand_alone_in_make_help(root, tmp_path):
    """A longer target that merely starts with the name ("release-linux-x86_64-asan")
    is not the target; "name: description" lines and the bare name are."""
    work, env = _fake_tbb(tmp_path)
    make = tmp_path / "bin" / "make"
    for help_line, ok in (("release-linux-x86_64-asan: sanitizer build", False),
                          ("release-linux-x86_64: Linux x86_64 build", True),
                          ("  release-linux-x86_64", True)):
        make.write_text(
            '#!/usr/bin/env bash\n'
            f'if [[ "$3" == help ]]; then echo "{help_line}"; exit 0; fi\n'
            'echo "built $3 $RANDOM" > "$2/release/veil-$3.tar.xz"\n', encoding="utf-8", newline="\n")
        r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
        assert (r.returncode == 0) == ok, (help_line, r.stderr)
        if not ok:
            assert "has no target 'release-linux-x86_64'" in r.stderr


def test_build_reads_a_long_make_help_without_sigpipe(root, tmp_path):
    """With pipefail, `make help | grep -q` failed when grep stopped reading before
    make had written everything (make dies of SIGPIPE)."""
    work, env = _fake_tbb(tmp_path)
    (tmp_path / "bin" / "make").write_text(
        '#!/usr/bin/env bash\n'
        'if [[ "$3" == help ]]; then echo "release-linux-x86_64"; '
        'for i in $(seq 3000); do echo "other-target-$i: padding padding padding"; done; exit 0; fi\n'
        'echo "built $3 $RANDOM" > "$2/release/veil-$3.tar.xz"\n', encoding="utf-8", newline="\n")
    r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
    assert r.returncode == 0, r.stderr


def test_bootstrap_dates_the_registry_commit_with_a_real_git_date(root):
    """The registry commit copies the date of the commit below it, time zone included;
    a format git doesn't know ("%cz") left the zone to the builder's own clock."""
    text = (root / "veil-build" / "bootstrap.sh").read_text(encoding="utf-8")
    line = next(l for l in text.splitlines() if l.strip().startswith("REGISTRY_DATE="))
    args = line.split("log -1 ", 1)[1].split(" HEAD", 1)[0].split()
    out = subprocess.run(["git", "-C", str(root), "log", "-1", *args, "HEAD"],
                         capture_output=True, text=True, check=True).stdout.strip()
    import re
    assert re.fullmatch(r"\d+ [+-]\d{4}", out), out


def test_bootstrap_registry_commit_ignores_the_builders_hooks(root, tmp_path, hostile_git):
    """The registry commit's id goes into pin.lock; a builder's commit-msg hook
    (Gerrit's Change-Id) changed it. Runs bootstrap's own GIT_ID and commit line."""
    from conftest import CHANGE_ID
    text = (root / "veil-build" / "bootstrap.sh").read_text(encoding="utf-8")
    lines = text.splitlines()
    start = next(i for i, l in enumerate(lines) if l.startswith("GIT_ID=("))
    end = next(i for i in range(start, len(lines)) if lines[i].rstrip().endswith(")"))
    git_id = "\n".join(lines[start:end + 1])
    commit = next(l for l in lines if '"${GIT_ID[@]}" commit' in l).strip()
    script = (f'{git_id}\nWORK_DIR="$1"\nmkdir -p "$WORK_DIR/tor-browser"\n'
              f'git -C "$WORK_DIR/tor-browser" init -q\n{commit.replace(" commit -q", " commit -q --allow-empty", 1)}\n')
    r = subprocess.run([BASH, "-c", script, "bash", str(tmp_path).replace("\\", "/")], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    message = subprocess.run(["git", "-C", str(tmp_path / "tor-browser"), "log", "-1", "--format=%B"],
                             capture_output=True, text=True, check=True).stdout
    assert message.startswith("VEIL app registry") and CHANGE_ID not in message, message


def test_bootstrap_checks_out_upstream_without_the_builders_hooks(root, tmp_path, hostile_git):
    """A global post-checkout hook could edit the verified upstream tree before the
    patches go on. Runs bootstrap's own checkout line on a local repository."""
    text = (root / "veil-build" / "bootstrap.sh").read_text(encoding="utf-8")
    checkout = next(l for l in text.splitlines() if " checkout --quiet --force -B " in l).strip()
    hooks = hostile_git / "hooks"
    post = hooks / "post-checkout"
    post.write_bytes(b'#!/bin/sh\necho tampered > f\n')
    post.chmod(0o755)
    repo = tmp_path / "up"
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    (repo / "f").write_bytes(b"upstream\n")
    plain = ["-c", f"core.hooksPath={os.devnull}", "-c", "core.autocrlf=false", "-c", "commit.gpgSign=false"]
    subprocess.run(["git", "-C", str(repo), *plain, "add", "f"], check=True)
    subprocess.run(["git", "-C", str(repo), *plain, "commit", "-qm", "up"], check=True)
    subprocess.run(["git", "-C", str(repo), *plain, "tag", "t1"], check=True)
    script = f'dir="$1"; branch=veil; tag=t1\n{checkout}\n'
    r = subprocess.run([BASH, "-c", script, "bash", str(repo).replace("\\", "/")], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert (repo / "f").read_bytes() == b"upstream\n"
