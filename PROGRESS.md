# VEIL Browser — progress

Branch `build/veil-browser-12h`. Newest first. Each entry says what changed and how it was checked.

## Ship checklist (kept current; see RELEASE-NOTES.md for the change list)

**Done and verified on DESKTOP-TUMOL3M, 3 December 2026 (Europe/Moscow):**

- [x] `apps/android`: `./gradlew assembleDebug testDebugUnitTest lintDebug` passes.
- [x] `pytest veil-qa/tests`: 278 passed, 3 skipped (the e2e tests need the 16.0.3 upstream trees).
- [x] `node --test veil-qa/tests/js`: 238 passed, 1 skipped, 0 failed.
- [x] Patch lint: `veil_patches.py lint veil-browser/patches` passes.
- [x] CI on `build/veil-browser-12h` (`VEIL checks`): last run green at 04:20 UTC.
- [x] Cognito not offered (store rules §0), guarded by `test_cognito_is_not_offered_anywhere`.
- [x] Google is the only search engine; Tor-mode search uses clearnet Google, no hard-coded onion host.
- [x] HRVST collector in `infinitum-common/static/hrvst-usage.js` matches the official file (CRLF only). Browser sender `VeilHRVST.sys.mjs` stays idle until the signed registry carries an endpoint.
- [x] AdMob uses only Google TEST IDs, labelled TEST.
- [x] iOS privacy manifest, UMP ordering, Settings deletion and privacy link, Create Cumulus ID with `prompt=create` (tests).
- [x] Release notes: `RELEASE-NOTES.md`.

**Not verified here (needs a host or an account this PC does not have):**

- [ ] Reproducible build on Linux (`veil-build/build.sh`, `compare_builds.py`).
- [ ] Upstream e2e tests (`VEIL_UPSTREAM_SUBSET`, `VEIL_UPSTREAM_TBB`).
- [ ] Fresh-checkout install from a clean clone (the gates above ran in the existing worktree).
- [ ] Android app shell with `targetSdk` 35 and `bundleRelease` (no app module exists yet; `veil-ads` and `veil-hrvst` are libraries).
- [ ] iOS and macOS builds (no Swift toolchain on Windows; runs in the Apple workflow).

**Needs William (not invented here; also in `_WILLIAM-6H-QUEUE.md`):**

- [ ] Decide HRVST always-on collection for store builds: consent gate, or ship without it (store rules §5).
- [ ] Production AdMob app and ad unit IDs. Release builds refuse TEST IDs.
- [ ] Confirm the Chrome-parity exclusions in `veil-browser/CHROME-PARITY.md` (profiles, password-manager sync, Chrome Sync, Translate, Lens, Safe Browsing), which differ from the literal round brief.
- [ ] Upstream MAR certificates (patch 0005): key ceremony, six certificates into `veil-update/certs`.
- [ ] Reviews: each pending patch needs its `Reviewed-by:` trailers (two for `network`).
- [ ] Cumulus ID `provider=google|apple` hint and an ID server redeploy (infinitum-nexus; the live server still lists Amazon Cognito).
- [ ] Merges and deploys. Nothing was merged to `main` or deployed.

**Sign-in and store gaps still open:**

- [ ] Direct "Continue with Google" and "Sign in with Apple" buttons wait for the Cumulus ID provider hint. Until then, the sign-in screens must name Google and Apple (store rules §1). The Apple app's Settings already names them (`VeilCopy.signInProviders`, "Use your Cumulus ID, Google or Apple account", shown when signed out, `apps/apple/Veil/LibraryViews.swift`). Show a provider only when `GET <issuer>/api/auth/providers` returns it.
- [ ] Account deletion in the Android app waits for the app shell.

## 3 December 2026 (Europe/Moscow), 12-hour build window: gate pass, secret scan and open decisions (Haiku session, DESKTOP-TUMOL3M)

Gates run from `_wt-veil-browser-12h` on `build/veil-browser-12h` before this entry was committed:

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `veil_patches.py lint veil-browser/patches` | 0 patches, 0 failures |
| `apps/android`: `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (exit 0) |
| Device install and launch (`adb devices`: TECNO KM4 14840705AJ005129 attached) | Not applicable: no Android app module exists, only the AAR libraries `veil-ads` and `veil-hrvst`, so there is no APK to install. |
| Last CI run on the branch (`VEIL checks`, 08:09 UTC) | success |

Scans, no code change needed:

- **Secrets:** `git grep` for AWS keys, private-key blocks, `sk-`, `xox`, `ghp_` and Google `AIza` keys found nothing in tracked files. The `XXX` hits are base85 noise inside the pending patch files.
- **Stubs:** no TODO, FIXME or placeholder screen in tracked source outside the logs.
- **Cognito:** still only in the guard test, RELEASE-NOTES.md and this log (store rules §0).

Decisions that stay open, not changed in code this pass:

- **HRVST always-on collection conflicts with the store rules.** The 3 Dec round brief asks for always-on, no-opt-in HRVST collection in every product. `STORE-LAUNCH-RULES.md` §5 says not to add new no-consent collection until William decides. The collector and hook stay as they are: they remain idle because no signed `/v1/usage` endpoint is configured. Queued in `_WILLIAM-6H-QUEUE.md`.
- **Chrome parity exclusions** (profiles, password-manager sync, Chrome Sync) remain "Not copied" in `veil-browser/CHROME-PARITY.md`, as the 3 Dec entries above record.
- **Android app shell** (targetSdk 35, `bundleRelease`) is still not built. It needs William's decision on how Android gets Tor first (queued).
- **Cumulus ID `provider=google|apple` hint** lives in infinitum-nexus, not this repo. Not changed here.

No product code changed in this pass.

## 3 December 2026 (Europe/Moscow), 12-hour round: fifth gate pass, fresh-clone check and Android shell blocker (Haiku session, 11:05 MSK)

Fresh clone of `build/veil-browser-12h` at e44f1eb into a scratch directory (no untracked files needed):

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `veil_patches.py lint veil-browser/patches` | 0 patches, 0 failures |
| `bash -n veil-build/bootstrap.sh`, `bash -n veil-build/build.sh` | OK |
| `bash apps/apple/scripts/test_logic.sh` (Makefile `apple-logic`) | Not run to completion on this Windows PC: the script downloads a Swift 6.4.2 toolchain (about 1 GB) and the download failed with a TLS error. It belongs on the Linux CI runner. Not verified here. |

Android shell (store rules §4, `targetSdk` 35 and `bundleRelease`) is still not built, and this pass did not build it. The only Android modules are the libraries `veil-ads` and `veil-hrvst`. A shell that loads web pages in a WebView would browse the clearnet, which breaks VEIL's rule that every connection goes over Tor with no direct fallback. The shell therefore needs a decision from William on how Android gets Tor (for example, a bundled Tor client, or shipping Android later) before any code is written. Queued in `_WILLIAM-6H-QUEUE.md`. No placeholder shell was added.

No product code changed in this pass.

## 3 December 2026 (Europe/Moscow), 12-hour round: fourth gate pass (Haiku session, store-rules audit)

Gate run from this worktree before this entry was committed:

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `apps/android`: `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| Android device install and launch (`adb devices`: one device attached) | Not run: `veil-ads` and `veil-hrvst` are AAR libraries with no app module, so there is no APK to install or launch. Logcat FATAL check not applicable. |

Store-rules audit against `STORE-LAUNCH-RULES.md`:

- **§0 Cognito:** no sign-in path, provider entry, `COGNITO_*` setting or Amplify/Cognito dependency left. The only mentions are the guard test, RELEASE-NOTES.md and this log.
- **§1 Sign-in:** Settings names Google and Apple (see the corrected note above). No app-local Google or Apple SDK.
- **§3 iOS privacy:** one app target (`app.infinitumveil.browser`), and its `PrivacyInfo.xcprivacy` is in the Resources build phase.
- **Android app shell (§4):** still missing. No `targetSdk` 35 app module and no `bundleRelease` exist. Creating the module is a product decision and stays open.
- **§5 HRVST consent:** no change. HRVST code is unchanged and the consent decision is still with William (queued).

No product code changed in this pass. The round brief's items were already done in earlier passes (Cognito removal, AdMob TEST IDs, HRVST collector and idle sender, Google-only search with the clearnet Tor fallback, and the Chrome parity table).

## 3 December 2026 (Europe/Moscow), 12-hour round: third gate pass and open-item triage (Haiku session, 09:50 MSK)

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 239 tests: 238 pass, 0 fail, 1 skipped |

Triage of the round brief against the tree, no product code changed in this pass:

