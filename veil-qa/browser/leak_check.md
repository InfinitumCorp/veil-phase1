# Leak check procedure (Gate 2)

Goal: prove that no traffic leaves the machine except Tor traffic to the
guard relay, during a scripted session, signed in and signed out.

1. Fresh VM with no other network services; record the default interface.
2. Start a capture on that interface: `tcpdump -i <iface> -w session.pcap`.
3. Launch VEIL, let Tor bootstrap, and note the guard IP from `about:tor` or the control port
   (`python3 veil-qa/browser/tor_guards.py --cookie <tor data dir>/control_auth_cookie`).
4. Run the scripted session: load 20 test sites over HTTPS and onion services, trigger WebRTC
   (a page calling `RTCPeerConnection` with a STUN server), DNS-heavy pages, a download, a PDF,
   New Identity, New Circuit, signing in through Sign In, and an update check.
5. Stop the capture and check it: `python3 veil-qa/browser/leak_check.py session.pcap --allow <guard_ip>`,
   or `--tor-control 127.0.0.1:9151 --cookie <...>/control_auth_cookie` to ask tor for its first hops
   (or by hand: `tshark -r session.pcap -Y "not ip.addr == <guard_ip>"`).
6. Pass: the filter shows nothing except local DHCP/ARP. Any DNS query, STUN packet or
   direct TCP/UDP connection is a failure.

Then, with the capture still running, set `network.proxy.type` to 0 in
about:config. Pass: the anonymity guard takes VEIL offline at once and no
direct connection appears. `leak_check.py` automates step 5; driving the
browser session itself is part of stage 2.
