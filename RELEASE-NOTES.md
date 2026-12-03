# VEIL — release notes

Branch `build/veil-browser-12h`. Not released. Nothing here is merged to `main` or deployed; William does merges and deploys.
Newest first. Detail and check results for each change live in `PROGRESS.md`.

## Unreleased (3 December 2026 build round)

### Added
- **Geo ad and tracker blocking (patch 0008, pending review).** Off by default. Loads the signed geosite list only when the user turns it on, only if its SHA-256 matches `geo-lock.json`, and blocks only top-level ad and tracker navigations.
- **Clean-build gate scripts** run on the PC: `pytest veil-qa/tests`, `node --test veil-qa/tests/js`, patch lint, and the Android gate.
- **Android libraries `veil-ads` and `veil-hrvst`** with unit tests and lint: AdMob (TEST IDs only), Google UMP consent before any ad request, and the HRVST sender that stays idle until an endpoint is configured.
- **Store-launch checks in the test suite** (`veil-qa/tests/test_store_launch.py`): the iOS privacy manifest declares its data, no ATT prompt or tracking identifier, UMP runs before the ad SDK, Settings has account deletion and a privacy link, "Create a Cumulus ID" uses `prompt=create` with PKCE, and Cognito is not offered.

### Changed
- **Windows hosts produce the same bytes as Linux.** UTF-8 and LF in every text read and write; `.gitattributes` keeps LF on checkout.
- **Patch 0002 treats `about:veil-home` like Tor Browser's start page** so updates no longer open Tor's page.
- **Patch 0003 extends the anonymity guard** to `network.dns.disabled` and `network.http.http3.enable`.
- **Patch 0007 (VPN pre-flight)** refuses to dial while local DNS or HTTP/3 is on.
- **Tor-mode search** uses Google's clearnet search over Tor. No `.onion` host is hard-coded. No official Google onion search service could be verified on 2 December 2026.

### Removed
- **Amazon Cognito** is not offered anywhere in the repository (store rules §0). No user record was touched.
- **Non-Google search engines.** Only Google is offered as the search engine.

### Known limits
- No Android app shell exists in this repository yet. `veil-ads` and `veil-hrvst` are library modules; there is no APK to install or launch.
- The reproducible build (`veil-build/build.sh`, `compare_builds.py`) and the MAR certificate ceremony (patch 0005) need VEIL's Linux build hardware.
- Production AdMob IDs are not in the repository. Release builds refuse TEST IDs and show no ads until they are supplied.
- HRVST always-on collection needs William's decision (store rules §5) before a store build. The code is unchanged.
- Chrome parity: profiles, password-manager sync, Chrome Sync, Translate, Lens and Safe Browsing stay "not copied" on purpose (`veil-browser/CHROME-PARITY.md`). They would link sessions or send data outside Tor. This differs from the literal round brief and needs William's confirmation.
