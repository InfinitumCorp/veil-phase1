#!/usr/bin/env python3
"""Sign, verify and bundle the VEIL launcher registry.

The registry ships inside the browser and changes only through signed
browser updates, so no workspace ever fetches it at runtime. Signing it
separately means a tampered registry fails the build even if someone edits
the bundled file.

    registry_tool.py keygen  OUT_PREFIX            # dev keys only; release keys live in the HSM
    registry_tool.py sign    REGISTRY_JSON PRIVKEY # writes REGISTRY_JSON.sig
    registry_tool.py verify  REGISTRY_JSON KEYS_DIR
    registry_tool.py build   REGISTRY_JSON KEYS_DIR OUT_JS
"""
from __future__ import annotations

import argparse
import base64
import json
import os
import re
import sys
import unicodedata
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.exceptions import InvalidSignature
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import (
    Ed25519PrivateKey, Ed25519PublicKey)

ID_RE = re.compile(r"[a-z0-9-]{1,32}")


def canonical(obj) -> bytes:
    return json.dumps(obj, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()


def sort_key(name: str) -> str:
    """Alphabetical key for app names: letters and digits only, so symbols
    such as + / ( ) and trademark signs are ignored; Æ sorts as AE.
    home.js uses the same rule."""
    s = name.replace("Æ", "AE").replace("æ", "ae")
    s = unicodedata.normalize("NFKD", s)
    return re.sub(r"[^0-9A-Za-z]", "", s).casefold()


def plain_https(url) -> bool:
    """An https:// address with a host, no user:password@, and nothing that
    could break out of an attribute or be read differently by another URL
    parser (quotes, angle brackets, backslash, backtick, spaces, control chars)."""
    if not isinstance(url, str) or not url.startswith("https://"):
        return False
    if any(c in url for c in "\"'<>\\`") or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
        return False
    try:
        parts = urlsplit(url)
        parts.port  # raises ValueError for a port outside 0-65535
    except ValueError:
        return False
    return bool(parts.hostname) and parts.username is None and parts.password is None


def validate(reg: dict) -> list[str]:
    if not isinstance(reg, dict):
        return ["the registry must be a JSON object"]
    errors = []
    if reg.get("schema") != 1:
        errors.append("schema must be 1")
    # type() rather than isinstance(): true/false are ints to Python, not versions.
    if type(reg.get("version")) is not int or reg["version"] < 1:
        errors.append("version must be a positive integer")
    extra_top = set(reg) - {"schema", "version", "signin", "mail", "apps"}
    if extra_top:
        errors.append(f"unknown top-level fields: {sorted(extra_top)}")
    signin = reg.get("signin")
    if signin is not None:
        if not isinstance(signin, dict) or set(signin) - {"label", "url", "note", "cid"}:
            errors.append("signin must be an object with label, url and optional note and cid")
        else:
            if not isinstance(signin.get("label"), str) or not 1 <= len(signin["label"].strip()) <= 24:
                errors.append("signin.label must be 1-24 characters")
            if not plain_https(signin.get("url")):
                errors.append("signin.url must be a plain https:// URL")
            cid = signin.get("cid")
            if cid is not None:
                need = {"issuer", "authorize_url", "token_url", "client_id", "redirect_uri"}
                if not isinstance(cid, dict) or set(cid) != need:
                    errors.append(f"signin.cid must have exactly {sorted(need)}")
                else:
                    for k in need - {"client_id"}:
                        if not plain_https(cid[k]):
                            errors.append(f"signin.cid.{k} must be a plain https:// URL")
                    if not isinstance(cid["client_id"], str) or not cid["client_id"].strip():
                        errors.append("signin.cid.client_id must be set")
    mail = reg.get("mail")
    if mail is not None:
        if not isinstance(mail, dict) or set(mail) != {"label", "url"}:
            errors.append("mail must have exactly label and url")
        elif not isinstance(mail["label"], str) or not 1 <= len(mail["label"].strip()) <= 24 or not plain_https(mail["url"]):
            errors.append("mail needs a 1-24 character label and a plain https:// URL")
    apps = reg.get("apps")
    if not isinstance(apps, list) or not apps:
        return errors + ["apps must be a non-empty list"]
    seen = set()
    for i, app in enumerate(apps):
        where = f"apps[{i}]"
        if not isinstance(app, dict):
            errors.append(f"{where} must be an object")
            continue
        extra = set(app) - {"id", "mark", "name", "summary", "url", "panel", "footer"}
        if extra:
            errors.append(f"{where} has unknown fields: {sorted(extra)}")
        # A string id only: 7 would pass as "7" here but be a number in the browser.
        if not isinstance(app.get("id"), str) or not ID_RE.fullmatch(app["id"]):
            errors.append(f"{where}.id invalid")
        elif app["id"] in seen:
            errors.append(f"{where}.id duplicate '{app['id']}'")
        else:
            seen.add(app["id"])
        for k in ("name", "summary"):
            if not isinstance(app.get(k), str) or not app[k].strip() or len(app[k]) > 80:
                errors.append(f"{where}.{k} must be 1-80 characters")
        mark = app.get("mark")
        if mark is not None and (not isinstance(mark, str) or not 1 <= len(mark) <= 3 or not mark.strip()):
            errors.append(f"{where}.mark must be 1-3 characters")
        if not plain_https(app.get("url")):
            errors.append(f"{where}.url must be a plain https:// URL")
        for flag in ("panel", "footer"):
            if flag in app and not isinstance(app[flag], bool):
                errors.append(f"{where}.{flag} must be true or false")
    names = [a.get("name", "") for a in apps if isinstance(a, dict) and isinstance(a.get("name"), str)]
    if names != sorted(names, key=sort_key):
        errors.append("apps must be in alphabetical order by name (symbols ignored)")
    return errors


def load_keys(keys_dir: Path) -> list[Ed25519PublicKey]:
    keys = []
    for path in sorted(keys_dir.glob("*.pub")):
        key = serialization.load_pem_public_key(path.read_bytes())
        if not isinstance(key, Ed25519PublicKey):
            raise ValueError(f"{path} is not an Ed25519 public key")
        keys.append(key)
    if not keys:
        raise ValueError(f"no *.pub keys in {keys_dir}")
    return keys


def verify(reg_path: Path, keys_dir: Path) -> dict:
    reg = json.loads(reg_path.read_text(encoding="utf-8"))
    errors = validate(reg)
    if errors:
        raise ValueError("invalid registry: " + "; ".join(errors))
    sig_path = reg_path.with_suffix(reg_path.suffix + ".sig")
    if not sig_path.is_file():
        raise ValueError(f"missing signature {sig_path.name}")
    sig = base64.b64decode(sig_path.read_text(encoding="utf-8").strip(), validate=True)
    data = canonical(reg)
    for key in load_keys(keys_dir):
        try:
            key.verify(sig, data)
            return reg
        except InvalidSignature:
            continue
    raise ValueError("signature does not match any trusted key")


def _write_new(path: Path, data: bytes, mode: int) -> None:
    """Create path with `mode` from the start; never replace an existing file."""
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), mode)
    with os.fdopen(fd, "wb") as f:
        f.write(data)


