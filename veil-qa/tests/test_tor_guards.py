"""tor_guards.py reads tor's first hops over the control protocol."""
import socket
import sys
import threading
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "veil-qa" / "browser"))
import tor_guards as tg  # noqa: E402

FP1, FP2, FP3 = "A" * 40, "B" * 40, "C" * 40
COOKIE = bytes(range(32))

CIRCUITS = ("250+circuit-status=\r\n"
            f"1 BUILT ${FP1}~guardone,${FP3}~mid,$DDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDDD~exit PURPOSE=GENERAL\r\n"
            f"2 BUILT ${FP1}~guardone,${FP3}~mid PURPOSE=CONFLUX_LINKED\r\n"
            f"3 EXTENDED ${FP2}~guardtwo PURPOSE=GENERAL\r\n"
            f"4 CLOSED ${FP3}~gone PURPOSE=GENERAL\r\n"
            ".\r\n250 OK\r\n")


def ns(fp, ip):
    return (f"250+ns/id/{fp}=\r\nr relay AAAA BBBB 2026-12-02 03:00:00 {ip} 9001 0\r\ns Fast Guard Running\r\n"
            ".\r\n250 OK\r\n")


def serve(replies, methods="COOKIE,SAFECOOKIE"):
    """A one-connection fake control port answering commands from `replies`."""
    srv = socket.socket()
    srv.bind(("127.0.0.1", 0))
    srv.listen(1)
    seen = []

    def run():
        conn, _ = srv.accept()
        buf = b""
        with conn:
            while True:
                while b"\r\n" not in buf:
                    chunk = conn.recv(4096)
                    if not chunk:
                        return
                    buf += chunk
                line, buf = buf.split(b"\r\n", 1)
                cmd = line.decode()
                seen.append(cmd)
                if cmd.startswith("PROTOCOLINFO"):
                    out = f'250-PROTOCOLINFO 1\r\n250-AUTH METHODS={methods} COOKIEFILE="/x"\r\n250 OK\r\n'
                elif cmd.startswith("AUTHENTICATE"):
                    ok = cmd in ("AUTHENTICATE " + COOKIE.hex(), "AUTHENTICATE", 'AUTHENTICATE "pw"')
                    out = "250 OK\r\n" if ok else "515 Authentication failed\r\n"
                else:
                    out = replies.get(cmd, "552 Unrecognized key\r\n")
                conn.sendall(out.encode())

    threading.Thread(target=run, daemon=True).start()
    return f"127.0.0.1:{srv.getsockname()[1]}", seen


def test_parsers():
    assert tg.first_hops(CIRCUITS.split("\r\n")[1:5]) == [FP1, FP2]
    assert tg.relay_address(["r relay AAAA BBBB 2026-12-02 03:00:00 198.51.100.4 9001 0"]) == "198.51.100.4"
    assert tg.relay_address(["s Fast"]) is None


def test_discovers_each_first_hop_address_with_cookie_auth(tmp_path):
    cookie = tmp_path / "control_auth_cookie"
    cookie.write_bytes(COOKIE)
    spec, seen = serve({"GETINFO circuit-status": CIRCUITS,
                        f"GETINFO ns/id/{FP1}": ns(FP1, "198.51.100.4"),
                        f"GETINFO ns/id/{FP2}": ns(FP2, "203.0.113.9")})
    assert tg.discover(spec, cookie=cookie) == ["198.51.100.4", "203.0.113.9"]
    assert seen[1] == "AUTHENTICATE " + COOKIE.hex()


def test_wrong_cookie_and_no_credentials_are_refused(tmp_path):
    bad = tmp_path / "c"
    bad.write_bytes(b"\0" * 32)
    spec, _ = serve({})
    with pytest.raises(tg.ControlError, match="AUTHENTICATE failed"):
        tg.discover(spec, cookie=bad)
    spec, _ = serve({})
    with pytest.raises(tg.ControlError, match="--cookie"):
        tg.discover(spec)


def test_a_bridge_without_consensus_entry_is_reported(tmp_path):
    spec, _ = serve({"GETINFO circuit-status": CIRCUITS}, methods="NULL")
    with pytest.raises(tg.ControlError, match="bridge"):
        tg.discover(spec)


def test_no_circuits_yet(tmp_path):
    spec, _ = serve({"GETINFO circuit-status": "250-circuit-status=\r\n250 OK\r\n"}, methods="NULL")
    with pytest.raises(tg.ControlError, match="bootstrap"):
        tg.discover(spec)


def test_unreachable_control_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    with pytest.raises(tg.ControlError, match="cannot reach"):
        tg.discover(f"127.0.0.1:{port}")
