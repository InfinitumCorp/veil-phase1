# VEIL on Android: Google Play data safety

This file must match the code. When a library, event or permission changes, change this file in the same commit
(`veil-qa/tests/test_android_ads.py` checks the parts it can). It is the source for the Play Console "Data safety" form.
There is no VEIL Android app yet (no GeckoView/Fenix patch in this repository); this describes the two libraries an
app will include: `veil-ads` and `veil-hrvst`, plus the account sign-in an app must carry.

## Permissions (manifest)

| Permission | Why |
| --- | --- |
| `INTERNET` | Tor, web pages, Cumulus ID sign-in, ads |

Nothing else is declared. No location, contacts, camera, microphone, storage, phone or advertising-ID permission.
(`com.google.android.gms.permission.AD_ID` is **not** declared: ads are requested non-personalized and the app
declares to Play that it does not use the advertising ID. Check this again if production AdMob is turned on.)

## Data, by type

| Data type (Play) | Collected | Shared | Purpose | Optional | Source in code |
| --- | --- | --- | --- | --- | --- |
| Personal info > User IDs (Cumulus ID subject) | yes | no | Account management | no, sign-in is optional for browsing | `CumulusSignIn` (app), HRVST bearer |
| App activity > App interactions (usage events: `app_open`, `new_tab`, `bookmark_add`, ...) | yes, when signed in | no | Analytics | no, see "Open decision" | `veil-hrvst` (`VeilUsage`, `HrvstRules`) |
| Device or other IDs (ad request identifiers) | yes, by the AdMob SDK | yes, with Google | Advertising | no | `veil-ads` (`VeilAds`) |
| App info and performance > Diagnostics, Crash logs | yes, by the AdMob SDK | yes, with Google | Advertising, fraud prevention | no | `veil-ads` |
| Approximate location (from IP) | yes, by the AdMob SDK | yes, with Google | Advertising | no | `veil-ads` |

Not collected by VEIL: browsing history, page addresses, page titles, search queries, bookmarks, typed text, email,
name, phone, precise location, contacts, photos, files. HRVST events carry only an event name and at most 8 small
properties; keys that look like identity or location are dropped before sending (`HrvstRules`).

## Security practices

- **Encrypted in transit:** yes. HRVST and Cumulus ID calls are https only (`HrvstRules.isUsageEndpoint`), and go through
  VEIL's Tor proxy (`TorTransport`). The AdMob SDK uses Google's own https connections, outside Tor.
- **Deletion:** a person can delete their Cumulus ID account from Settings, Account, "Delete account" (opens the
  Cumulus ID deletion flow), and from the web at `https://infinitumveil.app/account/delete`. They can export or erase
  what HRVST holds at HRVST (`GET /v1/me/export`, `POST /v1/me/erase`). New Identity drops queued events on the device.
- **Backup:** the app must set `android:allowBackup="false"` or exclude every store that holds tokens or queued events.
- **Independent security review:** no.

## Ads

- Google AdMob, TEST ids only until Infinitum supplies production ids (a release build refuses TEST ids).
- Google's User Messaging Platform (UMP, `VeilConsent`) runs before the first ad request; no ad request is made until
  `canRequestAds()` is true. Settings must offer "Privacy options" when `VeilConsent.privacyOptionsRequired()`.
- Requests are non-personalized (`npa=1`), ad audio is muted. Not designed for children (do not enroll in Families).

## Target API and bundle

- `compileSdk` 35. The app module must set `targetSdk` 35 or higher and be uploaded as an Android App Bundle
  (`./gradlew bundleRelease`). Upload keys are never committed.

## Open decision (William): HRVST always-on collection

HRVST usage collection is built in with no opt-in. Google Play's User Data policy requires prominent disclosure and
consent for data the app collects that a reasonable person would not expect, so a store review of this build would need
a consent gate in front of `VeilUsage` (or William's decision on another basis). The HRVST code is unchanged; this note
is the record of that gap. No new collection was added.
