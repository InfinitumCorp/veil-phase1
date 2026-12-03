package app.veil.ads;

import android.app.Activity;
import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import android.view.ViewGroup;

import com.google.ads.mediation.admob.AdMobAdapter;
import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.FullScreenContentCallback;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.RequestConfiguration;
import com.google.android.gms.ads.interstitial.InterstitialAd;
import com.google.android.gms.ads.interstitial.InterstitialAdLoadCallback;

/**
 * Google AdMob on Android: one standard banner on the start page and a paced interstitial
 * when a new tab opens. Mirrors apps/apple/Veil/VeilAds.swift. Main thread only.
 *
 * NOTE: compiled against the Google Mobile Ads SDK (com.google.android.gms:play-services-ads)
 * by the Gradle build in apps/android; the policy and pacing logic beside it are plain Java,
 * also tested by veil-qa/tests/test_android_ads.py. There is no VEIL Android app in this
 * repository yet, so the adapter has been built and the manifest tested on a device, but not
 * run inside a browser.
 *
 * Requests are non-personalized (npa=1) and ad audio is muted. The SDK's own connections do
 * not go through VEIL's Tor proxy (see README, "Ads").
 */
public final class VeilAds {
    private static final String BANNER_KEY = "app.veil.ads.BANNER_UNIT_ID";
    private static final String INTERSTITIAL_KEY = "app.veil.ads.INTERSTITIAL_UNIT_ID";
    private static final String APP_ID_KEY = "com.google.android.gms.ads.APPLICATION_ID";

    private final Context app;
    private final AdPolicy.Decision decision;
    private final InterstitialPacer pacer = new InterstitialPacer();
    private VeilConsent consent;
    private boolean consented;
    private boolean started;
    private boolean loading;
    private InterstitialAd interstitial;

    /** @param adsDisabled true under instrumentation tests or when the build sets VEIL_ADS_OFF. */
    public VeilAds(Context context, boolean adsDisabled) {
        app = context.getApplicationContext();
        Bundle meta = metaData(app);
        boolean debug = (app.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        decision = AdPolicy.decide(meta.getString(APP_ID_KEY), meta.getString(BANNER_KEY),
                meta.getString(INTERSTITIAL_KEY), debug, adsDisabled);
    }

    public boolean isOn() { return decision.isOn(); }

    /**
     * Runs Google's UMP consent form first (STORE-LAUNCH-RULES, section 3), then starts the SDK
     * once and preloads the first interstitial. No ad request is made before consent allows it.
     */
    public void start(Activity activity) {
        if (!decision.isOn() || started) return;
        if (consent == null) consent = new VeilConsent(activity);
        consent.gather(activity, allowed -> {
            consented = allowed;
            if (allowed) startSdk();
        });
    }

    /** The consent helper, for the Settings "Privacy options" entry; null before {@link #start}. */
    public VeilConsent consent() { return consent; }

    private void startSdk() {
        if (!decision.isOn() || started || !consented) return;
        started = true;
        MobileAds.setRequestConfiguration(new RequestConfiguration.Builder().build());
        MobileAds.setAppMuted(true);
        MobileAds.initialize(app, status -> { });
        loadInterstitial();
    }

    /** The standard 320x50 banner, or null when ads are off. Add it to the start page's ad slot. */
    public AdView newBanner(Activity activity) {
        if (!decision.isOn() || !consented) return null;
        AdView view = new AdView(activity);
        view.setAdSize(AdSize.BANNER);
        view.setAdUnitId(decision.ids.banner);
        view.setLayoutParams(new ViewGroup.LayoutParams(ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT));
        view.setAdListener(new AdListener() { });
        view.loadAd(request());
        return view;
    }

    /** The browser opened a new tab: show an interstitial when one is due and ready. */
    public void noteNewTab(Activity activity) {
        if (!decision.isOn() || !consented || !pacer.noteNewTab(System.currentTimeMillis())) return;
        InterstitialAd ad = interstitial;
        if (ad == null) {
            loadInterstitial();
            return;
        }
        ad.setFullScreenContentCallback(new FullScreenContentCallback() {
            @Override public void onAdDismissedFullScreenContent() { interstitial = null; loadInterstitial(); }
            @Override public void onAdFailedToShowFullScreenContent(com.google.android.gms.ads.AdError e) {
                interstitial = null;
                loadInterstitial();
            }
        });
        ad.show(activity);
        pacer.didShow(System.currentTimeMillis());
    }

    /** New Identity: forget the ad pacing and any preloaded ad. */
    public void resetForNewIdentity() {
        pacer.reset();
        interstitial = null;
        if (!consented) return;
        loadInterstitial();
    }

    private AdRequest request() {
        Bundle extras = new Bundle();
        extras.putString("npa", "1");
        return new AdRequest.Builder().addNetworkExtrasBundle(AdMobAdapter.class, extras).build();
    }

    private void loadInterstitial() {
        if (!started || !consented || interstitial != null || loading || !decision.isOn()) return;
        loading = true;
        InterstitialAd.load(app, decision.ids.interstitial, request(), new InterstitialAdLoadCallback() {
            @Override public void onAdLoaded(InterstitialAd ad) { loading = false; interstitial = ad; }
            @Override public void onAdFailedToLoad(LoadAdError error) { loading = false; interstitial = null; }
        });
    }

    private static Bundle metaData(Context c) {
        try {
            ApplicationInfo info = c.getPackageManager().getApplicationInfo(c.getPackageName(), PackageManager.GET_META_DATA);
            return info.metaData != null ? info.metaData : new Bundle();
        } catch (PackageManager.NameNotFoundException e) {
            return new Bundle();
        }
    }
}
