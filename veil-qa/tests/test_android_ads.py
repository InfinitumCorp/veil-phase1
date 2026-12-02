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
    sources = [str(p) for p in MOD.rglob("*.java") if "androidTest" not in p.parts and p.name not in ("VeilAds.java", "AdsJUnitTest.java")]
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
