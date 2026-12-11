#!/usr/bin/env python3
"""Put the current VEIL sources into the pending patches, without an upstream tree.

    python3 veil-browser/tools/refresh_new_files.py

`make patches` (cut_patches.py) is the real way to cut the series, but it needs
the tor-browser checkout. Most edits only touch files VEIL itself adds, and
each of those is stored whole in the patch that creates it, so that one hunk
can be rewritten in place. Run `make patches` when the upstream trees are
available; it must produce the same files.

A file that a later patch edits (VeilBrowser.sys.mjs, jar.mn) is left alone:
changing it needs cut_patches.py.
"""
from __future__ import annotations

import hashlib
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import cut_patches  # noqa: E402
import veil_patches  # noqa: E402

ROOT = Path(__file__).resolve().parents[2]
SRC = ROOT / "veil-browser" / "src"
GLUE = SRC / "glue"
CHROME = ROOT / "veil-chrome" / "src"
COMPONENT = "browser/components/veil/"


def source_for(path: str) -> Path | None:
    """The VEIL source a file in browser/components/veil is copied from, if any."""
    if not path.startswith(COMPONENT):
        return None
    rel = path[len(COMPONENT):]
    if rel.endswith(".sys.mjs") and "/" not in rel:
        return GLUE / rel if (GLUE / rel).is_file() else SRC / rel
    if rel == "content/veil-browser.css":
        return GLUE / "veil-browser.css"
    if rel.startswith("content/"):
        source = CHROME / rel[len("content/"):]
        return source if source.is_file() else None
    return None


def body_for(path: str, source: Path) -> bytes:
    """The content cut_patches.py would write to `path` from `source`."""
    body = source.read_bytes().replace(b"\r\n", b"\n")
    if path == COMPONENT + "content/home/home.html":
        # The browser's copy has chrome:// addresses; the source's relative
        # ones would leave the start page with no style or scripts.
        body = cut_patches.browser_home_html(body.decode("utf-8")).encode("utf-8")
    return body


def sections(text: str) -> list[str]:
    """The patch split before every "diff --git": [message, file, file, ...]."""
    return re.split(r"(?m)^(?=diff --git )", text)


def target(section: str) -> str:
    m = re.match(r"diff --git a/(\S+) b/", section)
    return m.group(1) if m else ""


def added_lines(section: str) -> int:
    m = re.search(r"(?m)^@@ -0,0 \+1(?:,(\d+))? @@", section)
    return int(m.group(1) or 1) if m else 0


def rewrite(section: str, body: bytes) -> str:
    """`section` (one new file) with `body` as the file's content."""
    # The footer ("-- \n2.x.y") belongs to the patch, not to the last file.
    footer = ""
    m = re.search(r"(?m)^-- \n[^\n]*\n\n?\Z", section)
    if m:
        footer, section = section[m.start():], section[:m.start()]
    head = section[:section.index("\n@@ ") + 1]
    blob = hashlib.sha1(b"blob %d\0" % len(body) + body).hexdigest()
    head = re.sub(r"(?m)^(index 0+\.\.)[0-9a-f]+", lambda m: m.group(1) + blob[:len(m.group(0)) - len(m.group(1))], head)
    text = body.decode("utf-8")
    lines = text.split("\n")
    ends_with_newline = lines[-1] == ""
    if ends_with_newline:
        lines.pop()
    hunk = f"@@ -0,0 +1,{len(lines)} @@\n" + "".join(f"+{line}\n" for line in lines)
    if not ends_with_newline:
        hunk += "\\ No newline at end of file\n"
    return head + hunk + footer


def restat(message: str, path: str, old: int, new: int) -> str:
    """Keep the patch's diffstat in step with a file that changed length."""
    for m in re.finditer(r"(?m)^ (\S+) +\| +(\d+) (\++)$", message):
        shown = m.group(1)
        if shown == path or (shown.startswith(".../") and path.endswith(shown[3:])):
            line = m.group(0)
            message = message[:m.start()] + line.replace(f" {m.group(2)} ", f" {new} ", 1) + message[m.end():]
            break
    return re.sub(r"(\d+) insertions?\(\+\)", lambda m: f"{int(m.group(1)) + new - old} insertions(+)", message, count=1)


def refresh(patch_dir: Path) -> list[str]:
    series = veil_patches.read_series(patch_dir)
    texts = {p: p.read_bytes().decode("utf-8").replace("\r\n", "\n") for p in series}
    edited_later = {target(s) for t in texts.values() for s in sections(t)[1:] if "\nnew file mode " not in s}
    changed = []
    for patch, text in texts.items():
        parts = sections(text)
        dirty = False
        for i in range(1, len(parts)):
            path = target(parts[i])
            source = source_for(path)
            if source is None or "\nnew file mode " not in parts[i] or path in edited_later:
                continue
            updated = rewrite(parts[i], body_for(path, source))
            if updated == parts[i]:
                continue
            parts[0] = restat(parts[0], path, added_lines(parts[i]), added_lines(updated))
            parts[i] = updated
            dirty = True
            changed.append(f"{patch.name}: {path}")
        if dirty:
            crlf = b"\r\n" in patch.read_bytes()
            joined = "".join(parts)
            patch.write_bytes((joined.replace("\n", "\r\n") if crlf else joined).encode("utf-8"))
    return changed


def main() -> int:
    changed = refresh(ROOT / "veil-browser" / "patches" / "pending")
    for line in changed:
        print(f"refreshed {line}")
    print(f"{len(changed)} file(s) refreshed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
