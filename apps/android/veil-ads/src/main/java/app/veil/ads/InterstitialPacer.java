package app.veil.ads;

/**
 * Paces interstitials so they appear only at a natural break (opening a new tab), never on
 * the first one, and not more often than {@code minimumIntervalMs}. Port of the iOS pacer.
 * Not thread-safe: call it from the main thread.
 */
public final class InterstitialPacer {
    private final int everyNthTab;
    private final long minimumIntervalMs;
    private int tabsSinceLast;
    private Long lastShownMs;

    public InterstitialPacer() { this(4, 180_000L); }

    public InterstitialPacer(int everyNthTab, long minimumIntervalMs) {
        this.everyNthTab = Math.max(1, everyNthTab);
        this.minimumIntervalMs = Math.max(0, minimumIntervalMs);
    }

    /** Call once per new tab. Returns true when an interstitial should be shown now. */
    public boolean noteNewTab(long nowMs) {
        tabsSinceLast++;
        if (tabsSinceLast < everyNthTab) return false;
        return lastShownMs == null || nowMs - lastShownMs >= minimumIntervalMs;
    }

    /** Call when an interstitial was actually presented. */
    public void didShow(long nowMs) {
        lastShownMs = nowMs;
        tabsSinceLast = 0;
    }

    /** New Identity forgets when the last ad was shown, like everything else. */
    public void reset() {
        tabsSinceLast = 0;
        lastShownMs = null;
    }
}
