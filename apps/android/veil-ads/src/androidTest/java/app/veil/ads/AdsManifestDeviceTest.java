package app.veil.ads;

import static org.junit.Assert.*;

import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.os.Bundle;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import org.junit.Test;
import org.junit.runner.RunWith;

/** The merged manifest on a real device carries only Google's TEST ad IDs. */
@RunWith(AndroidJUnit4.class)
public class AdsManifestDeviceTest {
    @Test public void merged_manifest_has_test_ids_only() throws Exception {
        android.content.Context c = InstrumentationRegistry.getInstrumentation().getTargetContext();
        ApplicationInfo ai = c.getPackageManager().getApplicationInfo(c.getPackageName(), PackageManager.GET_META_DATA);
        Bundle md = ai.metaData;
        assertEquals("ca-app-pub-3940256099942544~3347511713", md.getString("com.google.android.gms.ads.APPLICATION_ID"));
        assertEquals("ca-app-pub-3940256099942544/6300978111", md.getString("app.veil.ads.BANNER_UNIT_ID"));
        assertEquals("ca-app-pub-3940256099942544/1033173712", md.getString("app.veil.ads.INTERSTITIAL_UNIT_ID"));
    }
}
