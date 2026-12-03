package app.veil.ads;

import android.app.Activity;

import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

/**
 * Google's User Messaging Platform (UMP): the consent form that must run before any ad request
 * (required in the EEA and UK, STORE-LAUNCH-RULES section 3). No form text or style is invented here;
 * the form Google shows is the one configured in Infinitum's AdMob account. Main thread only.
 *
 * Until Infinitum's production AdMob account exists, UMP has no form to show and
 * {@link ConsentInformation#canRequestAds()} follows Google's own answer for the TEST app.
 */
public final class VeilConsent {
    /** Called once, on the main thread, with whether ads may be requested now. */
    public interface Result {
        void onResult(boolean canRequestAds);
    }

    private final ConsentInformation info;
    private boolean running;

    public VeilConsent(Activity activity) {
        info = UserMessagingPlatform.getConsentInformation(activity);
    }

    /** True when Google says ads may be requested (consent given, or not required here). */
    public boolean canRequestAds() { return info.canRequestAds(); }

    /** True when the app must offer a way to reopen the consent choices (Settings, Privacy). */
    public boolean privacyOptionsRequired() {
        return info.getPrivacyOptionsRequirementStatus()
                == ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED;
    }

    /** Updates consent information and shows the form when Google requires it. */
    public void gather(Activity activity, Result result) {
        if (running) return;
        running = true;
        ConsentRequestParameters params = new ConsentRequestParameters.Builder().build();
        info.requestConsentInfoUpdate(activity, params,
                () -> UserMessagingPlatform.loadAndShowConsentFormIfRequired(activity, formError -> {
                    running = false;
                    result.onResult(info.canRequestAds());
                }),
                requestError -> {
                    running = false;
                    // A failed update keeps the last answer Google stored; with none, no ads.
                    result.onResult(info.canRequestAds());
                });
    }

    /** Reopens the consent choices (the "Privacy options" entry in Settings). */
    public void showPrivacyOptions(Activity activity, Runnable done) {
        UserMessagingPlatform.showPrivacyOptionsForm(activity, formError -> {
            if (done != null) done.run();
        });
    }
}
