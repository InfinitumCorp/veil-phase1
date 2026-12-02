import XCTest
@testable import VeilLogic

final class AdPolicyTests: XCTestCase {
    private let testInfo: [String: Any] = [
        AdPolicy.appIDKey: AdPolicy.testAppID,
        AdPolicy.bannerKey: AdPolicy.testBannerUnitID,
        AdPolicy.interstitialKey: AdPolicy.testInterstitialUnitID,
    ]

    // Shaped like production IDs; not real units.
    private let productionShaped: [String: Any] = [
        AdPolicy.appIDKey: "ca-app-pub-1111111111111111~2222222222",
        AdPolicy.bannerKey: "ca-app-pub-1111111111111111/3333333333",
        AdPolicy.interstitialKey: "ca-app-pub-1111111111111111/4444444444",
    ]

    func testShippedTestIDsAreGooglesSampleIDs() {
        XCTAssertEqual(AdPolicy.testAppID, "ca-app-pub-3940256099942544~3347511713")
        XCTAssertEqual(AdPolicy.testBannerUnitID, "ca-app-pub-3940256099942544/6300978111")
        XCTAssertEqual(AdPolicy.testInterstitialUnitID, "ca-app-pub-3940256099942544/1033173712")
        for id in [AdPolicy.testAppID, AdPolicy.testBannerUnitID, AdPolicy.testInterstitialUnitID] {
            XCTAssertTrue(AdPolicy.isGoogleTestID(id), id)
        }
        XCTAssertFalse(AdPolicy.isGoogleTestID("ca-app-pub-39402560999425440/1033173712"))
    }

    func testFormat() {
        XCTAssertTrue(AdPolicy.isWellFormedAppID(AdPolicy.testAppID))
        XCTAssertFalse(AdPolicy.isWellFormedAppID(AdPolicy.testBannerUnitID))
        XCTAssertTrue(AdPolicy.isWellFormedUnitID(AdPolicy.testBannerUnitID))
        XCTAssertFalse(AdPolicy.isWellFormedUnitID(AdPolicy.testAppID))
        for bad in ["", "$(VEIL_ADMOB_APP_ID)", "ca-app-pub-123~1234567890", "ca-app-pub-3940256099942544~334751171x",
                    "ca-app-pub-3940256099942544~3347511713~1", "pub-3940256099942544~3347511713"] {
            XCTAssertFalse(AdPolicy.isWellFormedAppID(bad), bad)
            XCTAssertFalse(AdPolicy.isWellFormedUnitID(bad), bad)
        }
    }

    func testDebugUsesTestIDs() {
        let decision = AdPolicy.decide(info: testInfo, debugBuild: true, platformSupportsAds: true)
        XCTAssertEqual(decision, .on(AdUnitIDs(appID: AdPolicy.testAppID, banner: AdPolicy.testBannerUnitID, interstitial: AdPolicy.testInterstitialUnitID), test: true))
    }

    func testReleaseRefusesTestIDs() {
        let decision = AdPolicy.decide(info: testInfo, debugBuild: false, platformSupportsAds: true)
        XCTAssertFalse(decision.isOn)
    }

    func testReleaseAcceptsProductionIDs() {
        let decision = AdPolicy.decide(info: productionShaped, debugBuild: false, platformSupportsAds: true)
        guard case .on(let ids, let test) = decision else { return XCTFail("\(decision)") }
        XCTAssertFalse(test)
        XCTAssertEqual(ids.banner, "ca-app-pub-1111111111111111/3333333333")
    }

    func testOffOnMacOS() {
        XCTAssertFalse(AdPolicy.decide(info: testInfo, debugBuild: true, platformSupportsAds: false).isOn)
    }

    func testUnresolvedBuildSettingIsOff() {
        var info = testInfo
        info[AdPolicy.appIDKey] = "$(VEIL_ADMOB_APP_ID)"
        XCTAssertFalse(AdPolicy.decide(info: info, debugBuild: true, platformSupportsAds: true).isOn)
        info = testInfo
        info.removeValue(forKey: AdPolicy.bannerKey)
        XCTAssertFalse(AdPolicy.decide(info: info, debugBuild: true, platformSupportsAds: true).isOn)
    }

    func testMixedOrForeignPublisherIsOff() {
        var mixed = productionShaped
        mixed[AdPolicy.bannerKey] = AdPolicy.testBannerUnitID
        XCTAssertFalse(AdPolicy.decide(info: mixed, debugBuild: true, platformSupportsAds: true).isOn)

        var foreign = productionShaped
        foreign[AdPolicy.interstitialKey] = "ca-app-pub-9999999999999999/4444444444"
        XCTAssertFalse(AdPolicy.decide(info: foreign, debugBuild: false, platformSupportsAds: true).isOn)
    }

    func testPacerWaitsForNthTabAndInterval() {
        var pacer = InterstitialPacer(everyNthTab: 3, minimumInterval: 60)
        let t0 = Date(timeIntervalSince1970: 1_000)
        XCTAssertFalse(pacer.noteNewTab(now: t0))
        XCTAssertFalse(pacer.noteNewTab(now: t0))
        XCTAssertTrue(pacer.noteNewTab(now: t0))
        pacer.didShow(at: t0)
        XCTAssertFalse(pacer.noteNewTab(now: t0.addingTimeInterval(1)))
        XCTAssertFalse(pacer.noteNewTab(now: t0.addingTimeInterval(2)))
        XCTAssertFalse(pacer.noteNewTab(now: t0.addingTimeInterval(30)), "too soon after the last one")
        XCTAssertTrue(pacer.noteNewTab(now: t0.addingTimeInterval(61)))
    }

    func testPacerNotShownMeansStillDue() {
        var pacer = InterstitialPacer(everyNthTab: 2, minimumInterval: 0)
        let now = Date()
        XCTAssertFalse(pacer.noteNewTab(now: now))
        XCTAssertTrue(pacer.noteNewTab(now: now))
        // The ad was not ready, so nothing was shown: the next tab tries again.
        XCTAssertTrue(pacer.noteNewTab(now: now))
        pacer.reset()
        XCTAssertFalse(pacer.noteNewTab(now: now))
    }
}