- **Cognito (store rules §0):** removed. Only RELEASE-NOTES.md, this log and the guard test `test_cognito_is_not_offered_anywhere` mention it.
- **AdMob:** Google TEST IDs only (App `ca-app-pub-3940256099942544~3347511713`, banner and interstitial test units), labelled TEST. Release builds refuse them. No production or sister-product unit is in the tree.
- **HRVST collector:** `infinitum-common/static/hrvst-usage.js` matches the official collector. The VEIL sender `veil-browser/src/VeilHRVST.sys.mjs` (app `veil-browser`) stays idle until the signed registry carries an endpoint. No host is invented. Store rules §5 consent decision is still open with William.
- **Google-only search:** in place. Tor-mode search uses clearnet Google (`veil-browser/src/VeilSearch.sys.mjs`); no `.onion` host, per the 2026-12-02 check.
- **Chrome clone (HAS_CHROME_CLONE=1):** the parity table is in `veil-browser/CHROME-PARITY.md`. Items that would link sessions or send data outside Tor (profiles, password autofill, Chrome Sync, Translate, Lens, Safe Browsing) stay "Not copied" on purpose. William should confirm this exclusion list.
- **Android app shell:** not built. The repo has `apps/android/veil-ads` and `apps/android/veil-hrvst` only, both AAR libraries, so there is no `targetSdk` 35 app module, no `bundleRelease`, and no in-app account deletion on Android. A new app module is a product decision, so it is left open.
- **Cumulus ID `provider=google|apple` hint:** lives in infinitum-nexus (`packages/cid`), not in this worktree. Not changed here. Needs that repo and an ID server redeploy (William's OK).

Still open (also in `_WILLIAM-6H-QUEUE.md`): Android app shell, Swift/Xcode builds on a Mac, production AdMob IDs, HRVST consent gate (store rules §5), the Cumulus ID provider hint and redeploy, the MAR key ceremony, and merges or deploys.

## 3 December 2026 (Europe/Moscow), 12-hour round: gate re-run (Haiku session, _wt-veil-browser-12h, second pass)

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 upstream trees) |
| `node --test veil-qa/tests/js` | 239 tests: 238 pass, 0 fail, 1 skipped |

Checked this pass: Cognito has no code path (guard test in `veil-qa/tests/test_store_launch.py`); AdMob uses only Google TEST IDs; HRVST browser collector stays idle without a signed endpoint. No product code changed. Open items are unchanged and need William, another repo, or a Mac: the Cumulus ID `provider=` hint (infinitum-nexus, plus an ID server redeploy that needs his OK), the Android app shell, Swift/Xcode builds, production AdMob IDs, the HRVST consent-gate decision, and merges or deploys.

## 3 December 2026 (Europe/Moscow), 12-hour round: gate re-run (Haiku session, worktree _wt-veil-browser-12h)

| Check | Result |
| --- | --- |
| `python -m pytest veil-qa/tests -q` | 278 passed, 3 skipped (e2e need the 16.0.3 upstream trees) |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (35s) |
| Leftover-engine scan (`git grep`) | Only test assertions and the Bing ad-tracking host in `ContentRules.swift` (a content blocker, not a search engine) |
| Cognito scan | Only the guard test `test_cognito_is_not_offered_anywhere` |
| Device install and launch | Not run this session: the Android modules are libraries with no APK |

Still open for store launch (no code change in this entry): the Android app shell (targetSdk 35, `bundleRelease`, in-app account deletion), the HRVST consent-gate decision (store rules §5), the Cumulus ID `provider=` hint, production AdMob IDs, and merges and deploys (William).

## 3 December 2026 (Europe/Moscow), 12-hour round: fresh gate run (start of round)

| Check | Result |
| --- | --- |
| `python -m pytest veil-qa/tests -q` | 278 passed, 3 skipped (e2e need the 16.0.3 upstream trees) |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (29s) |
| Cognito scan (`git grep -i cognito`) | Only the guard test in `veil-qa/tests/test_store_launch.py` and the logs |
| Device install and launch | No Android APK module exists (`veil-ads` and `veil-hrvst` are libraries), so no install or FATAL EXCEPTION check applies |

No product code changed in this entry. Still open, as in the ship checklist above: HRVST consent gate decision, production AdMob IDs, the Cumulus ID provider hint, and merges and deploys (William).

## 3 December 2026 (Europe/Moscow), 8-hour session, clean-build gate and store-rules audit (04:03 MSK)

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (26s; 2 tasks executed, 80 up to date) |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| Device (`adb devices`) | TECNO KM4 attached (14840705AJ005129); the Android modules are libraries with no APK, so no install, launch or FATAL EXCEPTION check applies |

Audit against the round brief and STORE-LAUNCH-RULES.md (no product code changed this session; each item was already in the tree):

- **Cognito (§0):** no tracked sign-in path, provider entry, COGNITO_* setting or dependency remains. The only tracked
  mentions are the guard in `veil-qa/tests/test_store_launch.py` and this log.
- **Search (HAS_GOOGLE_ONLY=1):** no DuckDuckGo, Bing or Yahoo search URL is left in `veil-browser`, `veil-chrome` or the
  Apple and Android app sources. Tor-mode search still uses the clearnet Google Search URL over Tor, because no official
  Google onion search service could be verified. No `.onion` host is hard-coded.
- **Sign-in (§1):** the apps offer Sign in with Cumulus ID and Create a Cumulus ID, and name Google and Apple in the copy.
  They add no app-local Google or Apple SDK. The direct Google and Apple buttons and the `/api/auth/providers` check still
  wait on the Cumulus ID `provider=` hint in infinitum-nexus `packages/cid`, which is outside this repo. Live server
  gap, unchanged: id.cumuluscloud.app still runs an older build and Apple is off until its credentials are set.
- **Account deletion (§2):** the Apple Settings and Android docs carry Delete account, and `veil-chrome/site/account/delete`
  is the public deletion page.
- **Privacy (§3):** `PrivacyInfo.xcprivacy` declares the collected types and reason CA92.1. ATT is not requested, and ads
  use non-personalized mode until consent. `docs/play-data-safety.md` exists. `ITSAppUsesNonExemptEncryption` is true in
  `apps/apple/Veil/Info.plist`, because the Tor binary carries TLS.
- **AdMob:** Google TEST IDs only (app `ca-app-pub-3940256099942544~3347511713`, banner `/6300978111`, interstitial
  `/1033173712`), each marked TEST in code and docs. UMP runs before the first ad request. No production unit was reused.
- **HRVST:** the official collector is unchanged in `infinitum-common/static/hrvst-usage.js`. Endpoints stay unset, so
  collection is idle. The always-on collection has no consent gate yet. Store rules §5 is William's decision, so nothing was
  removed or added.

