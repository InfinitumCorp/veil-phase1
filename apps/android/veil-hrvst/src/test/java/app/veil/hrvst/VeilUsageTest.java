package app.veil.hrvst;

import static org.junit.Assert.*;

import java.util.ArrayList;
import java.util.List;
import org.junit.Test;

public class VeilUsageTest {
    static final String EP = "https://hrvst.test/v1/usage";
    final List<String[]> calls = new ArrayList<>();
    String token = "tok";

    VeilUsage make(String endpoint) {
        HrvstUsage u = new HrvstUsage(endpoint, VeilUsage.APP,
                (url, body, bearer) -> { calls.add(new String[]{url, body, bearer}); return 204; },
                () -> token, () -> 1_700_000_000_000L);
        return new VeilUsage(u, Runnable::run);
    }

    @Test public void idle_without_configured_endpoint() {
        VeilUsage v = make(null);
        v.launch(); v.newTab(2); v.flush();
        assertEquals(0, calls.size());
    }

    @Test public void actions_reach_events_with_ios_names() {
        VeilUsage v = make(EP);
        v.signedIn(); v.newTab(3); v.appOpened("scalvs"); v.closeTab(2); v.bookmarkAdded(); v.flush();
        assertEquals(EP + "/consents", calls.get(0)[0]);
        String ev = calls.get(calls.size() - 1)[1];
        for (String n : new String[]{"sign_in", "new_tab", "app_open", "close_tab", "bookmark_add"})
            assertTrue(n, ev.contains("\"name\":\"" + n + "\""));
        assertTrue(ev.contains("\"tabs\":3"));
        assertTrue(ev.contains("\"app\":\"scalvs\""));
    }

    @Test public void sign_out_forgets_and_a_rejected_executor_never_throws() {
        VeilUsage v = make(EP);
        v.signedIn(); v.signedOut();
        token = null;
        v.newTab(1); v.flush();
        assertEquals(1, calls.size()); // only the first consent
        VeilUsage dead = new VeilUsage(new HrvstUsage(EP, VeilUsage.APP, (a, b, c) -> 204, () -> "t", () -> 0L),
                r -> { throw new java.util.concurrent.RejectedExecutionException(); });
        dead.newTab(1);
    }
}
