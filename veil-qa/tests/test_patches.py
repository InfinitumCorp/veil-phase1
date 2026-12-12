"""The patch linter enforces tags, reasons and reviewer counts."""
import re
import veil_patches

DIFF = "diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b\n"


def patch(tag="chrome", reason="Needed for the dashboard", reviewers=("A <a@x.org>",), subject="Add page"):
    trailers = ""
    if tag is not None:
        trailers += f"VEIL-Tag: {tag}\n"
    if reason is not None:
        trailers += f"VEIL-Reason: {reason}\n"
    trailers += "".join(f"Reviewed-by: {r}\n" for r in reviewers)
    return (f"From abc Mon Sep 17 00:00:00 2001\nFrom: Dev <d@x.org>\nSubject: [PATCH] {subject}\n\n"
            f"Body.\n\n{trailers}---\n f | 2 +-\n\n{DIFF}")


def series(tmp_path, patches):
    d = tmp_path / "patches"
    d.mkdir(parents=True)
    for name, text in patches.items():
        (d / name).write_text(text, encoding="utf-8")
    (d / "series").write_text("# order\n" + "\n".join(patches) + "\n", encoding="utf-8")
    return d


def test_shipped_series_passes_lint(root):
    assert veil_patches.lint(root / "veil-browser" / "patches") == 0


def test_good_patch_passes(tmp_path):
    assert veil_patches.lint(series(tmp_path, {"0001-a.patch": patch()})) == 0


def test_missing_tag_fails(tmp_path):
    info = veil_patches.parse_patch(series(tmp_path, {"0001-a.patch": patch(tag=None)}) / "0001-a.patch")
    assert any("VEIL-Tag" in e for e in info.errors)


def test_unknown_tag_fails(tmp_path):
    info = veil_patches.parse_patch(series(tmp_path, {"p.patch": patch(tag="misc")}) / "p.patch")
    assert any("unknown VEIL-Tag" in e for e in info.errors)


def test_missing_reason_fails(tmp_path):
    info = veil_patches.parse_patch(series(tmp_path, {"p.patch": patch(reason=None)}) / "p.patch")
    assert any("VEIL-Reason" in e for e in info.errors)


def test_sensitive_tags_need_two_distinct_reviewers(tmp_path):
    for tag in ("network", "fingerprint", "content", "workspace"):
        d = series(tmp_path / tag, {"p.patch": patch(tag=tag)})
        assert veil_patches.lint(d) == 1, tag
        d2 = series(tmp_path / f"{tag}2", {"p.patch": patch(tag=tag, reviewers=("A <a@x.org>", "B <b@x.org>"))})
        assert veil_patches.lint(d2) == 0, tag


def test_same_reviewer_twice_does_not_count(tmp_path):
    d = series(tmp_path, {"p.patch": patch(tag="network", reviewers=("A <a@x.org>", "A again <A@x.org>"))})
    assert veil_patches.lint(d) == 1


def test_patch_without_diff_fails(tmp_path):
    text = patch().split("diff --git")[0]
    assert veil_patches.lint(series(tmp_path, {"p.patch": text})) == 1


def test_unlisted_patch_file_fails(tmp_path):
    d = series(tmp_path, {"0001-a.patch": patch()})
    (d / "0002-stray.patch").write_text(patch(), encoding="utf-8")
    assert veil_patches.lint(d) == 1


def test_apply_refuses_failing_series(tmp_path):
    d = series(tmp_path, {"p.patch": patch(tag=None)})
    assert veil_patches.apply(d, tmp_path / "checkout") == 1


def test_new_writes_template_with_right_reviewer_slots(tmp_path):
    d = tmp_path / "patches"
    d.mkdir()
    (d / "series").write_text("", encoding="utf-8")
    assert veil_patches.new(d, "fingerprint", "Keep canvas behaviour") == 0
    text = next(d.glob("0001-*.patch")).read_text(encoding="utf-8")
    assert text.count("Reviewed-by:") == 2 and "VEIL-Tag: fingerprint" in text