def cmd_keygen(prefix: Path) -> int:
    """Write a new key pair. An existing key at the prefix is never
    overwritten (that would silently lose the key a registry was signed
    with), and the private key is created owner-only, never readable by
    others even for a moment."""
    key = Ed25519PrivateKey.generate()
    prefix.parent.mkdir(parents=True, exist_ok=True)
    priv, pub = prefix.with_suffix(".key"), prefix.with_suffix(".pub")
    for path in (priv, pub):
        if path.exists():
            raise FileExistsError(f"{path} already exists; not overwriting a key")
    _write_new(priv, key.private_bytes(serialization.Encoding.PEM,
                                       serialization.PrivateFormat.PKCS8,
                                       serialization.NoEncryption()), 0o600)
    _write_new(pub, key.public_key().public_bytes(
        serialization.Encoding.PEM, serialization.PublicFormat.SubjectPublicKeyInfo), 0o644)
    print(f"wrote {priv} and {pub} (development keys only)")
    return 0


def cmd_sign(reg_path: Path, priv_path: Path) -> int:
    reg = json.loads(reg_path.read_text(encoding="utf-8"))
    errors = validate(reg)
    if errors:
        print("refusing to sign: " + "; ".join(errors), file=sys.stderr)
        return 1
    # A key encrypted at rest is opened with $VEIL_SIGNING_KEY_PASSPHRASE
    # (never a command-line argument, which other users can read).
    pw = os.environ.get("VEIL_SIGNING_KEY_PASSPHRASE")
    try:
        key = serialization.load_pem_private_key(priv_path.read_bytes(), password=pw.encode() if pw else None)
    except TypeError:                 # encrypted key and no passphrase, or the reverse
        print("the signing key is encrypted: set VEIL_SIGNING_KEY_PASSPHRASE" if not pw
              else "the signing key is not encrypted: unset VEIL_SIGNING_KEY_PASSPHRASE", file=sys.stderr)
        return 1
    except ValueError:
        print("could not read the signing key (wrong passphrase, or not a PEM private key)", file=sys.stderr)
        return 1
    if not isinstance(key, Ed25519PrivateKey):
        print("not an Ed25519 private key", file=sys.stderr)
        return 1
    sig = key.sign(canonical(reg))
    reg_path.with_suffix(reg_path.suffix + ".sig").write_text(base64.b64encode(sig).decode() + "\n", encoding="utf-8", newline="\n")
    print(f"signed {reg_path.name} version {reg['version']}")
    return 0


