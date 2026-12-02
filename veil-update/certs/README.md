# MAR certificates (public)

VEIL's key ceremony writes six public certificates here, DER X.509 with RSA
keys of at least 4096 bits, one primary and one secondary per channel, as
named in `../channels.json`:

| Channel | Primary | Secondary |
| --- | --- | --- |
| release | `release-mar.der` | `release-mar-secondary.der` |
| alpha | `alpha-mar.der` | `alpha-mar-secondary.der` |
| nightly | `nightly-mar.der` | `nightly-mar-secondary.der` |

Only certificates go here; the private keys stay in the HSM. Nothing in this
folder is invented: until the ceremony has run it holds only this README, and:

- `veil-browser/tools/cut_patches.py` does not cut patch 0005, so builds keep
  Tor Browser's certificates and cannot install a VEIL update;
- `veil-update/tools/update_xml.py` refuses to write an update.xml.

Once all six exist, `make patches` cuts 0005 (it refuses a partial set, PEM,
private keys, small keys, or a key used twice), and update_xml.py checks
every MAR against the channel's primary certificate with `tools/mar.py`.