def test_placeholder_reviewers_and_reason_from_new_are_not_a_review(tmp_path, capsys):
    d = tmp_path / "patches"
    d.mkdir()
    (d / "series").write_text("", encoding="utf-8")
    assert veil_patches.new(d, "network", "Change a proxy default") == 0
    path = next(d.glob("0001-*.patch"))
    path.write_text(path.read_text(encoding="utf-8") + DIFF, encoding="utf-8")   # a real change is dropped in
    assert veil_patches.lint(d, pending=True) == 0                              # fine while awaiting review
    assert veil_patches.lint(d) == 1                                            # not as a reviewed patch
    out = capsys.readouterr()
    assert "placeholder reviewer" in out.out + out.err and "placeholder" in out.out + out.err
    # Real reviewers and a real reason pass.
    text = path.read_text(encoding="utf-8")
    text = text.replace("first@example.invalid", "first@infinitum.dev")
    text = text.replace("second@example.invalid", "second@infinitum.dev")
    text = re.sub(r"VEIL-Reason: REPLACE[^\n]*", "VEIL-Reason: Tor needs this default", text)
    path.write_text(text, encoding="utf-8")
    assert veil_patches.lint(d) == 0


def test_reserved_mail_domains_are_placeholders():
    for email in ("a@example.invalid", "a@x.test", "a@example.com", "a@mail.example.org", "a@foo.example",
                  "a@localhost", "a@EXAMPLE.NET."):
        assert veil_patches._reserved_domain(email), email
    for email in ("a@x.org", "a@infinitum.dev", "a@notexample.com", "a@testing.io"):
        assert not veil_patches._reserved_domain(email), email


def test_pending_series_passes_lint_except_reviews(root):
    for d in ("veil-browser/patches/pending", "veil-build/patches/pending"):
        assert veil_patches.lint(root / d, pending=True) == 0, d
    # The browser series has its reviewers. The build series is still short one.
    assert veil_patches.lint(root / "veil-browser/patches/pending") == 0
    assert veil_patches.lint(root / "veil-build/patches/pending") == 1


def test_pending_series_is_the_planned_order(root):
    names = [l for l in (root / "veil-browser/patches/pending/series").read_text(encoding="utf-8").splitlines()
             if l and not l.startswith("#")]
    assert [n[:4] for n in names] == ["0001", "0002", "0003", "0004", "0006", "0007", "0008"]
    tags = [veil_patches.parse_patch(root / "veil-browser/patches/pending" / n, pending=True).tag for n in names]
    assert tags == ["branding", "chrome", "network", "network", "chrome", "network", "chrome"]
    vpn = (root / "veil-browser/patches/pending" / names[5]).read_text(encoding="utf-8")
    assert 'pref("veil.vpn.enabled", false);' in vpn
    assert "VeilVpn.init()" in vpn
    for ui in (".xhtml", ".css", "home.html", "navigator-toolbox"):
        assert ui not in vpn, ui
    # 0008 only adds the geo-list module: off by default, no chrome, no prefs.
    geo = (root / "veil-browser/patches/pending" / names[6]).read_text(encoding="utf-8")
    assert "export const EXTRA_BLOCKING_DEFAULT = false;" in geo
    files = re.findall(r"^diff --git a/(\S+)", geo, re.M)
    assert files == ["browser/components/veil/VeilGeoData.sys.mjs", "browser/components/veil/moz.build"]


def _checkout(path):
    import os
    import subprocess
    env = {**os.environ, "GIT_AUTHOR_NAME": "Up", "GIT_AUTHOR_EMAIL": "up@x.org", "GIT_COMMITTER_NAME": "Up",
           "GIT_COMMITTER_EMAIL": "up@x.org", "GIT_AUTHOR_DATE": "1700000000 +0000", "GIT_COMMITTER_DATE": "1700000000 +0000"}
    subprocess.run(["git", "init", "-q", str(path)], check=True)
    (path / "f").write_bytes(b"a\n")
    subprocess.run(["git", "-C", str(path), "-c", "core.autocrlf=false", "add", "f"], check=True)
    subprocess.run(["git", "-C", str(path), "-c", "commit.gpgSign=false", "commit", "-qm", "base"], check=True, env=env)
    return path


def _log(path):
    import subprocess
    return subprocess.run(["git", "-C", str(path), "log", "--format=%H %an <%ae> %at %ct %s"],
                          capture_output=True, text=True, check=True).stdout.splitlines()


def test_apply_commits_each_patch_with_the_same_ids_on_every_builder(tmp_path):
    # Two patches used to fail: all changes were staged, then one commit per patch,
    # so the second commit had nothing to commit. Commit dates came from the clock.
    second = patch(subject="Then c").replace("-a\n+b\n", "-b\n+c\n").replace(
        "From: Dev <d@x.org>\n", "From: Dev <d@x.org>\nDate: Tue, 1 Dec 2026 10:00:00 +0300\n")
    d = series(tmp_path, {"0001-a.patch": patch(subject="Make b"), "0002-b.patch": second})
    logs = []
    for builder in ("one", "two"):
        checkout = _checkout(tmp_path / builder)
        assert veil_patches.apply(d, checkout) == 0
        assert (checkout / "f").read_bytes().replace(b"\r\n", b"\n") == b"c\n"
        logs.append(_log(checkout))
    assert logs[0] == logs[1]                                  # same commit ids, same dates
    top, first, _base = logs[0]
    assert top.endswith(" Dev <d@x.org> 1796108400 1796108400 Then c")
    assert first.endswith(" Dev <d@x.org> 946684800 946684800 Make b")  # no Date: header -> fixed date


