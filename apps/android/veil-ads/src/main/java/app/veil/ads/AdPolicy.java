package app.veil.ads;

import java.util.HashSet;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Decides whether the Android app may start Google Mobile Ads, and with which IDs.
 * Port of apps/apple/VeilLogic AdPolicy.swift; same rules, plain Java, no Android types.
 *
 * The repository carries only Google's public TEST IDs (TEST: they serve sample ads and
 * earn nothing). A debug build uses them; a release build refuses them until Infinitum's
 * production IDs replace them in the build settings.
 */
public final class AdPolicy {
    private AdPolicy() {}

    /** Google's published sample publisher. Everything under it is a TEST ID. */
    public static final String GOOGLE_TEST_PUBLISHER = "ca-app-pub-3940256099942544";
    /** TEST App ID (Google sample). Replace with the production App ID. */
    public static final String TEST_APP_ID = "ca-app-pub-3940256099942544~3347511713";
    /** TEST banner unit (Google sample). Replace with the production unit. */
    public static final String TEST_BANNER_UNIT_ID = "ca-app-pub-3940256099942544/6300978111";
    /** TEST interstitial unit (Google sample). Replace with the production unit. */
    public static final String TEST_INTERSTITIAL_UNIT_ID = "ca-app-pub-3940256099942544/1033173712";

    private static final Pattern APP_ID = Pattern.compile("ca-app-pub-[0-9]{16}~[0-9]{10}");
    private static final Pattern UNIT_ID = Pattern.compile("ca-app-pub-[0-9]{16}/[0-9]{10}");

    public static final class Ids {
        public final String appId, banner, interstitial;

        public Ids(String appId, String banner, String interstitial) {
            this.appId = appId;
            this.banner = banner;
            this.interstitial = interstitial;
        }
    }

    public static final class Decision {
        public final Ids ids; // null when off
        public final boolean test;
        public final String reason; // why off, else null

        private Decision(Ids ids, boolean test, String reason) {
            this.ids = ids;
            this.test = test;
            this.reason = reason;
        }

        public boolean isOn() { return ids != null; }
    }

    public static boolean isGoogleTestId(String id) {
        return id.startsWith(GOOGLE_TEST_PUBLISHER + "~") || id.startsWith(GOOGLE_TEST_PUBLISHER + "/");
    }

    public static boolean isWellFormedAppId(String id) { return APP_ID.matcher(id).matches(); }

    public static boolean isWellFormedUnitId(String id) { return UNIT_ID.matcher(id).matches(); }

    private static String publisherOf(String id) { return id.substring(0, "ca-app-pub-".length() + 16); }

    private static String clean(String s) { return s == null ? "" : s.trim(); }

    /**
     * @param debugBuild true for a debuggable build (BuildConfig.DEBUG)
     * @param adsDisabled true under instrumentation tests or when VEIL_ADS_OFF is set
     */
    public static Decision decide(String appId, String banner, String interstitial, boolean debugBuild, boolean adsDisabled) {
        if (adsDisabled) return off("Ads are switched off for this run.");
        Ids ids = new Ids(clean(appId), clean(banner), clean(interstitial));
        if (!isWellFormedAppId(ids.appId)) return off("No AdMob App ID in the manifest.");
        if (!isWellFormedUnitId(ids.banner) || !isWellFormedUnitId(ids.interstitial)) {
            return off("AdMob ad unit IDs are missing or malformed.");
        }
        String[] all = {ids.appId, ids.banner, ids.interstitial};
        int tests = 0;
        Set<String> publishers = new HashSet<>();
        for (String id : all) {
            if (isGoogleTestId(id)) tests++;
            publishers.add(publisherOf(id));
        }
        if (tests != 0 && tests != all.length) return off("AdMob IDs mix Google TEST IDs with production IDs.");
        if (publishers.size() != 1) return off("AdMob ad units belong to another publisher than the App ID.");
        boolean test = tests == all.length;
        if (test && !debugBuild) return off("Release build carries Google TEST AdMob IDs; set the production IDs.");
        return new Decision(ids, test, null);
    }

    private static Decision off(String reason) { return new Decision(null, false, reason); }
}
