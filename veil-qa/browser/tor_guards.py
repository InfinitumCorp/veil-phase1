#!/usr/bin/env python3
"""Ask a running tor which relays it uses as first hops (guards or bridges).

leak_check.md step 3 notes the guard IP by hand; this reads it from tor's
control port instead, so the leak check allows exactly the first hops of the
circuits tor has built, and nothing else.

    tor_guards.py [--control 127.0.0.1:9151] [--cookie PATH] [--password-env VAR]

Prints one IP address per line. Tor Browser's tor listens for control
connections on 127.0.0.1:9151 with cookie authentication; pass the
control_auth_cookie file from its data directory with --cookie.

Only the control protocol subset needed here: PROTOCOLINFO, AUTHENTICATE,
GETINFO circuit-status and GETINFO ns/id/<fingerprint>.
"""
from __future__ import annotations

import argparse
import ipaddress
import os
import re
import socket
import sys
from pathlib import Path


class ControlError(Exception):
    pass


class Control:
    def __init__(self, sock: socket.socket):
        self.sock = sock
        self.buf = b""

    def _line(self) -> str:
        while b"\r\n" not in self.buf:
            chunk = self.sock.recv(4096)
            if not chunk:
                raise ControlError("control connection closed")
            self.buf += chunk
        line, self.buf = self.buf.split(b"\r\n", 1)
        return line.decode("utf-8", "replace")

    def command(self, text: str) -> list[str]:
        """Send one command; return the reply's text lines (data lines included)."""
        self.sock.sendall(text.encode("utf-8") + b"\r\n")
        lines = []
        while True:
            line = self._line()
            if len(line) < 4:
                raise ControlError(f"malformed reply line {line!r}")
            status, sep, rest = line[:3], line[3], line[4:]
            if not status.startswith("2"):
                raise ControlError(f"{text.split()[0]} failed: {line}")
            if sep == "+":                      # data reply: lines until "."
                lines.append(rest)
                while (data := self._line()) != ".":
                    lines.append(data[1:] if data.startswith("..") else data)
            else:
                lines.append(rest)
            if sep == " ":
                return lines


def authenticate(ctl: Control, cookie: Path | None = None, password: str | None = None) -> None:
    info = " ".join(ctl.command("PROTOCOLINFO 1"))
    methods = set(re.search(r"METHODS=(\S+)", info).group(1).split(",")) if "METHODS=" in info else set()
    if password is not None and "HASHEDPASSWORD" in methods:
        escaped = password.replace("\\", "\\\\").replace('"', '\\"')
        ctl.command(f'AUTHENTICATE "{escaped}"')
    elif cookie is not None and methods & {"COOKIE", "SAFECOOKIE"}:
        ctl.command("AUTHENTICATE " + cookie.read_bytes().hex())
    elif "NULL" in methods:
        ctl.command("AUTHENTICATE")
    else:
        raise ControlError(f"tor wants {sorted(methods) or 'unknown'} authentication; pass --cookie or --password-env")


def first_hops(circuit_status: list[str]) -> list[str]:
    """Fingerprints of the first hop of every circuit in a circuit-status reply."""
    out = []
    for line in circuit_status:
        line = line.removeprefix("circuit-status=")
        parts = line.split()
        if len(parts) < 3 or parts[1] not in ("BUILT", "EXTENDED", "LAUNCHED", "GUARD_WAIT"):
            continue
        m = re.match(r"\$([0-9A-Fa-f]{40})", parts[2])
        if m and m.group(1).upper() not in out:
            out.append(m.group(1).upper())
    return out


def relay_address(ns_lines: list[str]) -> str | None:
    """The IPv4 address on the "r" line of a ns/id/<fp> reply."""
    for line in ns_lines:
        parts = line.removeprefix("ns/id/").split()
        if parts and parts[0] == "r" and len(parts) >= 8:
            try:
                return str(ipaddress.IPv4Address(parts[6]))
            except ValueError:
                return None
    return None


def guard_addresses(ctl: Control) -> list[str]:
    hops = first_hops(ctl.command("GETINFO circuit-status"))
    if not hops:
        raise ControlError("tor has no circuits yet; let it bootstrap first")
    addrs = []
    for fp in hops:
        try:
            addr = relay_address(ctl.command(f"GETINFO ns/id/{fp}"))
        except ControlError:
            addr = None                      # a bridge has no consensus entry
        if addr is None:
            raise ControlError(f"no address known for first hop {fp} (a bridge? pass its address with --allow)")
        if addr not in addrs:
            addrs.append(addr)
    return addrs


def connect(spec: str) -> Control:
    host, _, port = spec.rpartition(":")
    try:
        return Control(socket.create_connection((host or "127.0.0.1", int(port)), timeout=10))
    except (OSError, ValueError) as exc:
        raise ControlError(f"cannot reach tor's control port at {spec}: {exc}")


def discover(spec: str, cookie: Path | None = None, password: str | None = None) -> list[str]:
    ctl = connect(spec)
    try:
        authenticate(ctl, cookie, password)
        return guard_addresses(ctl)
    finally:
        ctl.sock.close()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--control", default="127.0.0.1:9151")
    ap.add_argument("--cookie", type=Path)
    ap.add_argument("--password-env", help="environment variable holding the control password")
    a = ap.parse_args(argv)
    password = os.environ.get(a.password_env) if a.password_env else None
    try:
        for addr in discover(a.control, a.cookie, password):
            print(addr)
    except (ControlError, OSError) as exc:
        print(f"tor_guards: {exc}", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
