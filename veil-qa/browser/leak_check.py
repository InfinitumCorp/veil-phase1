#!/usr/bin/env python3
"""Gate 2 leak check: read a packet capture and report every packet that is
not Tor traffic to the allowed peer (the Tor guard, or the VEIL VPN node when
patch 0007's tunnel is on).

    leak_check.py session.pcap --allow GUARD_IP [--allow IP ...] [--out report.json]
    leak_check.py session.pcap --tor-control 127.0.0.1:9151 --cookie DATA/control_auth_cookie

Exit status 0 means no leak, 1 means at least one leaking packet, 2 means the
capture could not be read. Reads classic pcap (tcpdump -w) and pcapng
(tshark, Wireshark) with Ethernet, Linux cooked (SLL, SLL2), raw IP and BSD
loopback link types. Pure Python: runs on the capture VM with nothing else
installed.

Allowed without a finding (leak_check.md step 6): ARP, DHCP (UDP 67/68),
DHCPv6 (UDP 546/547) and IPv6 neighbour/router discovery, the IPv6 analogue
of ARP. Loopback traffic (127.0.0.0/8, ::1) never leaves the machine and is
skipped. Everything else, including UDP to the allowed peer (Tor is TCP
only), is a leak.
"""
from __future__ import annotations

import argparse
import ipaddress
import json
import struct
import sys
from dataclasses import asdict, dataclass
from pathlib import Path

PCAP_MAGICS = {
    b"\xd4\xc3\xb2\xa1": "<",  # little-endian, microseconds
    b"\xa1\xb2\xc3\xd4": ">",
    b"\x4d\x3c\xb2\xa1": "<",  # nanoseconds
    b"\xa1\xb2\x3c\x4d": ">",
}
PCAPNG_SHB = 0x0A0D0D0A

LINKTYPE_NULL = 0
LINKTYPE_ETHERNET = 1
LINKTYPE_RAW = 101
LINKTYPE_LINUX_SLL = 113
LINKTYPE_IPV4 = 228
LINKTYPE_IPV6 = 229
LINKTYPE_LINUX_SLL2 = 276

ETH_IPV4, ETH_ARP, ETH_IPV6, ETH_VLAN, ETH_QINQ = 0x0800, 0x0806, 0x86DD, 0x8100, 0x88A8

# Labels for well-known leaks, so a report says what leaked, not just a port.
UDP_LABELS = {
    53: "DNS", 5353: "mDNS", 5355: "LLMNR", 137: "NetBIOS name service",
    138: "NetBIOS datagram", 1900: "SSDP", 3478: "STUN", 19302: "STUN",
    443: "QUIC/HTTP3", 123: "NTP",
}
TCP_LABELS = {53: "DNS over TCP", 853: "DNS over TLS", 80: "HTTP", 443: "HTTPS"}
ICMPV6_ND_TYPES = {133, 134, 135, 136, 137}


class CaptureError(Exception):
    pass


@dataclass
class Packet:
    index: int  # 1-based, as Wireshark numbers frames
    linktype: int
    data: bytes


@dataclass
class Finding:
    frame: int
    kind: str
    src: str
    dst: str
    protocol: str
    sport: int | None = None
    dport: int | None = None


def read_capture(raw: bytes):
    """Yield Packet for every captured frame in a pcap or pcapng buffer."""
    if len(raw) < 4:
        raise CaptureError("file too short to be a capture")
    if raw[:4] in PCAP_MAGICS:
        yield from _read_pcap(raw)
    elif struct.unpack("<I", raw[:4])[0] == PCAPNG_SHB:
        yield from _read_pcapng(raw)
    else:
        raise CaptureError("not a pcap or pcapng file")


def _read_pcap(raw: bytes):
    e = PCAP_MAGICS[raw[:4]]
    if len(raw) < 24:
        raise CaptureError("truncated pcap header")
    linktype = struct.unpack(e + "I", raw[20:24])[0] & 0x0FFFFFFF
    off, index = 24, 0
    while off < len(raw):
        if off + 16 > len(raw):
            raise CaptureError(f"truncated record header at byte {off}")
        incl = struct.unpack(e + "I", raw[off + 8:off + 12])[0]
        off += 16
        if off + incl > len(raw):
            raise CaptureError(f"truncated packet at byte {off}")
        index += 1
        yield Packet(index, linktype, raw[off:off + incl])
        off += incl


