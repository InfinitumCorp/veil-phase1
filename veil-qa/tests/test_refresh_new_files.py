"""refresh_new_files rewrites a whole-file hunk the way git itself writes it."""
import hashlib
import subprocess

import refresh_new_files as r

HEAD = ("diff --git a/x.txt b/x.txt\nnew file mode 100644\nindex 0000000..1111111\n"
        "--- /dev/null\n+++ b/x.txt\n")
FOOTER = "-- \n2.43.0\n\n"


def section(lines):
    return HEAD + f"@@ -0,0 +1,{len(lines)} @@\n" + "".join(f"+{l}\n" for l in lines)


def git_blob(body):
    return hashlib.sha1(b"blob %d\0" % len(body) + body).hexdigest()


def test_one_line_file_has_gits_short_range():
    out = r.rewrite(section(["a", "b"]), b"only\n")
    assert "@@ -0,0 +1 @@\n+only\n" in out
    assert r.added_lines(out) == 1


def test_many_lines_keep_the_count_and_the_blob_id():
    out = r.rewrite(section(["a"]), b"a\nb\nc\n")
    assert "@@ -0,0 +1,3 @@\n+a\n+b\n+c\n" in out
    blob = git_blob(b"a\nb\nc\n")
    assert f"index 0000000..{blob[:7]}\n" in out


def test_missing_final_newline_is_marked():
    out = r.rewrite(section(["a"]), b"a\nb")
    assert out.endswith("+a\n+b\n\\ No newline at end of file\n")


def test_patch_footer_stays_at_the_end():
    out = r.rewrite(section(["a"]) + FOOTER, b"new\nlines\n")
    assert out.endswith("+new\n+lines\n" + FOOTER)


def test_restat_updates_the_file_row_and_the_total():
    msg = "Subject\n---\n x.txt | 2 ++\n y.txt | 5 +++++\n 2 files changed, 7 insertions(+)\n"
    out = r.restat(msg, "x.txt", 2, 4)
    assert " x.txt | 4 ++\n" in out and " y.txt | 5 +++++\n" in out
    assert "9 insertions(+)" in out


def test_rewritten_hunk_applies_with_git(tmp_path):
    for body in (b"one\n", b"a\nb\n", b"no newline"):
        repo = tmp_path / git_blob(body)[:8]
        repo.mkdir()
        subprocess.run(["git", "-c", "init.defaultBranch=main", "init", "-q"], cwd=repo, check=True)
        (repo / "p.diff").write_text(r.rewrite(section(["old"]), body), encoding="utf-8", newline="\n")
        subprocess.run(["git", "-c", "core.autocrlf=false", "apply", "p.diff"], cwd=repo, check=True)
        assert (repo / "x.txt").read_bytes() == body
