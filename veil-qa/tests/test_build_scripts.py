"""The build scripts refuse unsafe states instead of building from them."""
import os
import shutil
import subprocess

from _platform import BASH, PYTHON, tool_path


def run(script, env_extra=None, *args):
    env = {**os.environ, **(env_extra or {})}
    if "WORK_DIR" in env:
        env["WORK_DIR"] = tool_path(env["WORK_DIR"], "bash")
    return subprocess.run([BASH, tool_path(script), *args], capture_output=True, text=True, env=env)


def test_bash_is_not_the_wsl_shim():
    if os.name != "nt":
        return
    parts = {p.lower() for p in __import__("pathlib").PureWindowsPath(BASH).parts}
    assert not parts & {"system32", "sysnative", "windowsapps"}, BASH
    assert os.path.isfile(BASH)


def test_scripts_parse(root):
    for script in ("bootstrap.sh", "build.sh"):
        assert subprocess.run([BASH, "-n", tool_path(root / "veil-build" / script)]).returncode == 0


def _copy_with_conf(root, tmp_path, **values):
    copy = tmp_path / "veil"
    shutil.copytree(root / "veil-build", copy / "veil-build")
    conf = copy / "veil-build" / "veil.conf"
    lines = conf.read_text(encoding="utf-8").splitlines()
    for k, v in values.items():
        lines = [f"{k}={v}" if l.startswith(f"{k}=") else l for l in lines]
    conf.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="\n")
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
    assert "TOR_BROWSER_VERSION=16.0.3" in conf
    assert "TOR_BROWSER_ESR=153.8.0esr" in conf


def test_pin_is_confirmed_and_signed(root):
    import resolve_upstream as ru
    conf = ru.read_conf(root / "veil-build" / "veil.conf")
    assert conf["TOR_BROWSER_BUILD_TAG"] == "tbb-16.0.3-build1"
    assert conf["TOR_BROWSER_TAG"] == "tor-browser-153.8.0esr-16.0-1-build2"
    pats = ru.tag_patterns(conf["TOR_BROWSER_VERSION"], conf["TOR_BROWSER_ESR"])
    assert pats["TOR_BROWSER_TAG"].match(conf["TOR_BROWSER_TAG"])
    assert pats["TOR_BROWSER_BUILD_TAG"].match(conf["TOR_BROWSER_BUILD_TAG"])
    fprs = conf["UPSTREAM_SIGNER_FPRS"].strip('"').split()
    assert "B134686F5A2C8DCA475AB4034B60306A5EA28FAE" in fprs and "6621290E449B26AFB029C3BFF21A8411E6B9D00F" in fprs


def test_shipped_keys_cover_pinned_signers(root, tmp_path):
    if shutil.which("gpg") is None:
        import pytest; pytest.skip("needs gpg")
    import resolve_upstream as ru
    fprs = ru.read_conf(root / "veil-build" / "veil.conf")["UPSTREAM_SIGNER_FPRS"].strip('"').split()
    env = {**os.environ, "GNUPGHOME": tool_path(tmp_path, "gpg")}
    os.chmod(tmp_path, 0o700)
    out = subprocess.run(["gpg", "--batch", "--with-colons", "--show-keys", *(tool_path(k, "gpg") for k in (root / "veil-build" / "keys").glob("*.gpg"))],
                         capture_output=True, text=True, env=env).stdout
    shipped = {l.split(":")[9] for l in out.splitlines() if l.startswith("fpr:")}
    assert set(fprs) <= shipped


