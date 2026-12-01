"""VEIL's tools give the same bytes on Windows build hosts as on Linux CI.

Python's default text encoding follows the system locale (cp1251 on a
Russian Windows host, for example), and text writes turn "\\n" into "\\r\\n"
there. The registry, release manifests and patch series carry names such as
"SCALVS.ai™" and are signed or diffed byte for byte, so every text read and
write in VEIL's Python names UTF-8, and every write names "\\n".
"""
import ast
import subprocess


def _python_files(root):
    out = subprocess.run(["git", "ls-files", "*.py"], cwd=root, capture_output=True, text=True, check=True).stdout
    return [root / f for f in out.split()]


def _keywords(call):
    return {k.arg for k in call.keywords}


def test_text_io_names_utf8_and_lf(root):
    problems = []
    for path in _python_files(root):
        tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call) or not isinstance(node.func, ast.Attribute):
                continue
            name, kw = node.func.attr, _keywords(node)
            where = f"{path.relative_to(root).as_posix()}:{node.lineno}"
            if name == "read_text" and "encoding" not in kw:
                problems.append(f"{where} read_text without encoding")
            elif name == "write_text" and not {"encoding", "newline"} <= kw:
                problems.append(f"{where} write_text without encoding and newline")
    assert not problems, "\n".join(problems)


def test_registry_signs_and_verifies_non_ascii_names(root, tmp_path):
    import json
    import registry_tool

    reg = json.loads((root / "veil-chrome" / "registry" / "registry.json").read_text(encoding="utf-8"))
    assert any("™" in a["name"] for a in reg["apps"]), "fixture should carry a non-ASCII name"
    path = tmp_path / "registry.json"
    path.write_bytes(json.dumps(reg, ensure_ascii=False).encode("utf-8"))
    assert registry_tool.cmd_keygen(tmp_path / "k") == 0
    assert registry_tool.cmd_sign(path, tmp_path / "k.key") == 0
    trust = tmp_path / "trust"
    trust.mkdir()
    (trust / "k.pub").write_bytes((tmp_path / "k.pub").read_bytes())
    assert registry_tool.verify(path, trust)["apps"] == reg["apps"]
    out = tmp_path / "registry.js"
    assert registry_tool.cmd_build(path, trust, out) == 0
    assert b"\r\n" not in out.read_bytes()
    assert "SCALVS.ai™".encode("utf-8") in out.with_suffix(".json").read_bytes()
