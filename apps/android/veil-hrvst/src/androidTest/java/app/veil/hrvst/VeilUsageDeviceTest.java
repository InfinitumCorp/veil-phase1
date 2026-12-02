package app.veil.hrvst;

import static org.junit.Assert.*;

import androidx.test.ext.junit.runners.AndroidJUnit4;
import java.util.ArrayList;
import java.util.List;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Runs the HRVST facade on a real device/ART runtime (no network: fake transport). */
@RunWith(AndroidJUnit4.class)
public class VeilUsageDeviceTest {
    static final String EP = "https://hrvst.test/v1/usage";

    @Test public void events_reach_the_transport_with_bearer_on_device() {
        List<String[]> calls = new ArrayList<>();
        HrvstUsage u = new HrvstUsage(EP, VeilUsage.APP,
                (url, body, bearer) -> { calls.add(new String[]{url, body, bearer}); return 204; },
                () -> "tok", () -> 1_700_000_000_000L);
        VeilUsage v = new VeilUsage(u, Runnable::run);
        v.signedIn(); v.newTab(2); v.flush();
        assertEquals(EP + "/consents", calls.get(0)[0]);
        String[] last = calls.get(calls.size() - 1);
        assertEquals(EP + "/events", last[0]);
        assertEquals("tok", last[2]);
        assertTrue(last[1].contains("\"name\":\"new_tab\""));
    }

    @Test public void idle_without_endpoint_on_device() {
        List<String> calls = new ArrayList<>();
        HrvstUsage u = new HrvstUsage(null, VeilUsage.APP,
                (url, body, bearer) -> { calls.add(url); return 204; }, () -> "tok", () -> 0L);
        VeilUsage v = new VeilUsage(u, Runnable::run);
        v.launch(); v.flush();
        assertTrue(calls.isEmpty());
    }
}
