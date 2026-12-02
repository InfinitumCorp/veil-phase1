import SwiftUI
import VeilLogic

#if os(iOS) && canImport(GoogleMobileAds)
import GoogleMobileAds
import UIKit
#endif

/// Google AdMob on iOS: one standard banner on the start page and a paced
/// interstitial when a new tab opens. macOS has no Google Mobile Ads SDK, so
/// there everything here is inert.
///
/// IDs: `AdPolicy` reads them from Info.plist. The repository carries only
/// Google's TEST IDs (see `generate_project.py`); a Release build refuses them.
///
/// Requests ask for non-personalized ads (`npa=1`). VEIL never shows the App
/// Tracking Transparency prompt, so the SDK gets no advertising identifier.
/// The SDK's own connections do not go through VEIL's Tor proxy: only the
/// browsing web view is proxied (see README, "Ads").
@MainActor
final class VeilAds {
    static let shared = VeilAds()

    let decision: AdPolicy.Decision
    private var pacer = InterstitialPacer()

    #if os(iOS) && canImport(GoogleMobileAds)
    private var started = false
    private var interstitial: InterstitialAd?
    private var loadingInterstitial = false
    private let presentation = InterstitialPresentation()
    #endif

    init(info: [String: Any] = Bundle.main.infoDictionary ?? [:], environment: [String: String] = ProcessInfo.processInfo.environment) {
        #if DEBUG
        let debug = true
        #else
        let debug = false
        #endif
        #if os(iOS) && canImport(GoogleMobileAds)
        // Unit tests host the app; they must not reach an ad server.
        let supported = environment["XCTestConfigurationFilePath"] == nil && environment["VEIL_ADS_OFF"] == nil
        #else
        let supported = false
        #endif
        decision = AdPolicy.decide(info: info, debugBuild: debug, platformSupportsAds: supported)
    }

    var bannerUnitID: String? { decision.ids?.banner }

    /// Starts the SDK once and preloads the first interstitial.
    func start() {
        #if os(iOS) && canImport(GoogleMobileAds)
        guard decision.isOn, !started else { return }
        started = true
        MobileAds.shared.isApplicationMuted = true
        MobileAds.shared.start(completionHandler: nil)
        presentation.onDismiss = { [weak self] in
            self?.interstitial = nil
            self?.loadInterstitial()
        }
        loadInterstitial()
        #endif
    }

    /// The browser opened a new tab: show an interstitial when one is due and ready.
    func noteNewTab(now: Date = Date()) {
        guard decision.isOn else { return }
        guard pacer.noteNewTab(now: now) else { return }
        #if os(iOS) && canImport(GoogleMobileAds)
        guard let ad = interstitial, let root = VeilAds.topViewController() else {
            loadInterstitial()
            return
        }
        ad.fullScreenContentDelegate = presentation
        ad.present(from: root)
        pacer.didShow(at: now)
        #endif
    }

    /// New Identity: forget the ad pacing and any preloaded ad.
    func resetForNewIdentity() {
        pacer.reset()
        #if os(iOS) && canImport(GoogleMobileAds)
        interstitial = nil
        loadInterstitial()
        #endif
    }

    #if os(iOS) && canImport(GoogleMobileAds)
    func makeRequest() -> GoogleMobileAds.Request {
        let request = GoogleMobileAds.Request()
        let extras = Extras()
        extras.additionalParameters = ["npa": "1"]
        request.register(extras)
        return request
    }

    private func loadInterstitial() {
        guard started, interstitial == nil, !loadingInterstitial, let unit = decision.ids?.interstitial else { return }
        loadingInterstitial = true
        InterstitialAd.load(with: unit, request: makeRequest()) { [weak self] ad, _ in
            Task { @MainActor in
                guard let self else { return }
                self.loadingInterstitial = false
                self.interstitial = ad
            }
        }
    }

    static func topViewController() -> UIViewController? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let window = scenes.flatMap(\.windows).first(where: \.isKeyWindow) ?? scenes.first?.windows.first
        var top = window?.rootViewController
        while let presented = top?.presentedViewController {
            top = presented
        }
        return top
    }
    #endif
}

#if os(iOS) && canImport(GoogleMobileAds)
private final class InterstitialPresentation: NSObject, FullScreenContentDelegate {
    var onDismiss: (@MainActor () -> Void)?

    func adDidDismissFullScreenContent(_ ad: FullScreenPresentingAd) {
        let callback = onDismiss
        Task { @MainActor in callback?() }
    }

    func ad(_ ad: FullScreenPresentingAd, didFailToPresentFullScreenContentWithError error: Error) {
        let callback = onDismiss
        Task { @MainActor in callback?() }
    }
}

private struct BannerAdRepresentable: UIViewRepresentable {
    let unitID: String

    func makeUIView(context: Context) -> BannerView {
        let banner = BannerView(adSize: AdSizeBanner)
        banner.adUnitID = unitID
        return banner
    }

    func updateUIView(_ banner: BannerView, context: Context) {
        guard banner.rootViewController == nil else { return }
        banner.rootViewController = VeilAds.topViewController()
        banner.load(VeilAds.shared.makeRequest())
    }
}
#endif

/// The standard 320×50 AdMob banner. Renders nothing when ads are off
/// (macOS, unit tests, or a Release build without production IDs).
struct VeilAdBanner: View {
    @ViewBuilder
    var body: some View {
        #if os(iOS) && canImport(GoogleMobileAds)
        if let unit = VeilAds.shared.bannerUnitID {
            BannerAdRepresentable(unitID: unit)
                .frame(width: 320, height: 50)
                .frame(maxWidth: .infinity)
                .padding(.bottom, 14)
                .accessibilityIdentifier("start.ad")
        }
        #endif
    }
}
