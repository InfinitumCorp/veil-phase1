"""Gate 1: two builders must agree byte for byte."""
import hashlib

import compare_builds

PIN = "tor_browser_version=16.0\ntor_browser_commit=abc123\n"
H1, H2 = "a" * 64, "b" * 64


def builder(tmp_path, name, sums, pin=PIN):
    d = tmp_path / name
    d.mkdir()
    (d / "pin.lock").write_text(pin, encoding="utf-8")
    (d / "sha256sums.txt").write_text("".join(f"{h}  {n}\n" for n, h in sums.items()), encoding="utf-8")
    return d


def test_identical_builds_pass(tmp_path):
    a = builder(tmp_path, "a", {"veil-linux.tar.xz": H1, "veil.mar": H2})
    b = builder(tmp_path, "b", {"veil.mar": H2, "veil-linux.tar.xz": H1})
    assert compare_builds.compare(a, b)["identical"]
    assert compare_builds.main([str(a), str(b)]) == 0


def test_one_byte_difference_fails(tmp_path):
    a = builder(tmp_path, "a", {"veil-linux.tar.xz": H1})
    b = builder(tmp_path, "b", {"veil-linux.tar.xz": H2})
    report = compare_builds.compare(a, b)
    assert not report["identical"] and report["differ"] == ["veil-linux.tar.xz"]
    assert compare_builds.main([str(a), str(b)]) == 1


def test_missing_artifact_fails(tmp_path):
    a = builder(tmp_path, "a", {"x.tar.xz": H1, "y.mar": H2})
    b = builder(tmp_path, "b", {"x.tar.xz": H1})
    assert compare_builds.compare(a, b)["only_a"] == ["y.mar"]


def test_different_upstream_pin_fails(tmp_path):
    a = builder(tmp_path, "a", {"x": H1})
    b = builder(tmp_path, "b", {"x": H1}, pin=PIN.replace("abc123", "def456"))
    report = compare_builds.compare(a, b)
    assert not report["identical"] and "tor_browser_commit" in report["pin_mismatch"]


def test_empty_build_is_not_reproducible(tmp_path):
    a = builder(tmp_path, "a", {})
    b = builder(tmp_path, "b", {})
    assert not compare_builds.compare(a, b)["identical"]


def test_malformed_sums_is_bad_input(tmp_path):
    a = builder(tmp_path, "a", {"x": H1})
    b = builder(tmp_path, "b", {"x": H1})
    (b / "sha256sums.txt").write_text("not-a-hash  x\n", encoding="utf-8")
    assert compare_builds.main([str(a), str(b)]) == 2


def test_empty_pins_are_bad_input(tmp_path):
    # Two empty pin.lock files "match", but prove nothing about the source.
    a = builder(tmp_path, "a", {"x": H1}, pin="\n")
    b = builder(tmp_path, "b", {"x": H1}, pin="\n")
    assert compare_builds.main([str(a), str(b)]) == 2


def test_non_hex_digest_is_bad_input(tmp_path):
    a = builder(tmp_path, "a", {"x": "z" * 64})
    b = builder(tmp_path, "b", {"x": "z" * 64})
    assert compare_builds.main([str(a), str(b)]) == 2


def test_duplicate_pin_is_bad_input(tmp_path):
    # The later value would hide the earlier one: A pins abc123 *and* def456.
    a = builder(tmp_path, "a", {"x": H1}, pin=PIN + "tor_browser_commit=def456\n")
    b = builder(tmp_path, "b", {"x": H1}, pin=PIN.replace("abc123", "def456"))
    assert compare_builds.main([str(a), str(b)]) == 2


def test_empty_pin_value_is_bad_input(tmp_path):
    # A commit pin that bootstrap.sh failed to fill is empty on both builders:
    # equal, but it says nothing about which commit was built.
    pin = PIN.replace("abc123", "")
    a = builder(tmp_path, "a", {"x": H1}, pin=pin)
    b = builder(tmp_path, "b", {"x": H1}, pin=pin)
    assert compare_builds.main([str(a), str(b)]) == 2


<<<<<<< HEAD
def test_a_directory_compared_with_itself_is_bad_input(tmp_path):
    a = builder(tmp_path, "a", {"x": H1})
    assert compare_builds.main([str(a), str(a)]) == 2
    assert compare_builds.main([str(a), str(tmp_path / "a" / ".." / "a")]) == 2


def test_an_artifact_that_does_not_match_its_own_sums_fails(tmp_path):
    import hashlib
    good = hashlib.sha256(b"veil").hexdigest()
    a = builder(tmp_path, "a", {"veil.tar.xz": good})
    b = builder(tmp_path, "b", {"veil.tar.xz": good})
    (a / "veil.tar.xz").write_bytes(b"veil")                    # present and as summed: fine
    assert compare_builds.compare(a, b)["identical"]
    (b / "veil.tar.xz").write_bytes(b"tampered")                # present and not as summed
    report = compare_builds.compare(a, b)
    assert not report["identical"] and report["stale_b"] == ["veil.tar.xz"]
    assert compare_builds.main([str(a), str(b)]) == 1


def test_builds_from_unverified_upstream_do_not_pass_gate_1(tmp_path):
    pin = PIN + "upstream_verified=no\n"
    a = builder(tmp_path, "a", {"x": H1}, pin=pin)
    b = builder(tmp_path, "b", {"x": H1}, pin=pin)
    report = compare_builds.compare(a, b)
    assert not report["identical"] and report["unverified"] == ["a", "b"]
    c = builder(tmp_path, "c", {"x": H1}, pin=PIN + "upstream_verified=yes\n")
    d = builder(tmp_path, "d", {"x": H1}, pin=PIN + "upstream_verified=yes\n")
    assert compare_builds.compare(c, d)["identical"]
=======
def test_an_artifact_changed_after_hashing_fails(tmp_path):
    # The two sum files agree, but one builder's file is no longer the one hashed.
    good = hashlib.sha256(b"browser").hexdigest()
    a = builder(tmp_path, "a", {"x.tar.xz": good})
    b = builder(tmp_path, "b", {"x.tar.xz": good})
    (a / "x.tar.xz").write_bytes(b"browser")
    (b / "x.tar.xz").write_bytes(b"browser")
    assert compare_builds.compare(a, b)["identical"]
    (b / "x.tar.xz").write_bytes(b"swapped")
    report = compare_builds.compare(a, b)
    assert not report["identical"] and report["altered"] == [str(b / "x.tar.xz")]
    assert compare_builds.main([str(a), str(b)]) == 1
>>>>>>> origin/main
