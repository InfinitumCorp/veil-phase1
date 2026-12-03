"""Android AdMob: the plain-Java policy and pacer (needs a JDK; skipped without one),
and the rule that only Google TEST AdMob IDs are committed."""
import re
import shutil
import subprocess
import tempfile
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MOD = ROOT / "apps" / "android" / "veil-ads"
TEST_PUBLISHER = "ca-app-pub-3940256099942544"
AD_ID = re.compile(r"ca-app-pub-\d{16}[~/]\d{10}")


def test_only_google_test_ids_are_committed():
    found = 0
    for p in MOD.rglob("*"):
        if p.is_file() and p.suffix in {".java", ".xml", ".md"}:
            for m in AD_ID.findall(p.read_text(encoding="utf-8")):
                found += 1
                if p.name == "AdsTest.java" and m.startswith("ca-app-pub-1111111111111111") or \
                        m.startswith("ca-app-pub-2222222222222222"):
                    continue  # fixtures that prove production-shaped IDs are handled
                assert m.startswith(TEST_PUBLISHER), f"non-TEST AdMob ID in {p}: {m}"
    assert found >= 3


def test_manifest_uses_test_ids_marked_test():
    xml = (MOD / "src/main/AndroidManifest.xml").read_text(encoding="utf-8")
    assert "ca-app-pub-3940256099942544~3347511713" in xml
    assert "TEST" in xml


@pytest.mark.skipif(not (shutil.which("javac") and shutil.which("java")), reason="no JDK")
def test_java_policy_and_pacer():
    sources = [str(p) for p in MOD.rglob("*.java") if "androidTest" not in p.parts and p.name not in ("VeilAds.java", "VeilConsent.java", "AdsJUnitTest.java")]
    with tempfile.TemporaryDirectory() as out:
        subprocess.run(["javac", "-encoding", "UTF-8", "-d", out, *sources], check=True)
        r = subprocess.run(["java", "-cp", out, "app.veil.ads.AdsTest"], capture_output=True, text=True)
    assert r.returncode == 0, r.stderr
    assert r.stdout.strip() == "ok"


def test_gradle_project_pins_sdk_and_has_no_secrets():
    root = MOD.parent
    gradle = (MOD / "build.gradle.kts").read_text(encoding="utf-8")
    assert "play-services-ads:" in gradle and "+" not in gradle.split("play-services-ads:")[1].split('"')[0]
    for p in root.rglob("*"):
        if "build" in p.relative_to(root).parts or ".gradle" in p.relative_to(root).parts:
            continue  # gitignored build outputs; the rule is about what is committed
        assert p.suffix not in {".jks", ".keystore", ".apk", ".aab"}, p
    assert (root / "gradlew").is_file() and (root / "gradle/wrapper/gradle-wrapper.properties").is_file()


def test_ump_consent_runs_before_ads():
    ads = (MOD / "src/main/java/app/veil/ads/VeilAds.java").read_text(encoding="utf-8")
    consent = (MOD / "src/main/java/app/veil/ads/VeilConsent.java").read_text(encoding="utf-8")
    gradle = (MOD / "build.gradle.kts").read_text(encoding="utf-8")
    assert "user-messaging-platform:3.1.0" in gradle
    assert "loadAndShowConsentFormIfRequired" in consent and "requestConsentInfoUpdate" in consent
    # the SDK starts and ads load only after consent allows it
    assert ads.index("consent.gather") < ads.index("MobileAds.initialize")
    assert "!consented" in ads and "public void start(Activity" in ads


def test_play_data_safety_matches_the_code():
    doc = (MOD.parent / "docs" / "play-data-safety.md").read_text(encoding="utf-8")
    manifests = "".join(p.read_text(encoding="utf-8") for p in MOD.parent.glob("*/src/main/AndroidManifest.xml"))
    perms = set(re.findall(r'uses-permission android:name="([^"]+)"', manifests))
    assert perms == {"android.permission.INTERNET"}, perms
    assert "`INTERNET`" in doc and "AD_ID" in doc
    for needed in ("User Messaging Platform", "targetSdk", "bundleRelease", "account/delete", "consent gate"):
        assert needed in doc, needed


def test_deletion_page_exists_for_play_and_app_store():
    page = (ROOT / "veil-chrome/site/account/delete/index.html").read_text(encoding="utf-8")
    assert "Delete your Cumulus ID account" in page and "id.cumuluscloud.app" in page
    assert "<form" not in page and "password" not in page.lower()  # never collects credentials