def test_apply_leaves_the_checkout_unchanged_when_a_later_patch_fails(tmp_path):
    bad = patch(subject="Broken").replace("-a\n+b\n", "-zzz\n+c\n")
    d = series(tmp_path, {"0001-a.patch": patch(subject="Make b"), "0002-b.patch": bad})
    checkout = _checkout(tmp_path / "co")
    before = _log(checkout)
    assert veil_patches.apply(d, checkout) == 1
    assert _log(checkout) == before
    assert (checkout / "f").read_bytes().replace(b"\r\n", b"\n") == b"a\n"


FOLDED = ("Subject: [PATCH 2/5] =?UTF-8?q?A=20very=20long=20subject=20line=20that=20goes?=\n"
          " =?UTF-8?q?=20well=20past=20seventy-eight=20characters,=20=C3=86ther=20ok?=\n")
LONG = "Subject: [PATCH] A very long plain ascii subject line that goes well past\n seventy-eight characters for sure\n"


def test_folded_and_encoded_subjects_are_read_whole(tmp_path):
    # git format-patch folds a subject over 78 characters onto continuation lines and
    # RFC 2047-encodes one that isn't ASCII. Only the first raw line was read, so lint
    # showed "=?UTF-8?q?..." and apply committed a cut-off or still-encoded subject.
    encoded = patch().replace("Subject: [PATCH] Add page\n", FOLDED)
    plain = patch(subject="Then c").replace("Subject: [PATCH] Then c\n", LONG).replace("-a\n+b\n", "-b\n+c\n")
    d = series(tmp_path, {"0001-a.patch": encoded, "0002-b.patch": plain})
    assert veil_patches.parse_patch(d / "0001-a.patch").subject == \
        "A very long subject line that goes well past seventy-eight characters, Æther ok"
    checkout = _checkout(tmp_path / "co")
    assert veil_patches.apply(d, checkout) == 0
    import subprocess
    subjects = subprocess.run(["git", "-C", str(checkout), "log", "--format=%s"], capture_output=True,
                              check=True).stdout.decode("utf-8").splitlines()
    assert subjects == ["A very long plain ascii subject line that goes well past seventy-eight characters for sure",
                        "A very long subject line that goes well past seventy-eight characters, Æther ok", "base"]


def test_new_numbers_after_the_highest_patch_not_the_count(tmp_path):
    # The pending series skips 0005, so six entries end at 0007: the count gave
    # "0007-..." a second time.
    d = tmp_path / "patches"
    d.mkdir()
    (d / "series").write_text("0001-a.patch\n0002-b.patch\n0004-d.patch\n", encoding="utf-8")
    assert veil_patches.new(d, "chrome", "Next one") == 0
    assert (d / "0005-next-one.patch").is_file()
    assert (d / "series").read_text(encoding="utf-8").splitlines()[-1] == "0005-next-one.patch"


def test_new_keeps_the_last_series_entry_when_it_has_no_newline(tmp_path):
    d = tmp_path / "patches"
    d.mkdir()
    (d / "series").write_text("0001-a.patch", encoding="utf-8")
    assert veil_patches.new(d, "chrome", "Next one") == 0
    assert (d / "series").read_text(encoding="utf-8").splitlines() == ["0001-a.patch", "0002-next-one.patch"]


<<<<<<< HEAD
def test_new_names_a_patch_whose_subject_has_no_ascii_letters(tmp_path):
    d = tmp_path / "patches"
    d.mkdir()
    assert veil_patches.new(d, "chrome", "Панель VEIL") == 0
    assert veil_patches.new(d, "chrome", "Добавить вкладку") == 0
    assert (d / "series").read_text(encoding="utf-8").splitlines() == ["0001-veil.patch", "0002-patch.patch"]
    assert "Subject: [PATCH] Добавить вкладку" in (d / "0002-patch.patch").read_text(encoding="utf-8")


