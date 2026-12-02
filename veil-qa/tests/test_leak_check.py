"""leak_check.py reads real capture formats and flags every non-Tor packet."""
import ipaddress
import json
import struct
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "veil-qa" / "browser"))
import leak_check  # noqa: E402

GUARD = "198.51.100.7"
ME = "192.0.2.10"
MAC_A, MAC_B = b"\x02\x00\x00\x00\x00\x01", b"\x02\x00\x00\x00\x00\x02"


def ipv4(src, dst, proto, payload, frag=0):
    hdr = struct.pack(">BBHHHBBH4s4s", 0x45, 0, 20 + len(payload), 1, frag, 64, proto, 0,
                      ipaddress.IPv4Address(src).packed, ipaddress.IPv4Address(dst).packed)
    return hdr + payload


def ipv6(src, dst, nxt, payload):
    return struct.pack(">IHBB", 6 << 28, len(payload), nxt, 64) + \
        ipaddress.IPv6Address(src).packed + ipaddress.IPv6Address(dst).packed + payload


def udp(sport, dport, body=b""):
    return struct.pack(">HHHH", sport, dport, 8 + len(body), 0) + body


def tcp(sport, dport):
    return struct.pack(">HHIIBBHHH", sport, dport, 0, 0, 0x50, 0x02, 65535, 0, 0)


def eth(etype, payload):
    return MAC_A + MAC_B + struct.pack(">H", etype) + payload


def pcap(frames, linktype=1, endian="<"):
    out = struct.pack(endian + "IHHiIII", 0xA1B2C3D4, 2, 4, 0, 0, 65535, linktype)
    for f in frames:
        out += struct.pack(endian + "IIII", 0, 0, len(f), len(f)) + f
    return out


def pcapng(frames, linktype=1):
    def block(btype, body):
        body += b"\0" * (-len(body) % 4)
        n = 12 + len(body)
        return struct.pack("<II", btype, n) + body + struct.pack("<I", n)
    out = block(0x0A0D0D0A, struct.pack("<IHHq", 0x1A2B3C4D, 1, 0, -1))
    out += block(1, struct.pack("<HHI", linktype, 0, 65535))
    for f in frames:
        out += block(6, struct.pack("<IIIII", 0, 0, 0, len(f), len(f)) + f)
    return out


TOR = eth(0x0800, ipv4(ME, GUARD, 6, tcp(50000, 9001)))
TOR_BACK = eth(0x0800, ipv4(GUARD, ME, 6, tcp(9001, 50000)))
ARP = eth(0x0806, b"\0" * 28)
DHCP = eth(0x0800, ipv4("0.0.0.0", "255.255.255.255", 17, udp(68, 67)))
ND = eth(0x86DD, ipv6("fe80::1", "ff02::1", 58, bytes([135, 0, 0, 0]) + b"\0" * 20))
DNS = eth(0x0800, ipv4(ME, "203.0.113.53", 17, udp(41000, 53)))
STUN = eth(0x0800, ipv4(ME, "203.0.113.9", 17, udp(41001, 19302)))
DIRECT = eth(0x0800, ipv4(ME, "203.0.113.80", 6, tcp(50001, 443)))


def leaks(raw, allow=(GUARD,)):
    return leak_check.analyze(raw, allow)


@pytest.mark.parametrize("fmt", [pcap, pcapng, lambda f: pcap(f, endian=">")])
def test_tor_only_session_passes(fmt):
    r = leaks(fmt([TOR, TOR_BACK, ARP, DHCP, ND]))
    assert r["frames"] == 5 and r["leaks"] == [] and r["pass"]


def test_dns_stun_and_direct_tcp_are_leaks_with_labels():
    r = leaks(pcap([TOR, DNS, STUN, DIRECT]))
    assert not r["pass"]
    assert [(l["frame"], l["protocol"]) for l in r["leaks"]] == [(2, "DNS"), (3, "STUN"), (4, "HTTPS")]
    assert r["leaks"][0]["dst"] == "203.0.113.53" and r["leaks"][0]["dport"] == 53


