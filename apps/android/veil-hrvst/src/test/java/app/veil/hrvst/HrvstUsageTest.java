package app.veil.hrvst;

import static org.junit.Assert.*;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import org.junit.Test;

public class HrvstUsageTest {
    static final String EP = "https://hrvst.test/v1/usage";
    final List<String[]> calls = new ArrayList<>();
    Integer status = 204;
    String token = "tok";
    long now = 1_700_000_000_000L;

    HrvstUsage make(String endpoint) {
        return new HrvstUsage(endpoint, null, (u, b, t) -> { calls.add(new String[]{u, b, t}); return status; }, () -> token, () -> now);
    }

    @Test public void idle_without_endpoint_or_token() {
        HrvstUsage u = make(null);
        u.track("app.open", null);
        assertEquals(0, calls.size());
        assertEquals(0, u.queued());
        assertNull(HrvstRules.normalizeEndpoint("http://hrvst.test/v1/usage"));
        token = null;
        HrvstUsage v = make(EP);
        v.track("app.open", null);
        assertEquals(0, calls.size());
    }

    @Test public void consents_then_events_with_bearer() {
        HrvstUsage u = make(EP);
        u.track("app.open", null);
        Map<String, Object> p = new HashMap<>();
        p.put("platform", "android"); p.put("email", "a@b"); p.put("tabs", 2);
        u.track("tab.open", p);
        assertEquals(EP + "/consents", calls.get(0)[0]);
        assertEquals("{\"app\":\"veil-browser\"}", calls.get(0)[1]);
        assertEquals("tok", calls.get(0)[2]);
        u.flush();
        String[] ev = calls.get(calls.size() - 1);
        assertEquals(EP + "/events", ev[0]);
        assertTrue(ev[1].contains("\"name\":\"tab.open\""));
        assertTrue(ev[1].contains("\"platform\":\"android\""));
        assertFalse(ev[1].contains("email"));
        assertEquals(0, u.queued());
    }

    @Test public void retry_keeps_events_and_drop_discards() {
        HrvstUsage u = make(EP);
        u.track("app.open", null);
        status = 503;
        u.flush();
        assertEquals(1, u.queued());
        status = 400;
        now += HrvstUsage.RETRY_MILLIS + 1;
        u.flush();
        assertEquals(0, u.queued());
    }

    @Test public void bad_names_and_session_reset() {
        HrvstUsage u = make(EP);
        u.track("Bad Name", null);
        assertEquals(0, u.queued());
        status = 503;
        u.track("app.open", null);
        u.forget();
        assertEquals(0, u.queued());
    }
}