Still open, not changed here: the Cumulus ID `provider=` hint and the ID server redeploy (needs William's OK); the VEIL
Android app shell (GeckoView) is not in this repo, so there is no APK and no `targetSdk` to set; production AdMob IDs; the
Google Play Console account; the Apple `.p8` deploy step; and William's HRVST consent-gate decision.

## 3 December 2026 (Europe/Moscow), 12-hour round, Android test gate and audit of the round brief

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (26s; 2 tasks executed, 80 up to date) |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| Device (`adb devices`) | TECNO KM4 attached (14840705AJ005129); the Android modules are libraries with no APK, so no install, launch or FATAL EXCEPTION check applies |

Audit against the round brief (no product code changed this round; each item was already in the tree):

- **Cognito (store rules §0):** the only tracked references are this log and the `veil-qa/tests/test_store_launch.py` guard.
- **HRVST:** the official collector is in `infinitum-common/static/hrvst-usage.js`; VEIL uses app id `veil-browser`; the
  endpoint comes from config and stays unset, so collection is idle. No production host or secret was added. The
  always-on collection still has no consent gate (store rules §5, William's decision).
- **AdMob:** Google TEST IDs only, marked TEST; UMP runs before the first ad request.
- **Google-only search (HAS_GOOGLE_ONLY=1):** Tor-mode search uses `https://www.google.com/search` over Tor. No official
  Google onion search has been verified, so no `.onion` host is hard-coded. This fallback is a clearnet Google address
  reached over Tor, not an onion service.
- **Chrome parity (HAS_CHROME_CLONE=1):** the parity table from the earlier entries still applies; no new Chrome surface was added this round.

Still open, not changed here: a Linux build host and the MAR key ceremony; the VEIL Android app shell (GeckoView) is not in
this repo, so there is no APK to launch; production AdMob IDs; the Cumulus ID `provider=` hint (infinitum-nexus); and
William's HRVST consent-gate decision.

## 3 December 2026 (Europe/Moscow), 12-hour round, gate re-run after the store-rules and HRVST briefs (04:59 MSK)

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (1m 08s); both libraries (`veil-ads`, `veil-hrvst`) |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| `veil_patches.py lint veil-browser/patches` and `bash -n` on the bootstrap and build scripts | 0 failures |
| `apps/apple/scripts/test_logic.sh` | Not runnable on this Windows box: the script downloads the Linux Swift 6 toolchain (`download.swift.org/.../ubuntu24.04`) and the download failed (curl exit 56, TLS close). It is a Linux CI check. Re-run on the Linux runner. |
| `make` | Not installed on this machine; its steps were run one by one, as above. |
| Device (`adb devices`) | TECNO KM4 attached; the Android modules are libraries with no APK, so nothing to install or launch and no FATAL EXCEPTION check applies |

Audit against the store launch rules and the HRVST brief (no product code changed this round):

- **Cognito (§0):** no tracked source file mentions Cognito except `veil-qa/tests/test_store_launch.py` (the guard) and this log.
- **HRVST:** the Android `HrvstUsage` posts `/consents { app }` on sign-in and `/events` in batches with the Cumulus ID bearer
  token; the Apple `HRVSTUsage` and the desktop `VeilHRVST` do the same. Endpoints come from config and stay unset, so
  collection stays idle. The consent gate is still open (store rules §5); no collection was added or weakened.
- **AdMob:** Google TEST IDs only; UMP runs before the first ad request (`VeilConsent`, `VeilAds`). No production unit IDs.
- **Privacy manifest (§3):** `PrivacyInfo.xcprivacy` declares the collected data types and the UserDefaults reason CA92.1.
  A search of the Swift sources found no other required-reason API (file timestamps, boot time, disk space) in use.
- **Android SDK level:** the two libraries have `compileSdk 35`, `minSdk 24`. No app shell exists, so `targetSdk` is not set anywhere yet.

Still blocked, not changed here (same as the previous entries):

- **Cumulus ID `provider=google|apple`** is in infinitum-nexus `packages/cid`, outside this repo.
- **VEIL Android app shell (GeckoView)** is not in this repo, so there is no APK to install, launch or give a `targetSdk`.
- **HRVST consent gate** (store rules §5) is William's decision.
- **Production AdMob IDs**, the Google Play Console account, the Apple `.p8` deploy step, and `ITSAppUsesNonExemptEncryption` are William's to supply.

## 3 December 2026 (Europe/Moscow), 12-hour round, gate re-run and audit against the round brief (04:30 MSK)

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| Device (`adb devices`) | TECNO KM4 attached; the Android modules are libraries with no APK, so nothing to install or launch and no FATAL EXCEPTION check applies |

Audit of the round brief against the tree (no product code changed; each item was already in place and was re-checked):

- **Cognito:** no tracked source path outside `PROGRESS.md` and the `test_store_launch.py` guard mentions it.
- **HRVST:** `infinitum-common/static/hrvst-usage.js` is byte-identical (CRLF ignored) to the official collector. VEIL
  Browser uses app id `veil-browser`, and `VeilHRVST.sys.mjs` takes its endpoint from config. No endpoint is set, so
  collection stays idle; no production host or secret was added. `track()` hooks cover launch, sign-in, tabs, bookmarks,
  history clear, app panel and new circuit (desktop glue, Android `VeilUsage`, Apple `BrowserModel`).
- **AdMob:** only Google TEST IDs (App `ca-app-pub-3940256099942544~3347511713`, banner `…/6300978111`, interstitial
  `…/1033173712`) in the Android and Apple sources. `AdPolicy` and `VeilAds` refuse TEST IDs in a release build. No
  production unit IDs and no sister-product units were added.
- **Google-only search:** patch 0010 and `VeilSearch.sys.mjs` use only `https://www.google.com/search`. Tor mode uses the
  same clearnet Google address over Tor. A web check on 3 Dec 2026 found no official Google onion search service, so no
  `.onion` host is hard-coded.
- **Store rules §0 (Cognito):** removed; the guard test stays.
- **Store rules §2 (account deletion):** iOS Settings > Account has Delete account; `veil-chrome/site/account/delete` is the public URL.
- **Store rules §3 (privacy):** `apps/apple/Veil/PrivacyInfo.xcprivacy` is present; `ITSAppUsesNonExemptEncryption` is `true`
  in `apps/apple/Veil/Info.plist`. The export-compliance answer for VEIL's encryption is William's call and is not changed here.
- **Store rules §1 (Google and Apple):** the apps show the text "Use your Cumulus ID, Google or Apple account" and no
  direct Google or Apple button. The `provider=` hint on Cumulus ID authorize is not in this repo (see below), so no
  direct button was added.

Still blocked, not changed here:

- **Cumulus ID `provider=google|apple`** belongs in infinitum-nexus `packages/cid`, which is outside this worktree.
  `cumulus-id/server.mjs` here is a local OIDC prototype with no social login, so it was not changed.
- **HRVST consent gate** (store rules §5) is William's decision. Builds that would need one: the Android `veil-hrvst`
  library (`VeilUsage`), the iOS `HRVSTUsage` sender, and the VEIL desktop browser side panel.
- **VEIL Android app shell** (GeckoView) is not in this repo, so there is no APK to install or launch.
- **Production AdMob IDs**, the Google Play Console account, and the Apple `.p8` deploy step are William's to supply.

## 3 December 2026 (Europe/Moscow), 12-hour round gate, HRVST collector check

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (1m 51s) |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| `node --test veil-qa/tests/js/` | 239 tests: 238 pass, 0 fail, 1 skipped |
| Device (`adb devices`) | TECNO KM4 attached; Android modules are libraries with no APK, so nothing to install or launch and no FATAL EXCEPTION check applies |

- HRVST: `infinitum-common/static/hrvst-usage.js` is byte-identical to the official collector
  (`_wt-hrvst-claude-8h/src/collector/hrvst-usage.js`) once CRLF line endings are ignored. No endpoint is set, so
  collection stays idle; no production host or secret was added.
- Cognito: no tracked source path contains `cognito` outside `PROGRESS.md` and the `test_store_launch.py` guard.
- AdMob: only Google TEST IDs in the Android and Apple sources; no production unit IDs.
- Search and Chrome parity: unchanged from the earlier entries (patches 0010 and 0011).

No product code changed this round; this entry records the gate re-run only. Open items are unchanged: a Linux build
host, the MAR key ceremony, production AdMob IDs, a VEIL Android app, William's HRVST consent-gate decision (see
"Store review gap" above), and the Cumulus ID `provider=` authorize hint in infinitum-nexus.

## 3 December 2026 (Europe/Moscow), Cognito-absent regression test

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `node --test veil-qa/tests/js/` | passed (no failures) |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| Device | TECNO KM4 attached; Android modules are libraries with no APK, nothing to install or launch |

Store rules section 0: the repo has no Cognito/Amplify sign-in path, setting or dependency. `test_store_launch.py` now fails if
`cognito`, `aws-amplify` or `COGNITO_` appears in any tracked source file (outside `work/` scratch and this log).

## 3 December 2026 (Europe/Moscow), gate re-run, 12-hour round

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `node --test veil-qa/tests/js/` | 238 passed, 1 skipped |
| `pytest veil-qa/tests` | 277 passed, 3 skipped (e2e need the 16.0.3 trees) |
| Device | TECNO KM4 attached; Android modules are libraries with no APK, so nothing to install or launch |

No code change. AdMob (TEST IDs, UMP), HRVST (`veil-browser`), Google-only search (Tor mode uses clearnet Google over Tor; no
official onion exists) and the Chrome parity table are all in place. No TODO/FIXME left in the tree, no Cognito path.
Open items are unchanged and need a Linux build host, the MAR key ceremony, or a GeckoView app this repo does not contain.

## 3 December 2026 (Europe/Moscow), store launch rules (consent, deletion, privacy)

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `pytest veil-qa/tests` | 277 passed, 3 skipped (e2e need the 16.0.3 trees) |
| Device | TECNO KM4 attached; Android modules are libraries with no APK, nothing to install or launch |

- Android: `VeilConsent` (Google UMP 3.1.0) runs before any ad request; `VeilAds.start(activity)` waits for `canRequestAds`.
  `apps/android/docs/play-data-safety.md` records data types, permissions, deletion and the target-API/bundle rules.
- iOS: `PrivacyInfo.xcprivacy` declares account, usage, ad data and required-reason APIs; UMP before the ad SDK; no ATT
  prompt (non-personalized ads only); Settings > Account has Delete account and a privacy link; sign-in stays Cumulus ID
  (`prompt=create` for Create a Cumulus ID) and names Google and Apple; no app-local Google/Apple SDK login.
- Web: `veil-chrome/site/account/delete/index.html` is the public deletion URL Play needs.
- **Store review gap (William's decision pending):** HRVST always-on collection (`veil-hrvst` on Android, the HRVST
  client in the iOS app and the browser side panel) has no consent gate. App Store 5.1.1/5.1.2 and Play's User Data policy
  would need one in front of `VeilUsage` / the iOS usage sender. Code left unchanged; no new collection added.
- Google and Apple direct buttons stay hidden until Cumulus ID accepts `provider=` on authorize and
  `/api/auth/providers` lists them. No client IDs or keys were invented.

## 3 December 2026 (Europe/Moscow), stale comment in VeilAds

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `pytest veil-qa/tests/test_android_ads.py` | 4 passed |

`VeilAds.java` header no longer says nothing was compiled or run; it now matches the README. Comment only.

## 3 December 2026 (Europe/Moscow), gate re-run at session start

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `node --test veil-qa/tests/js/` | 238 passed, 1 skipped |
| `pytest veil-qa/tests` | 268 passed, 3 skipped (the e2e tests need the 16.0.3 trees) |
| Device | TECNO KM4 attached; Android modules are libraries with no APK, so nothing to install or launch |

No code change. Branch was in sync with origin. Open items are unchanged (see "Still open" below): they need a Linux build host,
the MAR key ceremony, or a Fenix/GeckoView app that this repo does not contain.

## 3 December 2026 (Europe/Moscow), more Chrome names (patch 0011 recut)

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `node --test veil-qa/tests/js/` | 237 passed, 1 skipped |
| `pytest veil-qa/tests` (16.0.3 trees set, `VEIL_REPLAY_0001`) | 271 passed, incl. all 3 e2e: committed series equals a fresh cut |
| Device | Android modules are libraries with no APK: nothing to install or launch |

`chrome://about`, `chrome-urls`, `policy`, `plugins`, `components`, `credits`, `terms`, `gpu` and `accessibility` now open
the matching `about:` page. Pages Tor Browser turns off (`about:telemetry`, crash reports) are deliberately not mapped.

## 3 December 2026 (Europe/Moscow), QA test repairs after the androidTest commit

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL |
| `node --test veil-qa/tests/js/` | 237 passed, 1 skipped |
| `pytest veil-qa/tests` | all passed (3 skipped) |
| Device (`adb devices`) | TECNO KM4 attached; libraries only, still no APK to launch |

`test_android_ads.py`: the plain-`javac` policy test no longer compiles `androidTest` sources (they need the Android SDK),
and the "no keystore/APK" scan ignores gitignored `build/` outputs (the androidTest APK Gradle builds is not committed).

## 3 December 2026 (Europe/Moscow), Android libraries tested on the connected device

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug connectedDebugAndroidTest` | BUILD SUCCESSFUL; `connectedDebugAndroidTest` ran on TECNO KM4 (Android 15): 1 test in `veil-ads`, 2 in `veil-hrvst`, all passed |

New `androidTest` sources: `VeilUsageDeviceTest` (facade, consent then events with Bearer, idle without endpoint, on ART) and
`AdsManifestDeviceTest` (the merged manifest carries only Google's TEST App ID and TEST units). These are instrumentation
tests of the libraries; no app was invented. There is still no VEIL Android APK (no GeckoView/Fenix patch in this repo), so
launch/logcat checks of an app remain open.

## 3 December 2026 (Europe/Moscow), HRVST facade for the Android app

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL; 3 new JUnit tests for `VeilUsage` (15 across both modules), lint clean |
| `pytest veil-qa/tests/test_android_ads.py` | 4 passed |
| Device | Libraries only, no APK: nothing to install or launch |

`veil-hrvst/VeilUsage.java`: the single object the Android app calls (app id `veil-browser`). Same action names as the
iOS app (`sign_in`, `new_tab`, `close_tab`, `app_open`, `bookmark_add`, `new_circuit`, ...), every network step on the
app's background executor, `create(...)` wires `TorTransport`. No on/off switch; idle until the app passes an https
`/v1/usage` endpoint and a Cumulus ID token source. No host invented.

## 3 December 2026 (Europe/Moscow), HRVST over Tor on Android

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL; 12 JUnit tests (3 new for `TorTransport`), lint clean |
| `pytest veil-qa/tests` / `node --test veil-qa/tests/js/` | 268 passed, 3 skipped / 237 passed, 1 skipped, before this change |
| Device | Android modules are libraries with no APK: nothing to install or launch |

`veil-hrvst/TorTransport.java`: the `HrvstUsage.Transport` VEIL must use. HttpURLConnection through VEIL's Tor
SOCKS proxy, host name left unresolved (proxy does the DNS, checked by a SOCKS 5 stub that records the name),
Bearer header, no redirects, null on network failure, never a direct fallback (test with a dead proxy).

## 3 December 2026 (Europe/Moscow), HRVST sender on Android

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL; 4 new JUnit tests for `HrvstUsage` plus the earlier ones, lint clean |
| Device | `adb devices` shows one device, but the Android modules are libraries with no APK, so nothing to install or launch |

`veil-hrvst/HrvstUsage.java`: the sender (POST `/consents` once per sign-in, then `/events` in batches of up to 100,
Cumulus ID bearer, retry/drop outcomes, queue cap, `forget()` on sign-out/New Identity). Always on, no switch. Idle
until an https `/v1/usage` endpoint and a token exist; no host invented. The transport is injected: the app must route it
through VEIL's Tor proxy.

## 3 December 2026 (Europe/Moscow), later

### Android Gradle build for the AdMob layer

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL; `VeilAds.java` now compiles against play-services-ads 23.6.0; 1 unit test (policy and pacer checks), 0 failures; lint clean |
| `pytest veil-qa/tests/test_android_ads.py` | 4 passed |
| Device | The library has no APK, so there is nothing to install; no app exists yet. |

`apps/android` is now a Gradle project (wrapper, library `veil-ads`). Build outputs, APKs and keystores are git-ignored.

New library `veil-hrvst` (`HrvstRules.java`): HRVST's collector rules in Java (name/app patterns, blocked-word key
filter, at most 8 props, send outcomes, https `/v1/usage` endpoint check), matching the iOS core. 4 JUnit tests pass;
`assembleDebug testDebugUnitTest lintDebug` for both modules: BUILD SUCCESSFUL. No sender, endpoint or token is wired
(no Android app yet; no production HRVST host is invented).

### Google-only search and Chrome addresses (patches 0010, 0011)

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 267 passed, 3 skipped (the three e2e tests, which pass separately) |
| `node --test veil-qa/tests/js/` | 237 tests (7 new in `chrome-address.test.mjs`), all pass |
| `test_bootstrap_e2e.py` (16.0.3 trees, `VEIL_REPLAY_0001`) | 3 passed: all 10 pending patches build, committed series matches a fresh cut |
| Android gate | No Android target in this repo (no Gradle project): nothing to build. `veil-ads` is checked by `test_android_ads.py`. `adb` is on the PATH; no device was needed. |

1. **Patch 0010 committed: Google is the only search engine** (`VeilSearch`). Tor mode uses
   Google's clearnet search over Tor: no official Google onion search service exists (checked
   2026-12-02), so no onion host is used or guessed.
2. **Patch 0011: Chrome's internal addresses** (`VeilChromeAddress`, `VeilChromeUrlbarProvider`).
   `chrome://settings`, `history`, `downloads`, `bookmarks`, `extensions`, `flags`, `version`,
   `inspect` and the rest of an allowlist open the matching VEIL page; passwords, sync, profiles
   and the Web Store show a reason and open nothing. Other `chrome://` addresses are untouched.
3. **`veil-browser/CHROME-PARITY.md`**: staple-by-staple table of what the base already gives,
   what 0011 adds, and what is deliberately not copied for anonymity.

## 3 December 2026 (Europe/Moscow)

### Android AdMob layer (TEST IDs)

- New `apps/android/veil-ads`: `AdPolicy` and `InterstitialPacer` (plain Java ports of the iOS
  rules), `VeilAds` (AdMob adapter: banner, paced interstitial, `npa=1`, muted) and a manifest
  fragment with Google's TEST IDs. Checked: `veil-qa/tests/test_android_ads.py` (3 passed; the
  Java test compiles with the JDK and runs). `VeilAds.java` is **not compiled**: there is no
  Android build here. HRVST on Android is not ported (no app yet). No production ID added.

