# veil-update — channels and signed release manifests

VEIL keeps Mozilla's updater (as Tor Browser does) and points it at VEIL's
own servers. Two separate signatures protect every update:

| What | Signed with | Checked by |
| --- | --- | --- |
| MAR update packages | Channel NSS certificate (`certs/`), via `signmar` | The browser's updater, before installing |
| Release manifest | Channel Ed25519 key (`keys/`), via `tools/release_manifest.py` | Independent builders and anyone, before rollout |

Each channel (release, alpha, nightly) has its own keys, so a key from one
channel can never sign another's updates. `release_manifest.py verify` enforces
this: it refuses a `channels.json` where two channels name the same key (or one
key file twice), a repeated JSON key, or a `manifest_key` that is absolute, uses
`..`, or resolves (via symlinks) outside this directory. All private keys live in the HSM;
only public keys and certificates are committed.

No channel key or certificate is committed yet: `keys/` and `certs/` are
created when the HSM generates them, before the first public release. Until
then `release_manifest.py verify` stops with "channel 'release' has no
manifest key yet".

## Release flow

1. Two builders run `veil-build/build.sh` and `compare_builds.py` confirms identical hashes.
2. `release_manifest.py create` records artifacts, sizes, hashes and the upstream pin. It takes the directory `build.sh` wrote: `--pin` must match the `pin.lock` there, `--channel` and `--target` must be the ones `build.sh` recorded in it, and the files must match its `sha256sums.txt`.
   It refuses a `pin.lock` whose upstream tags were not signature-checked
   (`upstream_verified=yes`, i.e. bootstrap.sh without `--skip-verify`) on any
   channel, and on the release channel one built from the pending, unreviewed
   patch series (`veil_patches=reviewed` is required).
3. The HSM signs the manifest; it is published. (For a development key on disk,
   `release_manifest.py sign` opens a passphrase-encrypted PEM with
   `$VEIL_SIGNING_KEY_PASSPHRASE`; a passphrase is never taken on the command line.)
4. After `rollout_hold_hours`, the update is served. Anyone can run `release_manifest.py verify` against their own build in the meantime.
   Pass `--channel` and `--target` for the channel and platform you expect: the manifest names its own channel,
   so without `--channel` a manifest properly signed for alpha would also pass a release check.

## Security releases

An upstream Tor Browser security release has a 72-hour target to a VEIL
release. Missing it is handled as a security incident.

## Key compromise

Rotate the affected channel's keys from the offline backup, ship a browser
update that trusts only the new key, and publish an incident notice. The
procedure lives in `KEY-ROTATION.md` (to be written with the security engineer
before the first public release).