def _read_pcapng(raw: bytes):
    off, index = 0, 0
    e = "<"
    interfaces: list[int] = []
    while off < len(raw):
        if off + 12 > len(raw):
            raise CaptureError(f"truncated block at byte {off}")
        btype = struct.unpack("<I", raw[off:off + 4])[0]
        if btype == PCAPNG_SHB:
            bom = raw[off + 8:off + 12]
            if bom == b"\x4d\x3c\x2b\x1a":
                e = "<"
            elif bom == b"\x1a\x2b\x3c\x4d":
                e = ">"
            else:
                raise CaptureError("bad pcapng byte-order magic")
            interfaces = []  # interface ids restart in each section
        blen = struct.unpack(e + "I", raw[off + 4:off + 8])[0]
        if blen < 12 or blen % 4 or off + blen > len(raw):
            raise CaptureError(f"bad block length at byte {off}")
        body = raw[off + 8:off + blen - 4]
        if btype == 1:  # Interface Description Block
            interfaces.append(struct.unpack(e + "H", body[:2])[0])
        elif btype == 6:  # Enhanced Packet Block
            iface, _, _, caplen = struct.unpack(e + "IIII", body[:16])
            if iface >= len(interfaces):
                raise CaptureError(f"packet on undeclared interface {iface}")
            index += 1
            yield Packet(index, interfaces[iface], body[20:20 + caplen])
        elif btype == 3:  # Simple Packet Block: first interface
            if not interfaces:
                raise CaptureError("simple packet before any interface")
            index += 1
            yield Packet(index, interfaces[0], body[4:])
        off += blen


def _network_layer(p: Packet):
    """Return (ethertype, payload) or None when the frame is not decodable."""
    d, lt = p.data, p.linktype
    if lt == LINKTYPE_ETHERNET:
        if len(d) < 14:
            return None
        etype, off = struct.unpack(">H", d[12:14])[0], 14
        while etype in (ETH_VLAN, ETH_QINQ) and len(d) >= off + 4:
            etype, off = struct.unpack(">H", d[off + 2:off + 4])[0], off + 4
        return etype, d[off:]
    if lt == LINKTYPE_LINUX_SLL:
        return (struct.unpack(">H", d[14:16])[0], d[16:]) if len(d) >= 16 else None
    if lt == LINKTYPE_LINUX_SLL2:
        return (struct.unpack(">H", d[0:2])[0], d[20:]) if len(d) >= 20 else None
    if lt in (LINKTYPE_RAW, LINKTYPE_IPV4, LINKTYPE_IPV6):
        if not d:
            return None
        return (ETH_IPV4 if d[0] >> 4 == 4 else ETH_IPV6), d
    if lt == LINKTYPE_NULL:
        if len(d) < 4:
            return None
        fam = struct.unpack("<I", d[:4])[0]
        if fam > 0xFFFF:
            fam = struct.unpack(">I", d[:4])[0]
        return (ETH_IPV4 if fam == 2 else ETH_IPV6), d[4:]
    return None


def _ip_header(etype: int, d: bytes):
    """Return (src, dst, proto, transport payload) for IPv4/IPv6, else None."""
    if etype == ETH_IPV4 and len(d) >= 20 and d[0] >> 4 == 4:
        ihl = (d[0] & 0x0F) * 4
        frag = struct.unpack(">H", d[6:8])[0] & 0x1FFF
        # Later fragments carry no transport header; report them with ports unknown.
        payload = d[ihl:] if frag == 0 else b""
        return ipaddress.IPv4Address(d[12:16]), ipaddress.IPv4Address(d[16:20]), d[9], payload
    if etype == ETH_IPV6 and len(d) >= 40 and d[0] >> 4 == 6:
        nxt, off = d[6], 40
        # Walk hop-by-hop, routing, fragment and destination-option headers.
        while nxt in (0, 43, 44, 60) and len(d) >= off + 8:
            if nxt == 44:
                nxt, off = d[off], off + 8
            else:
                nxt, off = d[off], off + (d[off + 1] + 1) * 8
        return ipaddress.IPv6Address(d[8:24]), ipaddress.IPv6Address(d[24:40]), nxt, d[off:]
    return None