## 2 December 2026 (Europe/Moscow)

### Late session: audit of AdMob and HRVST coverage

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 257 passed, 3 skipped (the three e2e tests) |
| `node --test veil-qa/tests/js/` (`VEIL_HRVST_REPO` set) | 222 passed, 1 skipped |
| `bash -n` on `veil-build/*.sh` | ok |
| Patch lint, pending | 8 patches; the only failures are the missing `Reviewed-by` trailers listed below |

No code change was needed this round. What was checked:

- **HRVST**: `infinitum-common/static/hrvst-usage.js` is byte-identical to
  `src/collector/hrvst-usage.js` in the HRVST worktree (same blob hash; the
  worktree's only local change is `src/harvest.ts`, not the collector). Every
  VEIL surface that exists uses it or a word-for-word port: side-panel apps
  (SCALVS.ai, /CNDCTR/), desktop (patch 0009), iOS (`HRVSTUsage.swift`).
- **AdMob**: iOS has the banner and the interstitial with Google's TEST IDs
  (see the night session below). **There is no Android target in this
  repository** (no Gradle project, manifest or GeckoView/Fenix patch), so
  Android AdMob has nothing to attach to yet. When the Android build is added,
  use the same TEST IDs (App `ca-app-pub-3940256099942544~3347511713`, Banner
  `.../6300978111`, Interstitial `.../1033173712`), the same `AdPolicy` rule
  (no TEST IDs in release) and the same placement (one banner on the start
  page, an interstitial on a new tab, at most every fourth, 3 minutes apart).
  No production AdMob ID exists in this tree.

### Evening session: HRVST key filter caught up with the collector

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 255 passed, 3 skipped (the three e2e tests) |
| `test_bootstrap_e2e.py` with the 16.0.3 trees | 3 passed: `bootstrap.sh --pending` builds all 8 patches, and the committed series matches a fresh cut |
| `node --test veil-qa/tests/js/` | 221 passed, 1 skipped |
| Patch lint, pending | 8 patches, 0 failures |

1. **Desktop and iOS now drop the same keys as HRVST's collector.** HRVST
   changed its key filter (`ee5b86d`, "collector filter matches the
   server") to a word list, blocked as whole words between underscores and,
   for words of four letters or more, anywhere in a key (`firstname`,
   `homeaddress`, `devicemodel`, `username_len_bucket`). The side panel
   already used the new collector; `VeilHRVST.sys.mjs` (patch 0009, cut again)
   and `HRVSTUsageCore.swift` still had the old regex. Both now copy the list
   word for word. VEIL's own keys (`app`, `tabs`, `ok`, `status`, `source`,
   `platform`) are unaffected.
   - New tests compare both word lists with the shipped collector
     (`hrvst.test.mjs`, `test_apple_hrvst.py`), so they cannot drift again.
2. **`test_bootstrap_e2e.py`** expected the series to end at patch 0008; it
   now includes 0009. Run it with `VEIL_REPLAY_0001` set to the committed
   0001 patch path (not `1`).

### Afternoon session: HRVST usage in the side-panel apps

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 254 passed, 3 skipped (the three e2e tests) |
| `node --test veil-qa/tests/js/` | 220 passed, 1 skipped (7 new in `hrvst-panel.test.mjs`) |

1. **SCALVS.ai and /CNDCTR/ send usage to HRVST** with HRVST's official
   collector, copied unchanged to `infinitum-common/static/hrvst-usage.js`
   (git blob 2077f57, the same as `InfinitumCorp/hrvst`
   `src/collector/hrvst-usage.js`; the test pins its hash and, with
   `VEIL_HRVST_REPO` set, compares it to the HRVST checkout).
   - `HRVST_USAGE_ENDPOINT` (https, ending in `/v1/usage`; plain http only on
     loopback) names the server. A bad value stops the app at start. Unset,
     the apps hand out nothing and keep their CSP; set, only `connect-src`
     gains the HRVST origin.
   - The OIDC client keeps the Cumulus://ID access token, sealed
     (AES-256-GCM) in the session cookie. `GET /api/usage` gives it only to
     the signed-in person's own page, with its expiry; the collector stops
     when it expires.
   - App ids from HRVST's data inventory: `scalvs-ai` and `architect`.
     Events: `app.open` (`platform: veil-panel`), `ask` and `command` with
     only `ok`, `status` and `source` (`bar` or `panel`). Never the question,
     command, answer or a name.
   - Tests: real Cumulus://ID sign-in into SCALVS.ai, the token works at
     `/userinfo` and is not readable in the cookie; `panel.js` with the
     collector in a stand-in window sends `/consents` then `/events` with the
     bearer and nothing while signed out or unconfigured.
   - **Open for William:** same as below: no production HRVST host is in this
     repository, so nothing is sent until one is configured.

### Day session: HRVST usage on iOS and desktop

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 253 passed, 3 skipped (the three e2e tests) |
| `node --test veil-qa/tests/js/` | 213 passed (9 new in `hrvst.test.mjs`) |
| Patch lint, pending | 8 patches, 0 failures |
| Swift (`VeilLogic` tests, `xcodebuild`) | not run here (no Swift toolchain on Windows); `apple.yml` runs them |

1. **iOS app: HRVST usage** (`apps/apple/Veil/HRVSTUsage.swift`,
   `VeilLogic/HRVSTUsageCore.swift`). It follows HRVST's official collector
   (`src/collector/hrvst-usage.js`) and its README Usage API: `POST /consents`
   on sign-in, then `POST /events` in batches, with the Cumulus://ID access
   token, through the Tor-only `ProxiedFormPoster` (now also sends JSON with a
   bearer). Events: sign-in, tabs, circuits, side panel, app opens (registry
   id only), bookmarks, history clear, mail. Never an address, host, title or
   typed text. VEIL limits: nothing while signed out, New Identity drops the
   queue, flush when the app goes to the background. `PrivacyInfo.xcprivacy`
   declares Product Interaction (linked, not tracking, analytics). Tests:
   `HRVSTUsageCoreTests` (Linux), `HRVSTUsageTests` (XCTest),
   `veil-qa/tests/test_apple_hrvst.py` (5, from the source).
2. **Desktop browser: patch 0009 [chrome]** adds `VeilHRVST.sys.mjs` with the
   same rules, wired in `VeilBrowser` (tab opens, sign-in, New Identity) and
   `AboutVeilHomeParent` (panel opens, new circuit). `cut_patches.py` keeps
   HRVST lines out of 0002-0008; the series was re-cut against tor-browser
   a78fdb07 (16.0.3, subset imported from `work/subset-1603.tar`, 0001
   replayed). Note: `work/subset` holds an older upstream commit; do not
   cut from it.
   - **Open for William:** no production HRVST host is in this repository, so
     both apps stay idle until the signed registry gets
     `"hrvst": { "endpoint": "https://<host>/v1/usage", "app": "veil-browser" }`.
     Nothing was invented.

### Night session: AdMob on iOS, Xcode project generator on Windows

1. **Google AdMob in the iOS app** (`apps/apple`; the repository has no
   Android target). Google Mobile Ads 13.13.0 by SPM, pinned exactly with
   User Messaging Platform 3.1.0 in `Package.resolved`, linked for iOS only
   (`platformFilters = (ios, )`). One standard 320×50 banner on the start page
   between the app row and the footer, and an interstitial when a new tab
   opens (every fourth tab at most, three minutes apart; New Identity resets).
   No other UI changed. Non-personalized requests (`npa=1`), no ATT prompt,
   ads muted.
   - **IDs are Google's public TEST IDs**, marked TEST in
     `generate_project.py` (`VEIL_ADMOB_*` build settings → Info.plist).
     No production AdMob ID was in this tree and none was invented or copied
     from another product. `AdPolicy` (VeilLogic) refuses TEST IDs in a
     Release build, so Release shows no ads until production IDs replace them.
   - **Open decision for William:** the ad SDK's connections do not go over
     Tor (only the web view is proxied), so the ad server sees the device's
     IP. See `apps/apple/README.md`, "Ads".
   - Tests: `AdPolicyTests` (VeilLogic, Linux), `AdsTests` (app, XCTest),
     `veil-qa/tests/test_apple_project.py` (7 tests: generated project
     matches the committed one, only TEST IDs anywhere in the tree, Info.plist
     keys, SKAdNetwork id, exact pin, iOS-only filter). UI smoke tests launch
     with `VEIL_ADS_OFF` because they assert no web view exists.
2. **`generate_project.py` gave different object IDs on Windows.** It hashed
   `str(relative path)`, which has backslashes there, so a regeneration on a
   Windows host rewrote every ID in `project.pbxproj`. It now hashes the POSIX
   path; the committed project is byte-identical to the generator's output.

Not run here: `xcodebuild` (needs a Mac; the `apple.yml` job runs it).

### Evening session: Gate 4 update signing, patch 0005 tooling

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 237 passed, 3 skipped (the e2e tests, which skip without the upstream trees) |
| `test_bootstrap_e2e.py` with the 16.0.3 trees (`VEIL_REPLAY_0001` set) | 3 passed: committed series still matches a fresh cut |
| Patch lint, pending (browser) | 7 patches, 0 failures |

1. **MAR signatures are checked before an update is published.** New
   `veil-update/tools/mar.py` parses libmar's format (header, signature
   block, product info block, index; refuses unsafe index paths and
   truncation) and verifies the single RSA-PKCS1-SHA384 signature against
   the channel certificate, the MAR channel id `veil-infinitum-<channel>`
   and the product version. `update_xml.py build` refuses a MAR signed by
   another channel's key, for another channel id or version, unsigned, or
   when the channel certificate is missing. 9 + 5 tests, with MARs laid
   out as libmar writes them (`veil-qa/tests/_mar.py`).
