# VEIL on Android: Google AdMob (TEST IDs)

There is no Android app in this repository yet (no Gradle project, no GeckoView/Fenix patch).
`veil-ads/` is the AdMob layer for it, ready to drop in:

- `AdPolicy.java`, `InterstitialPacer.java`: plain Java, the same rules as the iOS app
  (`apps/apple/VeilLogic`). Tested on any JDK by `veil-qa/tests/test_android_ads.py`.
- `VeilAds.java`: the adapter for `com.google.android.gms:play-services-ads` (pin the version
  in the app build). One 320x50 banner for the start page's ad slot, one interstitial on a
  new tab (never on the first; at most every fourth, 3 minutes apart), non-personalized
  (`npa=1`), muted. **Not compiled or run here**: no Android build exists to compile it.
- `AndroidManifest.xml`: merge into the app manifest.

**IDs are Google's public TEST IDs** (App `ca-app-pub-3940256099942544~3347511713`, banner
`.../6300978111`, interstitial `.../1033173712`). A debuggable build shows sample ads; a
release build refuses TEST IDs and shows none until Infinitum's production IDs replace them in
the build. No production ID is in this repository, and the test fails if one is committed.

**Tor:** the AdMob SDK connects on its own, outside VEIL's Tor proxy, so the ad server sees the
device's IP. Decide that before shipping production IDs (same note as iOS).

HRVST on Android: reuse the official collector's rules (`infinitum-common/static/hrvst-usage.js`)
when the app exists; nothing is ported yet.
