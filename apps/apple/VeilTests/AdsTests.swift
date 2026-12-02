import XCTest
import VeilLogic
@testable import Veil

@MainActor
final class AdsTests: XCTestCase {
    private var info: [String: Any] { Bundle.main.infoDictionary ?? [:] }

    func testBuiltInfoPlistCarriesTheTestIDs() {
        XCTAssertEqual(info[AdPolicy.appIDKey] as? String, AdPolicy.testAppID)
        XCTAssertEqual(info[AdPolicy.bannerKey] as? String, AdPolicy.testBannerUnitID)
        XCTAssertEqual(info[AdPolicy.interstitialKey] as? String, AdPolicy.testInterstitialUnitID)
    }

    func testAdsAreOffWhileUnitTestsRun() {
        XCTAssertFalse(VeilAds.shared.decision.isOn)
        XCTAssertNil(VeilAds.shared.bannerUnitID)
        // Inert when off: no crash, no presentation.
        VeilAds.shared.noteNewTab()
        VeilAds.shared.resetForNewIdentity()
    }

    func testPlatformDecision() {
        let ads = VeilAds(info: info, environment: [:])
        #if os(iOS)
        #if DEBUG
        XCTAssertEqual(ads.bannerUnitID, AdPolicy.testBannerUnitID)
        #else
        XCTAssertNil(ads.bannerUnitID, "Release refuses Google TEST IDs")
        #endif
        #else
        XCTAssertNil(ads.bannerUnitID, "Google Mobile Ads does not run on macOS")
        #endif
    }

    func testNewTabStillWorksWithAdsOff() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        let before = model.tabs.count
        model.newTab()
        XCTAssertEqual(model.tabs.count, before + 1)
    }
}