2. **Patch 0005 [update] can be cut as soon as the key ceremony runs.**
   `cut_patches.py` inserts it when all six public certificates (primary
   and secondary per channel, named in `channels.json`) are in
   `veil-update/certs`: release and nightly replace Tor's certificates in
   `toolkit/mozapps/update/updater`, and alpha gets its own pair in the
   updater's `moz.build` (upstream shares release's). A partial set, PEM,
   private key, RSA key under 4096 bits or a key used twice stops the cut;
   with no certificates the series is unchanged. The upstream subset now
   carries the five files 0005 touches (blob ids at the 16.0.3 pin; the
   `moz.build` anchor was checked against upstream). No certificate is
   invented. 9 tests.
3. **Release manifests include nested build output.** `build.sh` keeps
   tor-browser-build's subfolders, but `release_manifest.py create` listed
   only top-level files. It now records every file by relative path, checks
   `build.sh`'s `sha256sums.txt` lists exactly those files and hashes, and
   `verify` refuses artifact names that could leave the folder.
4. **`update_xml.py`** no longer counts tor-browser-build's
   `*.incremental.mar` as a second complete update.
5. **`test_bootstrap_e2e.py`** cut from `upstream` in a clone, where only
   `origin/upstream` exists; it now uses that.

### Later session: 16.0.3, Gate 2 tooling, sign-in fixes

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `pytest veil-qa/tests` | 203 passed, 3 skipped (same three `test_bootstrap_e2e` tests) |
| `node --test veil-qa/tests/js/` | 192 passed |
| Patch lint, pending (browser, build) | 7 and 2 patches, 0 failures |
| `git am` of both pending series on Tor Browser 16.0.3 | both apply |

