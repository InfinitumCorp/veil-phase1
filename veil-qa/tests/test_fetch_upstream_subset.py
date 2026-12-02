"""fetch_upstream_subset.py reads the upstream blob ids from the patches and trusts nothing it downloads."""
import json
import tarfile

import pytest

import fetch_upstream_subset as fus
import import_upstream_subset as ius


def test_reads_the_committed_series(root):
    commit, patches = fus.series_patches(root / "veil-browser/patches/pending")
    assert commit == "a78fdb0765d143721ca0a9587ae738c0f9694df2"
    assert [p.name[:4] for p in patches] == ["0001", "0002", "0003", "0004", "0006", "0007", "0008", "0009", "0010", "0011"]
    files = fus.upstream_files(patches)
    paths = [f["path"] for f in files]
    assert "browser/components/BrowserGlue.sys.mjs" in paths
    assert "browser/app/profile/000-tor-browser.js" in paths
    assert not [p for p in paths if p.startswith("browser/components/veil/")], "VEIL's own files are not upstream"
    assert all(len(f["id"]) == 40 and f["id"] != "0" * 40 for f in files)
    assert len(paths) == len(set(paths))


def test_first_preimage_wins(tmp_path):
    a = "a" * 40
    p1 = tmp_path / "0001.patch"
    p1.write_text(f"diff --git a/x/f.js b/x/f.js\nindex {a}..{'b' * 40} 100644\n", encoding="utf-8", newline="\n")
    p2 = tmp_path / "0002.patch"
    p2.write_text(f"diff --git a/x/f.js b/x/f.js\nindex {'b' * 40}..{'c' * 40} 100644\n"
                  f"diff --git a/x/new.js b/x/new.js\nnew file mode 100644\nindex {'0' * 40}..{'d' * 40}\n",
                  encoding="utf-8", newline="\n")
    assert fus.upstream_files([p1, p2]) == [{"path": "x/f.js", "id": a, "mode": "100644"}]


def test_builds_a_tar_the_importer_accepts(tmp_path):
    blobs = {b"one\n": "a/one.txt", b"two\n": "b/two.txt"}
    files = sorted(({"path": p, "id": fus.git_blob_id(b), "mode": "100644"} for b, p in blobs.items()),
                   key=lambda f: f["path"])
    by_id = {fus.git_blob_id(b): b for b in blobs}
    out = tmp_path / "subset.tar"
    assert fus.build_subset(out, "c" * 40, "tag-1", files, fetch=by_id.__getitem__) == 2
    with tarfile.open(out) as tar:
        manifest = json.loads(tar.extractfile("MANIFEST.json").read())
    assert manifest["files"] == files and manifest["commit"] == "c" * 40
    assert ius.import_subset(out, tmp_path / "work") == "c" * 40
    assert (tmp_path / "work" / "a" / "one.txt").read_bytes() == b"one\n"


def test_refuses_a_blob_that_does_not_match_its_id(tmp_path):
    files = [{"path": "a.txt", "id": fus.git_blob_id(b"good\n"), "mode": "100644"}]
    out = tmp_path / "subset.tar"
    with pytest.raises(fus.FetchError, match="expected"):
        fus.build_subset(out, "c" * 40, "t", files, fetch=lambda _id: b"evil\n")
    assert not out.exists() and not list(tmp_path.glob("*.part"))


def _tagged_repo(tmp_path, files):
    import subprocess
    work = tmp_path / "up"
    g = ["git", "-C", str(work), "-c", "user.name=Up", "-c", "user.email=up@example.test",
         "-c", "commit.gpgSign=false", "-c", "tag.gpgSign=false"]
    subprocess.run(["git", "init", "-q", str(work)], check=True)
    for rel, body in files.items():
        (work / rel).parent.mkdir(parents=True, exist_ok=True)
        (work / rel).write_bytes(body)
    subprocess.run(g + ["add", "-A"], check=True)
    subprocess.run(g + ["commit", "-q", "-m", "base"], check=True)
    subprocess.run(g + ["tag", "-a", "-m", "t", "tb-new"], check=True)
    return work


def test_rebase_takes_blob_ids_from_the_newer_tag(tmp_path):
    work = _tagged_repo(tmp_path, {"browser/a.js": b"new a\n", "b/c.txt": b"c\n"})
    old = [{"path": "b/c.txt", "id": "1" * 40, "mode": "100644"},
           {"path": "browser/a.js", "id": "2" * 40, "mode": "100644"}]
    commit, files = fus.rebase_files(old, work, "tb-new")
    assert len(commit) == 40
    assert files == [{"path": "b/c.txt", "id": fus.git_blob_id(b"c\n"), "mode": "100644"},
                     {"path": "browser/a.js", "id": fus.git_blob_id(b"new a\n"), "mode": "100644"}]


def test_rebase_refuses_a_file_the_newer_tag_dropped(tmp_path):
    work = _tagged_repo(tmp_path, {"browser/a.js": b"a\n"})
    with pytest.raises(fus.FetchError, match="gone.js is not a file"):
        fus.rebase_files([{"path": "browser/gone.js", "id": "1" * 40, "mode": "100644"}], work, "tb-new")
    with pytest.raises(fus.FetchError):
        fus.rebase_files([], work, "no-such-tag")
