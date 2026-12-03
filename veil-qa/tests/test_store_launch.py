"""Store-launch rules (STORE-LAUNCH-RULES.md, 3 Dec 2026) that can be checked from the source on any host."""
import plistlib
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
APPLE = ROOT / "apps" / "apple"


def _src(path):
    return (ROOT / path).read_text(encoding="utf-8")


def test_privacy_manifest_declares_account_and_ad_data():
    manifest = plistlib.loads((APPLE / "Veil/PrivacyInfo.xcprivacy").read_bytes())
    assert manifest["NSPrivacyTracking"] is False and manifest["NSPrivacyTrackingDomains"] == []
    kinds = {e["NSPrivacyCollectedDataType"].removeprefix("NSPrivacyCollectedDataType"): e
             for e in manifest["NSPrivacyCollectedDataTypes"]}
    for name in ("UserID", "ProductInteraction", "DeviceID", "AdvertisingData", "CoarseLocation",
                 "CrashData", "PerformanceData", "OtherDiagnosticData"):
        assert name in kinds, name
        assert kinds[name]["NSPrivacyCollectedDataTypeTracking"] is False
    reasons = {a["NSPrivacyAccessedAPIType"]: a["NSPrivacyAccessedAPITypeReasons"] for a in manifest["NSPrivacyAccessedAPITypes"]}
    assert reasons == {"NSPrivacyAccessedAPICategoryUserDefaults": ["CA92.1"]}


def test_no_att_prompt_and_no_tracking_identifier():
    plist = (APPLE / "Veil/Info.plist").read_text(encoding="utf-8")
    assert "NSUserTrackingUsageDescription" not in plist  # no ATT prompt: non-personalized ads, nothing tracks across apps
    assert "ATTrackingManager" not in "".join(p.read_text(encoding="utf-8") for p in (APPLE / "Veil").glob("*.swift"))


def test_ump_consent_comes_before_the_ad_sdk_on_ios():
    ads = _src("apps/apple/Veil/VeilAds.swift")
    assert "ConsentForm.loadAndPresentIfRequired" in ads
    assert ads.index("loadAndPresentIfRequired") < ads.index("MobileAds.shared.start")
    assert "ConsentInformation.shared.canRequestAds" in ads
    # the banner and the interstitial wait for consent
    assert "consented ? decision.ids?.banner : nil" in ads
    assert "guard decision.isOn, consented else" in ads


def test_settings_has_account_deletion_and_privacy_link():
    views = _src("apps/apple/Veil/LibraryViews.swift")
    copy = _src("apps/apple/Veil/VeilCopy.swift")
    model = _src("apps/apple/Veil/BrowserModel.swift")
    assert "VeilCopy.deleteAccount" in views and "confirmationDialog" in views
    assert "settings.delete" in views and "settings.privacy" in views
    assert "Sign in with Cumulus ID" in views and "VeilCopy.createAccount" in views
    assert "Google or Apple" in copy
    assert "func deleteAccount()" in model and "authorizeURL(create: create)" in model


def test_create_account_uses_prompt_create_and_keeps_pkce():
    sign = _src("apps/apple/Veil/CumulusSignIn.swift")
    assert 'name: "prompt", value: "create"' in sign
    assert 'name: "code_challenge_method", value: "S256"' in sign
    # no app-local Google or Apple SDK sign-in
    for p in (APPLE / "Veil").glob("*.swift"):
        text = p.read_text(encoding="utf-8")
        assert "GIDSignIn" not in text and "ASAuthorizationAppleIDProvider" not in text, p


def test_apple_team_id_is_set_when_a_team_is_configured():
    gen = _src("apps/apple/scripts/generate_project.py")
    assert not re.search(r"DEVELOPMENT_TEAM = [A-Z0-9]{10}", gen) or "WBD4HHG5RP" in gen


def test_cognito_is_not_offered_anywhere():
    """Store rules section 0: no Amazon Cognito / Amplify sign-in path, setting or dependency in shipped source."""
    import subprocess
    files = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout.splitlines()
    pat = re.compile(r"cognito|aws-amplify|amazon-cognito|COGNITO_", re.I)
    hits = []
    for f in files:
        p = ROOT / f
        # The logs and release notes record the removal itself; they do not offer the sign-in.
        if f.startswith("work/") or f in ("PROGRESS.md", "RELEASE-NOTES.md") or f.endswith("test_store_launch.py") or not p.is_file():
            continue
        try:
            text = p.read_text(encoding="utf-8")
        except (UnicodeDecodeError, OSError):
            continue
        if pat.search(text):
            hits.append(f)
    assert hits == []