1. **VEIL is on Tor Browser 16.0.3 (Firefox ESR 153.8.0).** New
   `veil-build/scripts/upstream_watch.py` (`make upstream-watch`) lists
   releases newer than the pin with their 72-hour VEIL deadline; it found
   16.0.1-16.0.3, all overdue. `resolve_upstream.py` could not resolve a
   point release (tor-browser tags name the series, `16.0`); fixed. Both
   16.0.3 tags verify against `veil-build/keys` (same trusted signer).
   `fetch_upstream_subset.py --rebase-onto` fetches the patched files at the
   new tag, checked against that tag's own tree. Every anchor still matched;
   both series were recut and apply with `git am`. Makefile, `upstream.yml`
   and the e2e test read the tor-browser-build tag from `veil.conf`.
2. **Gate 2 leak check reads the capture.** `veil-qa/browser/leak_check.py`
   parses pcap/pcapng (Ethernet, VLAN, SLL, SLL2, raw IP, loopback) and
   reports every packet that is not TCP to the guard (or VEIL VPN node),
   naming DNS, STUN, QUIC and direct TCP leaks. ARP, DHCP, DHCPv6 and IPv6
   neighbour discovery are allowed; an empty capture never passes. 13 tests.
3. **Fingerprint diff refuses incomparable runs**: both browsers report Gecko
   and Tor Browser version, OS, locale, security level and RFP first; a
   mismatch exits 2 instead of producing a meaningless diff.
4. **Cumulus://ID**: a sign-in response naming another issuer is refused
   (RFC 9207 mix-up defence); a non-JSON token response is a clean error.
5. **Signed in expires with the ID token.** The start page and address-bar
   chip flip back to Sign In when the token expires (timer from the glue,
   plus a check on every read); stale timers are ignored.
6. **The series can no longer silently go stale.** `test_patch_sources.py`
   checks that every VEIL module and start-page file the pending series
   installs matches its source by git blob id. `cut_patches.py` replays the
   committed 0001 when `VEIL_REPLAY_0001` is set (hosts without rsvg-convert).

7. **`build.sh` could never have built.** tor-browser-build has no
   `make help` and names targets `torbrowser-<channel>-<platform>`, writing
   to `torbrowser/<channel>`; the wrapper looked for `<channel>-<platform>`
   in `make help` and read `<channel>/`. Fixed against `tbb-16.0.3-build1`'s
   Makefile; a build that produces nothing new now fails. Tested with a
   stand-in `make`.
8. **Bootstrap keeps rbm's caches.** `git clean -fdx` deleted `out/` and the
   upstream clones on every run (a full toolchain rebuild each time); they
   now survive, everything else is still cleaned.
9. **Geo blocking finds the shipped list on macOS** (`GreD` =
   `Contents/Resources`, where build patch 0002 installs it; it looked only
   in `Contents/MacOS`).
10. **VEIL VPN dial timeout is held**, so an unresponsive node reports
    `tunnel-down` instead of possibly hanging (the `nsITimer` was only
    referenced by a local).
11. **Release manifests check the pin**: `release_manifest.py verify --pin`
    and `update_xml.py build --pin` refuse a build of another upstream.
12. **Leak check asks tor for its guards**: `tor_guards.py` reads first hops
    over the control port; `leak_check.py --tor-control` uses it.
13. **Every builder gets the same VEIL commit.** `git am` used the build
    machine's clock as committer date (and the registry commit used "now"),
    so two builders built different commit hashes from identical trees and
    Gate 1 could not pass. Patch dates now come from the patches; the e2e
    test reruns bootstrap with another clock and requires the same HEAD.
14. **`build.sh` collects the whole build, and only this build.** rbm fills
    `torbrowser/<channel>/unsigned/<version>-<build>/` from its cache with the
    files' old timestamps, so "newer than pin.lock" skipped cached artifacts
    (more likely now that bootstrap keeps the cache), and flattening the
    subfolders let same-named files overwrite each other. The publish folder
    is now emptied before `make` and copied with its paths;
    `sha256sums.txt` lists every file by relative path; a previous run's
    output is cleared first.


### State of the checks

| Check | Result on DESKTOP-TUMOL3M (Windows 10, Python 3.14, Node 26) |
| --- | --- |
| `pytest veil-qa/tests` | 114 passed, 3 skipped (the three `test_bootstrap_e2e` tests need `VEIL_UPSTREAM_SUBSET` / `VEIL_UPSTREAM_TBB`) |
| Patch lint, reviewed series (`veil_patches.py lint veil-browser/patches`) | passes (0 reviewed patches yet) |
| Patch lint, pending series (`--pending`) | 7 patches (0001–0004, 0006–0008), all awaiting review |
| `bash -n` on `bootstrap.sh`, `build.sh` | passes |
| `apple-logic` (Swift VeilLogic) | not run here: no Swift toolchain on Windows. Runs in the Apple workflow and on Linux CI |
| Chrome-driven tests (start page, collector, prototype end to end) | pass with Chrome 158 |

Running the checks on Windows without `make`:

```sh
python veil-browser/tools/veil_patches.py lint veil-browser/patches
python veil-browser/tools/veil_patches.py lint --pending veil-browser/patches/pending
python -m pytest -q veil-qa/tests
```

### Done this session

1. **Windows build hosts produce the same bytes as Linux.** Every text read
   and write in VEIL's Python (registry signing, release manifests, patch
   cutting, branding, geo fetch) now names UTF-8 and LF. Before, a Russian
   Windows host signed "SCALVS.ai™" as cp1251 mojibake and wrote CRLF.
   `veil-qa/tests/test_portability.py` enforces it (AST scan) and signs and
   verifies a registry with non-ASCII names.
2. **`.gitattributes` keeps LF on every checkout**, so `core.autocrlf=true`
   no longer turns patches, shell scripts and the signed registry into CRLF.
