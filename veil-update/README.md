# veil-update — channels and signed release manifests

VEIL keeps Mozilla's updater (as Tor Browser does) and points it at VEIL's
own servers. Two separate signatures protect every update:

| What | Signed with | Checked by |
| --- | --- | --- |
| MAR update packages | Channel NSS certificate (`certs/`), via `signmar` | The browser's updater, before installing |
| Release manifest | Channel Ed25519 key (`keys/`), via `tools/release_manifest.py` | Independent builders and anyone, before rollout |

Each channel (release, alpha, nightly) has its own keys, so a key from one
channel can never sign another's updates. All private keys live in the HSM;
only public keys and certificates are committed.

## Release flow

1. Two builders run `veil-build/build.sh` and `compare_builds.py` confirms identical hashes.
2. `release_manifest.py create` records artifacts, sizes, hashes and the upstream pin.
3. The HSM signs the manifest; it is published.
4. After `rollout_hold_hours`, the update is served. Anyone can run `release_manifest.py verify` against their own build in the meantime;
   `--pin work/pin.lock` (written by `bootstrap.sh`) also refuses a manifest whose recorded upstream differs from the pin.
5. `tools/update_xml.py build` writes the `update.xml` the browser's updater reads. It
   re-verifies the signature and every artifact hash, refuses until the channel's
   `rollout_hold_hours` have passed since `--published-at`, serves the MAR only from
   `https://` (or `http://` on a `.onion` host, never the `.invalid` placeholder), and
   records the MAR's SHA-512. It also refuses a MAR that is not signed by the channel's
   MAR certificate (`mar_cert` in `channels.json`) for MAR id `veil-infinitum-<channel>` and the
   manifest's version: `tools/mar.py verify FILE.mar --cert certs/<channel>-mar.der` runs the
   same check the browser's updater does (one RSA-PKCS1-SHA384 signature). `--pin` applies the same upstream check. With `--installed` at or above the release it writes an
   empty `<updates></updates>`: no update, never a downgrade.

```sh
python3 tools/update_xml.py build manifest.json --channels channels.json --artifacts out/   --published-at 2026-12-01T09:00:00Z --mar-base-url https://<update host>/release/linux-x86_64   --platform-version 153.6.0 --build-id 20261201090000 -o update.xml
```

## Security releases

An upstream Tor Browser security release has a 72-hour target to a VEIL
release. Missing it is handled as a security incident.

`python3 veil-build/scripts/upstream_watch.py` (or `make upstream-watch`) lists
Tor Browser releases newer than the pin in `veil-build/veil.conf`, with each
one's VEIL deadline (72 hours after its upstream tag) and the time left. Exit
status 1 means a release is due, 3 means a deadline has passed.

## Key compromise

Rotate the affected channel's keys from the offline backup, ship a browser
update that trusts only the new key, and publish an incident notice. The
procedure lives in `KEY-ROTATION.md` (to be written with the security engineer
before the first public release).
