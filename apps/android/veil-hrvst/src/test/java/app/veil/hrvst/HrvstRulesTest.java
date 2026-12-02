package app.veil.hrvst;

import static org.junit.Assert.*;

import java.util.HashMap;
import java.util.Map;
import org.junit.Test;

public class HrvstRulesTest {
    @Test public void names_and_apps() {
        assertTrue(HrvstRules.isValidName("app.open"));
        assertFalse(HrvstRules.isValidName("App"));
        assertFalse(HrvstRules.isValidName("a".repeat(65)));
        assertTrue(HrvstRules.isValidApp(HrvstRules.DEFAULT_APP));
        assertFalse(HrvstRules.isValidApp("x"));
    }

    @Test public void identity_keys_are_dropped() {
        for (String k : new String[]{"email", "user_id", "firstname", "homeaddress", "devicemodel", "username_len_bucket", "ip"})
            assertFalse(k, HrvstRules.isAllowedKey(k));
        for (String k : new String[]{"tabs", "ok", "status", "source", "platform"})
            assertTrue(k, HrvstRules.isAllowedKey(k));
    }

    @Test public void clean_limits() {
        Map<String, Object> p = new HashMap<>();
        for (int i = 0; i < 12; i++) p.put("k" + (char) ('a' + i), i);
        p.put("email", "a@b"); p.put("long", "x".repeat(81)); p.put("nan", Double.NaN); p.put("ok", true);
        Map<String, Object> c = HrvstRules.clean(p);
        assertEquals(8, c.size());
        assertFalse(c.containsKey("email"));
        assertNull(HrvstRules.clean(new HashMap<>()));
    }

    @Test public void outcomes_and_endpoint() {
        assertEquals(HrvstRules.Outcome.SENT, HrvstRules.classify(204));
        assertEquals(HrvstRules.Outcome.DROP, HrvstRules.classify(413));
        assertEquals(HrvstRules.Outcome.RETRY, HrvstRules.classify(503));
        assertEquals(HrvstRules.Outcome.RETRY, HrvstRules.classify(null));
        assertEquals("https://h.test/v1/usage", HrvstRules.normalizeEndpoint("https://h.test/v1/usage/"));
        assertNull(HrvstRules.normalizeEndpoint("http://h.test/v1/usage"));
        assertNull(HrvstRules.normalizeEndpoint("https://h.test/v1/usage?x=1"));
        assertNull(HrvstRules.normalizeEndpoint("https://h.test/other"));
        assertNull(HrvstRules.normalizeEndpoint(null));
    }
}
