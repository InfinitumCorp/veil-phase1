"""The Apple app's Xcode project and its AdMob wiring.

`apps/apple/scripts/generate_project.py` writes Veil.xcodeproj; the committed
project must be exactly what it writes, on any host. The AdMob IDs in the
repository must be Google's public TEST IDs, never production units: a
Release build refuses them (AdPolicy in VeilLogic), and production IDs are
added by Infinitum, not invented here.
"""
import importlib.util
import json
import plistlib
import re
import subprocess

TEST_PUBLISHER = "ca-app-pub-3940256099942544"
TEST_IDS = {
    "VEIL_ADMOB_APP_ID": "ca-app-pub-3940256099942544~3347511713",
    "VEIL_ADMOB_BANNER_ID": "ca-app-pub-3940256099942544/6300978111",
    "VEIL_ADMOB_INTERSTITIAL_ID": "ca-app-pub-3940256099942544/1033173712",
}
AD_ID = re.compile(r"ca-app-pub-\d{16}[~/]\d{10}")


def _generate(root, tmp_path, monkeypatch):
    script = root / "apps/apple/scripts/generate_project.py"
    spec = importlib.util.spec_from_file_location("veil_generate_project", script)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    monkeypatch.setattr(module, "PROJ", tmp_path / "Veil.xcodeproj")
    module.main()
    return tmp_path / "Veil.xcodeproj"


def test_committed_project_is_the_generators_output(root, tmp_path, monkeypatch):
    out = _generate(root, tmp_path, monkeypatch)
    committed = root / "apps/apple/Veil.xcodeproj"
    for rel in ("project.pbxproj", "xcshareddata/xcschemes/Veil.xcscheme"):
        assert (out / rel).read_bytes() == (committed / rel).read_bytes(), (
            f"{rel} differs from generate_project.py output; run python apps/apple/scripts/generate_project.py"
        )


def test_object_ids_do_not_depend_on_the_host_path_separator(root):
    source = (root / "apps/apple/scripts/generate_project.py").read_text(encoding="utf-8")
    assert "str(path.relative_to(ROOT))" not in source
    assert source.count(".relative_to(ROOT).as_posix()") == 2


def test_admob_ids_in_project_are_google_test_ids(root):
    pbx = (root / "apps/apple/Veil.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
    for key, value in TEST_IDS.items():
        found = re.findall(rf'{key} = "([^"]*)";', pbx)
        assert found == [value, value], (key, found)  # Debug and Release
    for match in AD_ID.findall(pbx):
        assert match.startswith(TEST_PUBLISHER), f"non-TEST AdMob ID in project: {match}"


def test_no_production_admob_ids_anywhere_in_the_tree(root):
    files = subprocess.run(["git", "ls-files"], cwd=root, capture_output=True, text=True, check=True).stdout.split()
    files.append("apps/apple/VeilLogic/Sources/VeilLogic/AdPolicy.swift")
    offenders = []
    for rel in set(files):
        path = root / rel
        if not path.is_file() or path.suffix in {".png", ".mar", ".dat", ".icns", ".ico", ".gpg"}:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError:
            continue
        for match in AD_ID.findall(text):
            if not match.startswith(TEST_PUBLISHER) and "test_apple_project.py" not in rel and "AdPolicyTests.swift" not in rel and "AdsTest.java" not in rel:
                offenders.append(f"{rel}: {match}")
    assert not offenders, offenders


def test_info_plist_reads_admob_ids_from_build_settings(root):
    with open(root / "apps/apple/Veil/Info.plist", "rb") as fh:
        info = plistlib.load(fh)
    assert info["GADApplicationIdentifier"] == "$(VEIL_ADMOB_APP_ID)"
    assert info["VEILAdMobBannerUnitID"] == "$(VEIL_ADMOB_BANNER_ID)"
    assert info["VEILAdMobInterstitialUnitID"] == "$(VEIL_ADMOB_INTERSTITIAL_ID)"
    assert info["GADDelayAppMeasurementInit"] is True
    networks = [item["SKAdNetworkIdentifier"] for item in info["SKAdNetworkItems"]]
    assert "cstr6suwn9.skadnetwork" in networks
    # No ATT prompt: VEIL never asks for the advertising identifier.
    assert "NSUserTrackingUsageDescription" not in info


def test_google_mobile_ads_is_pinned_and_ios_only(root):
    pbx = (root / "apps/apple/Veil.xcodeproj/project.pbxproj").read_text(encoding="utf-8")
    assert "GoogleMobileAds in Frameworks */ = {isa = PBXBuildFile; platformFilters = (ios, );" in pbx
    block = re.search(r'"swift-package-manager-google-mobile-ads" \*/ = \{(.*?)\n\t\t\};', pbx, re.S).group(1)
    version = re.search(r'kind = exactVersion;\s*version = "([^"]+)";', block).group(1)
    resolved = json.loads((root / "apps/apple/Veil.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved").read_text(encoding="utf-8"))
    pins = {pin["identity"]: pin for pin in resolved["pins"]}
    assert pins["swift-package-manager-google-mobile-ads"]["state"]["version"] == version
    assert "swift-package-manager-google-user-messaging-platform" in pins
    assert re.fullmatch(r"[0-9a-f]{40}", pins["swift-package-manager-google-mobile-ads"]["state"]["revision"])


def test_ads_code_stays_out_of_macos_and_tests(root):
    swift = (root / "apps/apple/Veil/VeilAds.swift").read_text(encoding="utf-8")
    # Every use of the SDK is behind the iOS-only import guard.
    assert swift.count("#if os(iOS) && canImport(GoogleMobileAds)") >= 5
    assert '"XCTestConfigurationFilePath"' in swift
    assert '["npa": "1"]' in swift
    start = (root / "apps/apple/Veil/StartPageView.swift").read_text(encoding="utf-8")
    assert "launcher\n                    VeilAdBanner()\n                    footer" in start