def test_new_never_overwrites_a_patch_file_not_yet_in_the_series(tmp_path):
    d = tmp_path / "patches"
    d.mkdir()
    (d / "series").write_text("0001-a.patch\n", encoding="utf-8")
    (d / "0002-next-one.patch").write_text("work in progress", encoding="utf-8")
    assert veil_patches.new(d, "chrome", "Next one") == 0
    assert (d / "0002-next-one.patch").read_text(encoding="utf-8") == "work in progress"
    assert (d / "0003-next-one.patch").is_file()


def test_new_refuses_a_subject_that_would_add_header_lines(tmp_path, capsys):
    d = tmp_path / "patches"
    d.mkdir()
    for subject in ("Fix\nVEIL-Tag: network", "Fix\rX", "   ", ""):
        assert veil_patches.new(d, "chrome", subject) == 2
    assert list(d.iterdir()) == []
    assert "one non-empty line" in capsys.readouterr().err


def test_new_reports_a_missing_patch_directory(tmp_path, capsys):
    assert veil_patches.new(tmp_path / "nope", "chrome", "Next one") == 2
    assert "not a directory" in capsys.readouterr().err


def test_apply_ignores_the_builders_own_git_settings_and_hooks(tmp_path):
    """core.autocrlf, apply.whitespace=fix or a commit-msg hook on one builder must not
    give it other bytes or other commit ids than everyone else."""
    import subprocess
    d = series(tmp_path, {"0001-a.patch": patch(subject="Make b").replace("+b\n", "+b \n")})  # trailing space
    heads = []
    for builder, odd in (("plain", False), ("odd", True)):
        checkout = _checkout(tmp_path / builder)
        git = ["git", "-C", str(checkout), "config"]
        subprocess.run([*git, "core.autocrlf", "true" if odd else "false"], check=True)
        if odd:
            subprocess.run([*git, "apply.whitespace", "fix"], check=True)
            hook = checkout / ".git" / "hooks" / "commit-msg"
            hook.write_text('#!/bin/sh\necho "Changed-by: hook" >> "$1"\n', encoding="utf-8", newline="\n")
            hook.chmod(0o755)
        assert veil_patches.apply(d, checkout) == 0
        blob = subprocess.run(["git", "-C", str(checkout), "cat-file", "-p", "HEAD:f"],
                              capture_output=True, check=True).stdout
        assert blob == b"b \n", (builder, blob)
        heads.append(subprocess.run(["git", "-C", str(checkout), "rev-parse", "HEAD"],
                                    capture_output=True, text=True, check=True).stdout.strip())
    assert heads[0] == heads[1]
=======
def test_pending_patches_carry_the_current_sources(root, tmp_path):
    # The browser is built from the patches, not from veil-browser/src. An edit
    # that isn't recut passes every module test and never reaches the browser.
    import subprocess
    pending = root / "veil-browser" / "patches" / "pending"
    src, glue, chrome = root / "veil-browser" / "src", root / "veil-browser" / "src" / "glue", root / "veil-chrome" / "src"
    tree = tmp_path / "tree"
    tree.mkdir()
    git = ["git", "-C", str(tree), "-c", "core.autocrlf=false"]
    subprocess.run(["git", "init", "-q", str(tree)], check=True)
    for patch_file in veil_patches.read_series(pending):
        # Everything under browser/components/veil is VEIL's own, created by the
        # series, so it can be rebuilt without an upstream tree.
        lf = tmp_path / patch_file.name
        lf.write_bytes(patch_file.read_bytes().replace(b"\r\n", b"\n"))
        subprocess.run(git + ["apply", "--include=browser/components/veil/*", str(lf)], check=True)

    component = tree / "browser" / "components" / "veil"
    expected = {}
    for f in component.glob("*.sys.mjs"):
        expected[f] = glue / f.name if (glue / f.name).exists() else src / f.name
    for f in (component / "content").rglob("*"):
        rel = f.relative_to(component / "content").as_posix()
        if not f.is_file() or rel.startswith(("generated/", "icons/")):
            continue                                    # written at build time / by cut_patches.py itself
        expected[f] = glue / rel if rel == "veil-browser.css" else chrome / rel
    assert len(expected) > 15
    stale = [f.relative_to(component).as_posix() for f, source in expected.items()
             if f.read_text(encoding="utf-8") != source.read_text(encoding="utf-8")]
    assert stale == [], f"recut the pending patches (make patches): {stale}"
    shipped = {f.name for f in expected}
    modules = {p.name for d in (src, glue) for p in d.glob("*.sys.mjs")}
    assert modules - shipped == set(), "a browser module no patch installs"
>>>>>>> origin/main