def cmd_build(reg_path: Path, keys_dir: Path, out_js: Path) -> int:
    reg = verify(reg_path, keys_dir)
    out_js.parent.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(reg, ensure_ascii=False, sort_keys=True, indent=2)
    # Escape '<' so the JSON can never close a script context.
    payload = payload.replace("<", "\\u003c")
    out_js.write_text(
        "/* Generated by registry_tool.py from a verified, signed registry. Do not edit. */\n"
        '"use strict";\n'
        f"const VEIL_REGISTRY = Object.freeze({payload});\n", encoding="utf-8", newline="\n")
    # The browser's parent process reads the same verified data as JSON.
    out_json = out_js.with_suffix(".json")
    out_json.write_text(json.dumps(reg, ensure_ascii=False, sort_keys=True, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {out_js} and {out_json.name} ({len(reg['apps'])} apps, registry version {reg['version']})")
    return 0


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="VEIL launcher registry tool")
    sub = ap.add_subparsers(dest="cmd", required=True)
    p = sub.add_parser("keygen"); p.add_argument("prefix", type=Path)
    p = sub.add_parser("sign"); p.add_argument("registry", type=Path); p.add_argument("key", type=Path)
    p = sub.add_parser("verify"); p.add_argument("registry", type=Path); p.add_argument("keys_dir", type=Path)
    p = sub.add_parser("build"); p.add_argument("registry", type=Path); p.add_argument("keys_dir", type=Path)
    p.add_argument("out_js", type=Path)
    args = ap.parse_args(argv)
    try:
        if args.cmd == "keygen":
            return cmd_keygen(args.prefix)
        if args.cmd == "sign":
            return cmd_sign(args.registry, args.key)
        if args.cmd == "verify":
            reg = verify(args.registry, args.keys_dir)
            print(f"ok: registry version {reg['version']}, {len(reg['apps'])} apps, signature valid")
            return 0
        return cmd_build(args.registry, args.keys_dir, args.out_js)
    except (ValueError, OSError, json.JSONDecodeError) as exc:
        print(f"registry_tool: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