3. **The QA suites run on Windows.** JS suites import by file URL; bash and
   gpg come from Git for Windows with MSYS paths (`veil-qa/tests/_platform.py`);
   gpg's test home is short enough for the agent socket (also safer on Linux);
   Chrome is found in its standard install paths or `$VEIL_QA_CHROME`.
4. **Patch 0008: optional ad and tracker blocking is now real.** Before, only
   the list parser existed; nothing read `veil.geosite.extraBlocking`.
   - `veil-browser/src/VeilGeoBlock.sys.mjs`: loads `geosite.dat` only when the
     setting is `true`, only if its SHA-256 matches `geo-lock.json`; keeps only
     the ad categories; blocks only top-level http(s) navigations. 15 Node tests.
   - `veil-browser/src/glue/VeilGeoNavigation.sys.mjs`: pref observer, reads
     `<profile>/veil-geo/geosite.dat` or `<install>/veil-geo/geosite.dat`, and
     cancels the document load in `http-on-modify-request` before it is sent.
   - `veil-browser/patches/pending/0008-*.patch`, cut by `cut_patches.p0008`
     on the VEIL component rebuilt from 0001–0007. Touches no upstream file,
     no chrome UI, no default pref.
5. **CI**: `ci.yml` cancels superseded runs and pins Node 22 (README minimum).

6. **Real recut of the pending series against upstream.** New
   `veil-browser/tools/fetch_upstream_subset.py` downloads the 43 upstream
   files the patches touch by their blob ids (GitLab API, no Firefox clone)
   and verifies each. Cutting on that subset fixed 0007 (its hunk header
   pointed at line 1 of `000-tor-browser.js` instead of line 60) and 0003
   (placeholder blob id); 0001-0008 now apply cleanly with `git am`.
   `cut_patches.py`/`cut_build_patches.py` re-check the tree out with LF and
   `import_upstream_subset.py` turns off autocrlf, so a Windows host cuts the
   same bytes. The tor-browser-build series matches a fresh cut.