def test_udp_to_the_guard_is_a_leak():
    quic = eth(0x0800, ipv4(ME, GUARD, 17, udp(41002, 443)))
    r = leaks(pcap([quic]))
    assert r["leaks"][0]["kind"] == "non-TCP to allowed peer"
    assert r["leaks"][0]["protocol"] == "QUIC/HTTP3"


def test_vpn_node_can_be_the_allowed_peer():
    node = "203.0.113.80"
    assert leaks(pcap([DIRECT]), allow=(node,))["pass"]
    assert not leaks(pcap([TOR]), allow=(node,))["pass"]


def test_ipv6_dns_vlan_and_loopback():
    v6dns = eth(0x86DD, ipv6("2001:db8::10", "2001:db8::53", 17, udp(41003, 53)))
    vlan = MAC_A + MAC_B + struct.pack(">HHH", 0x8100, 5, 0x0800) + ipv4(ME, "203.0.113.53", 17, udp(1, 53))
    loop = eth(0x0800, ipv4("127.0.0.1", "127.0.0.1", 6, tcp(1, 9150)))
    r = leaks(pcap([v6dns, vlan, loop]))
    assert [(l["frame"], l["protocol"]) for l in r["leaks"]] == [(1, "DNS"), (2, "DNS")]


def test_raw_ip_sll_and_null_link_types():
    raw_ip = ipv4(ME, "203.0.113.53", 17, udp(1, 53))
    assert leaks(pcap([raw_ip], linktype=101))["leaks"][0]["protocol"] == "DNS"
    sll = b"\0" * 14 + struct.pack(">H", 0x0800) + raw_ip
    assert leaks(pcap([sll], linktype=113))["leaks"][0]["protocol"] == "DNS"
    null = struct.pack("<I", 2) + ipv4(ME, GUARD, 6, tcp(1, 9001))
    assert leaks(pcap([null], linktype=0))["pass"]


def test_unknown_ethertype_and_short_frames_are_reported_not_ignored():
    r = leaks(pcap([eth(0x88CC, b"lldp"), b"\x01"]))
    assert [l["kind"] for l in r["leaks"]] == ["non-IP traffic", "undecodable frame"]


def test_empty_or_garbage_capture_never_passes(tmp_path):
    assert not leaks(pcap([]))["pass"]
    with pytest.raises(leak_check.CaptureError):
        leaks(b"not a capture at all")
    with pytest.raises(leak_check.CaptureError):
        leaks(pcap([TOR])[:-3])
    with pytest.raises(ValueError):
        leaks(pcap([TOR]), allow=())


def test_cli_exit_codes_and_report(tmp_path, capsys):
    good, bad = tmp_path / "good.pcap", tmp_path / "bad.pcapng"
    good.write_bytes(pcap([TOR, ARP]))
    bad.write_bytes(pcapng([TOR, DNS]))
    assert leak_check.main([str(good), "--allow", GUARD]) == 0
    out = tmp_path / "r.json"
    assert leak_check.main([str(bad), "--allow", GUARD, "--out", str(out)]) == 1
    assert "LEAK frame 2: DNS" in capsys.readouterr().out
    assert json.loads(out.read_text(encoding="utf-8"))["leaks"][0]["dport"] == 53
    assert b"\r\n" not in out.read_bytes()
    (tmp_path / "junk").write_bytes(b"junk")
    assert leak_check.main([str(tmp_path / "junk"), "--allow", GUARD]) == 2


def test_cli_can_take_the_guard_from_tor(tmp_path, monkeypatch):
    import tor_guards
    cap = tmp_path / "s.pcap"
    cap.write_bytes(pcap([TOR, DNS]))
    monkeypatch.setattr(tor_guards, "discover", lambda spec, cookie=None: [GUARD])
    assert leak_check.main([str(cap), "--tor-control", "127.0.0.1:9151"]) == 1   # DNS still leaks
    cap.write_bytes(pcap([TOR]))
    assert leak_check.main([str(cap), "--tor-control", "127.0.0.1:9151"]) == 0

    def down(spec, cookie=None):
        raise tor_guards.ControlError("cannot reach tor")
    monkeypatch.setattr(tor_guards, "discover", down)
    assert leak_check.main([str(cap), "--tor-control", "127.0.0.1:9151"]) == 2
    assert leak_check.main([str(cap)]) == 2, "no allowed peer at all"
