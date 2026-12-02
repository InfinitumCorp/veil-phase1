package app.veil.hrvst;

import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.Executor;

/**
 * The one object the VEIL Android app calls for usage collection. It names the same actions as the iOS
 * app (BrowserModel.swift) and runs every network step on the supplied background executor, so callers on
 * the UI thread never block. Always on: there is no enable/disable method. Idle until the app passes an
 * https /v1/usage endpoint (config hook, none is invented) and a Cumulus ID token source.
 */
public final class VeilUsage {
    public static final String APP = "veil-browser";

    private final HrvstUsage usage;
    private final Executor background;

    public VeilUsage(HrvstUsage usage, Executor background) {
        this.usage = usage;
        this.background = background;
    }

    /** Production wiring: Tor transport, system clock, app id "veil-browser". endpoint may be null. */
    public static VeilUsage create(String endpoint, String socksHost, int socksPort,
                                   HrvstUsage.TokenSource tokens, Executor background) {
        HrvstUsage u = new HrvstUsage(endpoint, APP, new TorTransport(socksHost, socksPort), tokens,
                System::currentTimeMillis);
        return new VeilUsage(u, background);
    }

    public void launch() { run(() -> { usage.enable(); usage.track("launch", null); }); }
    public void signedIn() { run(() -> { usage.beginSession(); usage.track("sign_in", null); }); }
    public void signedOut() { run(usage::forget); }
    public void newIdentity() { run(usage::forget); }
    public void newCircuit() { track("new_circuit", null); }
    public void newTab(int tabs) { track("new_tab", one("tabs", tabs)); }
    public void closeTab(int tabs) { track("close_tab", one("tabs", tabs)); }
    public void bookmarkAdded() { track("bookmark_add", null); }
    public void bookmarkRemoved() { track("bookmark_remove", null); }
    public void historyCleared() { track("history_clear", null); }
    public void mailOpened() { track("mail_open", null); }
    public void appOpened(String appId) { track("app_open", one("app", appId)); }
    /** Call when the app goes to the background so waiting events are not stranded. */
    public void flush() { run(usage::flush); }

    private void track(String name, Map<String, Object> props) { run(() -> usage.track(name, props)); }

    private static Map<String, Object> one(String key, Object value) {
        Map<String, Object> m = new HashMap<>();
        m.put(key, value);
        return m;
    }

    private void run(Runnable r) {
        try { background.execute(r); } catch (RuntimeException ignored) { /* never break the browser */ }
    }
}
