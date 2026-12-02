package app.veil.ads;

import static org.junit.Assert.assertEquals;

import org.junit.Test;

/** Runs the plain-JDK policy and pacing checks (AdsTest) under Gradle's testDebugUnitTest. */
public class AdsJUnitTest {
    @Test
    public void policyAndPacingChecksPass() {
        AdsTest.failures = 0;
        AdsTest.run();
        assertEquals(0, AdsTest.failures);
    }
}
