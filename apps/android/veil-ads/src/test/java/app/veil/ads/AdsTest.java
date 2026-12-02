package app.veil.ads;

/** Plain-JDK test (no JUnit, no Android): javac then `java app.veil.ads.AdsTest`. Exits 1 on failure. */
public final class AdsTest {
    static int failures;

    static void check(boolean ok, String what) {
        if (!ok) { failures++; System.err.println("FAIL: " + what); }
    }

    static AdPolicy.Decision d(String a, String b, String i, boolean debug) {
        return AdPolicy.decide(a, b, i, debug, false);
    }

    public static void main(String[] args) {
        run();
        if (failures > 0) System.exit(1);
        System.out.println("ok");
    }

    /** Runs every check and counts failures; the Gradle test calls this so a failure cannot exit the JVM. */
    static void run() {
        String A = AdPolicy.TEST_APP_ID, B = AdPolicy.TEST_BANNER_UNIT_ID, I = AdPolicy.TEST_INTERSTITIAL_UNIT_ID;
        check(A.equals("ca-app-pub-3940256099942544~3347511713"), "test app id");
        check(B.equals("ca-app-pub-3940256099942544/6300978111"), "test banner id");
        check(I.equals("ca-app-pub-3940256099942544/1033173712"), "test interstitial id");

        AdPolicy.Decision debug = d(A, B, I, true);
        check(debug.isOn() && debug.test, "TEST ids on in debug");
        check(!d(A, B, I, false).isOn(), "TEST ids refused in release");
        check(!AdPolicy.decide(A, B, I, true, true).isOn(), "disabled run is off");
        check(!d("", B, I, true).isOn(), "missing app id");
        check(!d(A, "ca-app-pub-3940256099942544/12", I, true).isOn(), "malformed unit");
        check(!d(null, null, null, true).isOn(), "null ids");

        String pA = "ca-app-pub-1111111111111111~1234567890", pB = "ca-app-pub-1111111111111111/1234567890";
        AdPolicy.Decision prod = d(pA, pB, "ca-app-pub-1111111111111111/0987654321", false);
        check(prod.isOn() && !prod.test, "production ids on in release");
        check(!d(pA, B, I, true).isOn(), "mixed TEST and production refused");
        check(!d(pA, "ca-app-pub-2222222222222222/1234567890", pB, false).isOn(), "mixed publishers refused");
        check(d(" " + A + " ", B, I, true).isOn(), "ids are trimmed");

        InterstitialPacer p = new InterstitialPacer();
        check(!p.noteNewTab(0) && !p.noteNewTab(1) && !p.noteNewTab(2), "first three tabs: no ad");
        check(p.noteNewTab(3), "fourth tab: ad due");
        p.didShow(1_000);
        for (int n = 0; n < 3; n++) p.noteNewTab(2_000 + n);
        check(!p.noteNewTab(3_000), "fourth tab within 3 minutes: no ad");
        check(p.noteNewTab(181_000), "after 3 minutes: ad due");
        p.reset();
        check(!p.noteNewTab(0), "reset: count restarts");

    }
}