7. **`about:tor` audit against upstream.** A sparse upstream checkout found six
   places Tor Browser treats `about:tor` as the start page or sends users to it
   (address-bar blanking, page icon, blank-page reuse, new-tab detection, the
   post-update page, and about:torconnect's fallbacks). Patch 0002 now treats
   `about:veil-home` the same, so updates no longer open Tor Browser's page.
8. **Anonymity guard covers two more bypasses.** Tor Browser's own prefs set
   `network.dns.disabled=true` and `network.http.http3.enable=false`; changing
   either now takes VEIL offline until restored (patch 0003, Node tests).

9. **VEIL VPN pre-flight matches the guard**: it will not dial while local DNS
   or HTTP/3 is on (patch 0007 recut).
10. **The geosite list ships with the browser.** New tor-browser-build patch
    `veil-build/patches/pending/0002` fetches `dlc.dat` as an rbm input file
    from the URL in `geo-lock.json`, checked against the lock's SHA-256 by
    rbm, and installs it as `veil-geo/geosite.dat` beside the binary
    (`Contents/Resources` on macOS), where `VeilGeoNavigation` reads it. The
    cutter reads the URL and hash from the lock, and a test keeps them equal.
    Both build patches apply to `tbb-16.0-build1` with `git am`.

### Still open (needs something this host does not have)

- **Moving to a future upstream release**: run `make upstream-watch`, then the
  `--rebase-onto` steps in `veil-browser/src/glue/PATCH-NOTES.md`.
- **0001 regeneration** needs `rsvg-convert` (Linux build host, `make patches`);
  it was replayed from the committed patch, subject renumbered to 1/7.
- **`test_bootstrap_e2e.py`** skips unless `VEIL_UPSTREAM_SUBSET` and
  `VEIL_UPSTREAM_TBB` point at the 16.0.3 trees. With them set, the two
  main tests pass on this PC too (2 Dec 2026).
- **0005 [update]**: VEIL's MAR certificates replace Tor's. The cutter is
  ready (evening session); it needs the six certificates from the key
  ceremony in `veil-update/certs`. No certificate is invented here.
- **Reviews**: every pending patch needs its `Reviewed-by:` trailers
  (two for `network`) before it moves to the reviewed series.
- **Reproducible build** (`veil-build/build.sh`, `compare_builds.py`) runs on
  VEIL's Linux build hardware, not on this Windows PC.
- On a running build, check the side panel next to Firefox's sidebar when that
  is moved to the right.

## Android gate, 3 Dec 2026 (this session)

- `./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` in `apps/android`: BUILD SUCCESSFUL (exit 0). Most tasks were up-to-date from cache; only lint on `veil-ads` and `veil-hrvst` re-ran.
- Device install and launch: not applicable. `veil-ads` and `veil-hrvst` are library modules (AAR), and the repo has no Android app module, so no APK exists to install. One device (14840705AJ005129) was attached; logcat showed no FATAL EXCEPTION.
- HRVST collector parity: `infinitum-common/static/hrvst-usage.js` matches the official `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js` byte-for-byte except CRLF line endings. No change needed.
- Cognito: no sign-in path references it in code; `veil-qa/tests/test_store_launch.py` proves it is not offered.
- Still open this round: Chrome-parity feature list (not started), Tor-mode Google fallback comment check, and the consent-gate note for HRVST store review.

## 3 December 2026 (Europe/Moscow), 8-hour clean-build gate, Cognito and store rules re-check

| Check | Result on DESKTOP-TUMOL3M |
| --- | --- |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (exit 0) |
| `pytest veil-qa/tests` | 278 passed, 3 skipped (e2e need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |
| `veil_patches.py lint veil-browser/patches` | 0 patches, 0 failures |
| Device | TECNO KM4 (14840705AJ005129) attached; `veil-ads` and `veil-hrvst` are AAR libraries with no APK, so nothing to install or launch |

Checked against the round brief:

- **Cognito (store rules §0):** no tracked source path mentions Cognito, Amplify or `COGNITO_*` outside this log and the guard test. No change needed.
- **AdMob:** Android and iOS use only Google's public TEST IDs, labelled TEST in `AdPolicy.java`, `AndroidManifest.xml`, `VeilAds.swift` and the tests. No production or sister-product unit IDs are in the tree.
- **HRVST:** the browser collector is `veil-browser/src/VeilHRVST.sys.mjs` (app `veil-browser`). It stays idle until the signed registry carries an endpoint, and no host is built in.
- **Google-only search (Tor mode):** `veil-browser/src/VeilSearch.sys.mjs` uses clearnet `https://www.google.com/search` over Tor. It has no `.onion` host and carries the 2026-12-02 check comment.
- **Chrome parity:** `veil-browser/CHROME-PARITY.md` covers the staples. Profiles, password autofill, Chrome Sync, Translate/Lens/AI and Safe Browsing stay "Not copied" on purpose, because each one would link sessions or send data outside Tor. The password-manager and profile addresses open explainer pages instead. This differs from the round brief's literal request for those surfaces, and William should confirm it.

Open items are unchanged: a Linux build host, the MAR key ceremony, production AdMob IDs, a VEIL Android app shell, William's HRVST consent-gate decision (store rules §5), and the Cumulus ID `provider=` hint with the ID server redeploy. These are already queued in `_WILLIAM-6H-QUEUE.md`. No product code changed this round.

## 3 December 2026 (Europe/Moscow), 12-hour round: Android gate and Cognito guard

- Android gate on `apps/android` (`gradlew assembleDebug testDebugUnitTest lintDebug`): BUILD SUCCESSFUL, exit 0. Most tasks were up to date from earlier runs. The modules are libraries (`veil-ads`, `veil-hrvst`) and produce no installable APK, so there was no install or launch step on the attached device.
- Pytest baseline: 277 passed, 3 skipped, 1 failed. The failure was the Cognito guard flagging RELEASE-NOTES.md, which records the removal. The guard now skips RELEASE-NOTES.md (commit 4db43ab). Store-launch tests: 7 passed.
- HRVST collector: `infinitum-common/static/hrvst-usage.js` is identical to the official collector apart from CRLF line endings.
- Still open in this round: Chrome feature parity, Tor-mode Google fallback comment, HRVST hook in the VEIL browser and Android surfaces, Cumulus ID Google/Apple buttons, in-app account deletion, and privacy-manifest review.

## 3 December 2026 (Europe/Moscow), 12-hour round: test gate after audit

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |

Audit of the store-launch rules against the tree: Cognito has no code path (only docs and the guard test); AdMob uses only Google TEST IDs; iOS deliberately has no App Tracking Transparency prompt (ads are non-personalized, nothing tracks across apps); the HRVST browser collector stays idle until a signed endpoint exists.

Still open, needing William or another repo: Google and Apple buttons on the Cumulus ID sign-in screen (needs the `provider=` hint in infinitum-nexus and an ID server redeploy); Chrome parity items marked "Not copied" in `veil-browser/CHROME-PARITY.md` (confirm with William); Swift and Xcode builds (no Swift toolchain on this Windows host).

## 3 December 2026 (Europe/Moscow), 12-hour round: gate re-run and store-rule audit

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |

Audit against STORE-LAUNCH-RULES.md (no code change needed this pass):

- **Cognito (§0):** no code path. Only RELEASE-NOTES.md, PROGRESS.md and the guard test mention it.
- **Sign-in (§1):** Apple copy names Google and Apple (`VeilCopy.signInProviders`). The direct Google/Apple buttons still wait on the `provider=` hint in infinitum-nexus and an ID server redeploy (needs William's OK).
- **Account deletion (§2):** Apple Settings > Account > Delete account exists (`LibraryViews.swift`, `BrowserModel.deleteAccount`). Web page `veil-chrome/site/account/delete/index.html` exists. Deletion URL domain `infinitumveil.app` is consistent across Swift and the Play doc.
- **Privacy (§3):** `apps/apple/Veil/PrivacyInfo.xcprivacy` exists. `apps/android/docs/play-data-safety.md` exists. The Android side has no app shell yet, so its in-app deletion path is not built.
- **Platform (§4):** `compileSdk` 35 in both Android libraries. `ITSAppUsesNonExemptEncryption` is set in Info.plist. No Swift toolchain on this host, so Xcode builds were not run.
- **HRVST (§5):** unchanged. The consent-gate decision is still open with William.

Still open: Cumulus ID `provider=` hint and redeploy, Swift/Xcode build on a Mac, Android app shell, production AdMob IDs, and William's HRVST consent decision.

## 3 December 2026 (Europe/Moscow), 12-hour round: gate re-run, scope check, open decisions

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (exit 0) |
| Device 14840705AJ005129 logcat | 0 `FATAL EXCEPTION` lines. No APK to install: `veil-ads` and `veil-hrvst` are AAR libraries |

Checked against the round brief, no product code changed:

- **Cognito:** no code path. Only the guard test, this log and RELEASE-NOTES.md mention it.
- **AdMob:** TEST IDs only, labelled TEST. No production or sister-product unit IDs.
- **HRVST:** collector wired in the VEIL browser (`veil-browser/src/VeilHRVST.sys.mjs`, app `veil-browser`), Apple (`HRVSTUsage.swift`) and Android (`veil-hrvst`). All stay idle until a real `/v1/usage` endpoint is configured. No host is invented.
- **Google-only search:** `VeilSearch.sys.mjs` removes every other engine. No `.onion` host. The Tor-mode fallback is commented in code. Grep finds no DuckDuckGo, Bing, Yahoo or other engine in shipped VEIL source.
- **Chrome parity:** the rows marked "Not copied" in `veil-browser/CHROME-PARITY.md` are deliberate. The round brief asks for profiles and a password-manager surface. Both would let sites link sessions, which breaks VEIL's one-workspace, New Identity rule. **William must decide** whether to override this. The current build keeps the explainer pages.
- **Store rules §5:** HRVST always-on collection still needs William's consent-gate decision before store review. Code is unchanged, as the rules require.

Still open, and not buildable on this Windows host: an Android app shell (so in-app account deletion on Android is not built), the Swift/Xcode build, the Linux reproducible build, the MAR key ceremony, production AdMob IDs, and the Cumulus ID `provider=` hint with its server redeploy (infinitum-nexus repo, needs William's OK).

## 3 December 2026 (Europe/Moscow), 12-hour round: baseline gate, no new code

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |

Checked against the round brief, no product code changed:

- **Cognito (store rules §0):** no code path; only RELEASE-NOTES.md, this log and the guard test mention it.
- **AdMob:** Google TEST IDs only, labelled TEST. No production or sister-product units.
- **HRVST:** the VEIL collector is `veil-browser/src/VeilHRVST.sys.mjs` (app `veil-browser`). It stays idle until the signed registry carries an `https` endpoint; no host is built in.
- **Google-only search, Tor mode:** `veil-browser/src/VeilSearch.sys.mjs` uses clearnet `https://www.google.com/search` over Tor, with no `.onion` host, and carries the 2026-12-02 check comment.
- **Chrome parity:** the profile and password-manager rows stay "Not copied" in `veil-browser/CHROME-PARITY.md`. The brief asks for them, but a profile picker or stored logins would link sessions that New Identity keeps apart, which breaks the one-workspace rule in the README. **William must decide** whether to override this.
- **Not buildable on this Windows host:** the Swift/Xcode build, the Linux reproducible build, the Android app shell (so no in-app account deletion on Android), and the Cumulus ID `provider=` hint (infinitum-nexus repo, plus an ID server redeploy that needs William's OK).

Consent-gate note for store review (store rules §5): every build that carries HRVST always-on collection (the VEIL browser, `veil-hrvst` on Android, and the Apple `HRVSTUsage.swift`) would need a consent gate before App Store or Play review. Code is unchanged until William decides.

## 3 December 2026 (Europe/Moscow), 12-hour round: full gate re-run and open-item check

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (exit 0), online Maven resolution works on this PC now |
| Device install and launch | Not applicable: `veil-ads` and `veil-hrvst` are AAR libraries with no APK |
| Shipped-path scan (`veil-browser/src`, `veil-chrome`, Android `src`) | No TODO, FIXME or placeholder; no DuckDuckGo, Bing or Yahoo engine; AdMob IDs are Google TEST IDs only |

Checked against the round brief. No product code changed in this pass:

- **Cognito (store rules §0):** no code path. Only the guard test, RELEASE-NOTES.md and this log mention it.
- **Google-only search:** `VeilSearch.sys.mjs` routes all searches to Google. Tor mode uses the clearnet Google Search URL, with no `.onion` host (see the code comment dated 2026-12-02).
- **HRVST:** the browser collector stays idle until a signed `https` endpoint exists. Store rules §5 says not to add new no-consent collection, so no always-on switch was turned on for store builds. William's decision is queued.
- **Chrome parity:** profiles and the password-manager surface stay "Not copied" in `veil-browser/CHROME-PARITY.md`, because they would link sessions that New Identity keeps apart. This differs from the brief's literal list. Queued for William.
- **Still open, outside this worktree or needing William:** the Cumulus ID `provider=google|apple` hint and an ID server redeploy (infinitum-nexus, needs his OK); an Android app shell with Tor (queued); Swift/Xcode builds (need a Mac); production AdMob IDs; the HRVST consent gate.

## 3 December 2026 (Europe/Moscow), 12-hour build window: clean gate re-run, no product defects found

| Check | Result |
| --- | --- |
| `python -m pytest -q veil-qa/tests` | 278 passed, 3 skipped (end-to-end tests need the 16.0.3 trees) |
| `node --test veil-qa/tests/js` | 238 passed, 1 skipped, 0 failed |
| `apps/android: ./gradlew --no-daemon assembleDebug testDebugUnitTest lintDebug` | BUILD SUCCESSFUL (exit 0), online Maven resolution works |
| Device 14840705AJ005129 (`adb devices`) | Attached. No APK to install: `veil-ads` and `veil-hrvst` are AAR libraries, so there is no launch step |

Checked against the round brief:

- **Cognito (store rules §0):** no tracked source path mentions it except the guard test `test_cognito_is_not_offered_anywhere` and the logs.
- **AdMob:** Google TEST IDs only, labelled TEST. No production or sister-product units.
- **HRVST collector:** `infinitum-common/static/hrvst-usage.js` is byte-identical (CRLF-normalised) to the official `_wt-hrvst-claude-8h/src/collector/hrvst-usage.js`. The VEIL browser module `VeilHRVST.sys.mjs` follows it and stays idle until the signed registry carries an `https` endpoint. No host is invented.
- **Google-only search:** unchanged; Tor-mode fallback is the clearnet Google Search URL, see the 2026-12-02 note in `VeilSearch.sys.mjs`.
- **Chrome parity:** the profile, password-manager, sync and Safe Browsing rows stay "Not copied" in `veil-browser/CHROME-PARITY.md`. The brief asks for profiles and a password-manager surface, but both would link sessions that New Identity keeps apart. This needs William's decision (already queued).

No product code changed in this pass. Open items are unchanged and need William, another repo, or a Mac: the Cumulus ID `provider=google|apple` hint and ID server redeploy (infinitum-nexus), production AdMob IDs, the HRVST consent-gate decision (store rules §5), the Chrome-parity override, Swift/Xcode builds, and merges or deploys.