def classify(p: Packet, allowed: set) -> Finding | None:
    """Return a Finding when the frame leaks, None when it is allowed."""
    layer = _network_layer(p)
    if layer is None:
        return Finding(p.index, "undecodable frame", "?", "?", f"linktype {p.linktype}")
    etype, d = layer
    if etype == ETH_ARP:
        return None
    ip = _ip_header(etype, d)
    if ip is None:
        return Finding(p.index, "non-IP traffic", "?", "?", f"ethertype 0x{etype:04x}")
    src, dst, proto, t = ip
    if src.is_loopback and dst.is_loopback:
        return None
    sport = dport = None
    if proto in (6, 17) and len(t) >= 4:
        sport, dport = struct.unpack(">HH", t[:4])
    if proto == 17 and {sport, dport} <= {67, 68}:
        return None
    if proto == 17 and {sport, dport} <= {546, 547}:
        return None
    if proto == 58 and t and t[0] in ICMPV6_ND_TYPES:
        return None
    if proto == 6 and (src in allowed or dst in allowed):
        return None
    if proto == 17:
        label = UDP_LABELS.get(dport) or UDP_LABELS.get(sport) or "UDP"
    elif proto == 6:
        label = TCP_LABELS.get(dport) or TCP_LABELS.get(sport) or "TCP"
    else:
        label = {1: "ICMP", 2: "IGMP", 58: "ICMPv6"}.get(proto, f"IP protocol {proto}")
    kind = "non-TCP to allowed peer" if (src in allowed or dst in allowed) else "traffic to a non-Tor peer"
    return Finding(p.index, kind, str(src), str(dst), label, sport, dport)


def analyze(raw: bytes, allowed_ips) -> dict:
    allowed = {ipaddress.ip_address(a) for a in allowed_ips}
    if not allowed:
        raise ValueError("at least one allowed peer (the Tor guard) is required")
    frames = 0
    findings = []
    for p in read_capture(raw):
        frames += 1
        f = classify(p, allowed)
        if f is not None:
            findings.append(f)
    return {
        "frames": frames,
        "allowed": sorted(str(a) for a in allowed),
        "leaks": [asdict(f) for f in findings],
        "pass": frames > 0 and not findings,
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("capture", type=Path)
    ap.add_argument("--allow", action="append", default=[],
                    help="Tor guard (or VEIL VPN node) address; repeat for several")
    ap.add_argument("--tor-control", metavar="HOST:PORT",
                    help="also allow the first hops tor reports on its control port (see tor_guards.py)")
    ap.add_argument("--cookie", type=Path, help="tor's control_auth_cookie, with --tor-control")
    ap.add_argument("--out", type=Path, help="write the JSON report here")
    args = ap.parse_args(argv)
    allowed = list(args.allow)
    try:
        if args.tor_control:
            import tor_guards
            try:
                allowed += tor_guards.discover(args.tor_control, cookie=args.cookie)
            except tor_guards.ControlError as exc:
                raise ValueError(str(exc)) from exc
        if not allowed:
            raise ValueError("give the guard with --allow, or --tor-control to ask tor")
        report = analyze(args.capture.read_bytes(), allowed)
    except (OSError, CaptureError, ValueError) as e:
        print(f"leak_check: {e}", file=sys.stderr)
        return 2
    if args.out:
        args.out.write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8", newline="\n")
    if report["frames"] == 0:
        print("leak_check: the capture is empty; nothing was proven", file=sys.stderr)
        return 1
    for f in report["leaks"]:
        ports = f":{f['sport']} -> :{f['dport']}" if f["sport"] is not None else ""
        print(f"LEAK frame {f['frame']}: {f['protocol']} {f['src']} -> {f['dst']} {ports} ({f['kind']})")
    print(f"{report['frames']} frame(s), {len(report['leaks'])} leak(s): {'PASS' if report['pass'] else 'FAIL'}")
    return 0 if report["pass"] else 1


if __name__ == "__main__":
    sys.exit(main())
