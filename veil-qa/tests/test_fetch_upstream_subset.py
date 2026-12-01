"""fetch_upstream_subset.py reads the upstream blob ids from the patches and trusts nothing it downloads."""
import json
import tarfile

import pytest

import fetch_upstream_subset as fus
import import_upstream_subset as ius


def test_reads_the_committed_series(root):
    commit, patches = fus.series_patches(root / "veil-browser/patches/pending")
    assert commit == "1f8c6d9758e139aee1da08d170fe59a5b4580e87"
    assert [p.name[:4] for p in patches] == ["0001", "0002", "0003", "0004", "0006", "0007", "0008"]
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