def _fake_tbb(tmp_path, produce=True):
    """A work dir after bootstrap, with a tor-browser-build whose make only publishes files."""
    work = tmp_path / "work"
    tbb = work / "tor-browser-build"
    tbb.mkdir(parents=True)
    (work / "pin.lock").write_text("tor_browser_version=16.0.3\n", encoding="utf-8", newline="\n")
    (tbb / "Makefile").write_text("torbrowser-release-linux-x86_64: submodule-update\n\t$(rbm) build release\n",
                                  encoding="utf-8", newline="\n")
    stale = tbb / "torbrowser" / "release" / "unsigned" / "16.0.2-build1" / "old.tar.xz"
    stale.parent.mkdir(parents=True)
    stale.write_bytes(b"from an earlier build")
    bindir = tmp_path / "bin"
    bindir.mkdir()
    # Like rbm: files come from its cache with their old timestamps, in
    # subfolders that reuse names.
    body = ('d="$2/torbrowser/release/unsigned/16.0.3-build1"\n'
            'mkdir -p "$d/artifacts/a" "$d/artifacts/b"\n'
            'echo browser > "$d/veil-$3.tar.xz"\n'
            'echo a > "$d/artifacts/a/sha256sums-unsigned-build.txt"\n'
            'echo b > "$d/artifacts/b/sha256sums-unsigned-build.txt"\n'
            'touch -d 2020-01-01 "$d/veil-$3.tar.xz" "$d"/artifacts/*/*\n'
            if produce else 'mkdir -p "$2/torbrowser/release"\n')
    (bindir / "make").write_text("#!/usr/bin/env bash\nset -e\n" + body, encoding="utf-8", newline="\n")
    (bindir / "make").chmod(0o755)
    env = {"WORK_DIR": tool_path(str(work), "bash"),
           "PATH": tool_path(str(bindir), "bash") + os.pathsep + os.environ["PATH"]}
    return work, env


def test_build_collects_this_builds_whole_publish_tree(root, tmp_path):
    work, env = _fake_tbb(tmp_path)
    out = work / "out" / "release" / "linux-x86_64"
    out.mkdir(parents=True)
    (out / "left-over-from-last-run").write_bytes(b"x")
    r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
    assert r.returncode == 0, r.stderr
    got = sorted(p.relative_to(out).as_posix() for p in out.rglob("*") if p.is_file())
    pub = "unsigned/16.0.3-build1/"
    artifacts = [pub + "artifacts/a/sha256sums-unsigned-build.txt",
                 pub + "artifacts/b/sha256sums-unsigned-build.txt",
                 pub + "veil-torbrowser-release-linux-x86_64.tar.xz"]
    assert got == ["pin.lock", "sha256sums.txt", *artifacts]
    sums = (out / "sha256sums.txt").read_text(encoding="utf-8").splitlines()
    names = [l.split(maxsplit=1)[1].lstrip("*") for l in sums]   # "*" = binary mode on some hosts
    assert names == artifacts, "every artifact, sorted, by relative path"
    import compare_builds
    assert compare_builds.compare(out, out)["identical"]


def test_build_refuses_a_target_tor_browser_build_does_not_have(root, tmp_path):
    _, env = _fake_tbb(tmp_path)
    r = run(root / "veil-build" / "build.sh", env, "linux-riscv64")
    assert r.returncode == 1 and "no target 'torbrowser-release-linux-riscv64'" in r.stderr


def test_build_fails_when_nothing_was_built(root, tmp_path):
    _, env = _fake_tbb(tmp_path, produce=False)
    r = run(root / "veil-build" / "build.sh", env, "linux-x86_64")
    assert r.returncode == 1 and "produced no files" in r.stderr


def test_bootstrap_keeps_rbm_caches_but_cleans_the_rest(root, tmp_path):
    script = (root / "veil-build" / "bootstrap.sh").read_text(encoding="utf-8")
    assert "TBB_CACHES=(/out /git_clones /hg_clones /gclient)" in script
    assert '"$VEIL_BUILD_BRANCH" "${TBB_CACHES[@]}"' in script
    # The same clean bootstrap runs, on a tree shaped like tor-browser-build.
    repo = tmp_path / "tbb"
    g = ["git", "-C", str(repo), "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgSign=false"]
    subprocess.run(["git", "init", "-q", str(repo)], check=True)
    (repo / ".gitignore").write_text("/out\n/tmp\n/torbrowser\n", encoding="utf-8", newline="\n")
    subprocess.run(g + ["add", "-A"], check=True)
    subprocess.run(g + ["commit", "-q", "-m", "base"], check=True)
    for rel in ("out/gcc/gcc-abc.tar.zst", "tmp/x", "torbrowser/release/old.tar.xz", "stray.txt"):
        (repo / rel).parent.mkdir(parents=True, exist_ok=True)
        (repo / rel).write_bytes(b"x")
    keep = ["/out", "/git_clones", "/hg_clones", "/gclient"]
    excludes = [a for k in keep for a in ("-e", k)]
    subprocess.run(["git", "-C", str(repo), "clean", "--quiet", "-fdx", *excludes], check=True)
    assert (repo / "out/gcc/gcc-abc.tar.zst").exists()
    assert not (repo / "tmp").exists() and not (repo / "torbrowser").exists() and not (repo / "stray.txt").exists()
