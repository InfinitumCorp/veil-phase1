import Foundation

/// The AdMob identifiers the app reads from its Info.plist.
public struct AdUnitIDs: Equatable, Sendable {
    public var appID: String
    public var banner: String
    public var interstitial: String

    public init(appID: String, banner: String, interstitial: String) {
        self.appID = appID
        self.banner = banner
        self.interstitial = interstitial
    }
}

/// Decides whether the iOS app may start Google Mobile Ads, and with which IDs.
///
/// The IDs come from build settings (`VEIL_ADMOB_*` in `generate_project.py`)
/// through Info.plist. The repository ships only Google's public TEST IDs:
/// they serve sample ads and earn nothing. A Debug build uses them so the ad
/// hook can be seen working. A Release build refuses them, so a build with
/// TEST IDs never ships ads; dropping Infinitum's production IDs into the
/// build settings turns Release ads on.
public enum AdPolicy {
    /// Info.plist keys. `GADApplicationIdentifier` is the key the SDK itself reads.
    public static let appIDKey = "GADApplicationIdentifier"
    public static let bannerKey = "VEILAdMobBannerUnitID"
    public static let interstitialKey = "VEILAdMobInterstitialUnitID"

    /// Google's published sample publisher. Everything under it is a TEST ID.
    public static let googleTestPublisher = "ca-app-pub-3940256099942544"
    /// TEST App ID (Google sample). Replace with the production App ID.
    public static let testAppID = "ca-app-pub-3940256099942544~3347511713"
    /// TEST banner unit (Google sample). Replace with the production unit.
    public static let testBannerUnitID = "ca-app-pub-3940256099942544/6300978111"
    /// TEST interstitial unit (Google sample). Replace with the production unit.
    public static let testInterstitialUnitID = "ca-app-pub-3940256099942544/1033173712"

    public enum Decision: Equatable, Sendable {
        case off(reason: String)
        case on(AdUnitIDs, test: Bool)

        public var ids: AdUnitIDs? {
            if case .on(let ids, _) = self { return ids }
            return nil
        }

        public var isOn: Bool { ids != nil }
    }

    public static func isGoogleTestID(_ id: String) -> Bool {
        id.hasPrefix(googleTestPublisher + "~") || id.hasPrefix(googleTestPublisher + "/")
    }

    /// `ca-app-pub-<16 digits>~<10 digits>`
    public static func isWellFormedAppID(_ id: String) -> Bool {
        wellFormed(id, separator: "~")
    }

    /// `ca-app-pub-<16 digits>/<10 digits>`
    public static func isWellFormedUnitID(_ id: String) -> Bool {
        wellFormed(id, separator: "/")
    }

    /// The publisher part, `ca-app-pub-<16 digits>`, of a well-formed ID.
    public static func publisher(of id: String) -> String? {
        guard isWellFormedAppID(id) || isWellFormedUnitID(id) else { return nil }
        return String(id.prefix("ca-app-pub-".count + 16))
    }

    /// - Parameters:
    ///   - info: the app's Info.plist dictionary.
    ///   - debugBuild: true for a Debug build (`#if DEBUG`).
    ///   - platformSupportsAds: false on macOS, where Google Mobile Ads does not exist.
    public static func decide(info: [String: Any], debugBuild: Bool, platformSupportsAds: Bool) -> Decision {
        guard platformSupportsAds else { return .off(reason: "Google Mobile Ads runs on iOS only.") }
        func value(_ key: String) -> String {
            ((info[key] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        }
        let ids = AdUnitIDs(appID: value(appIDKey), banner: value(bannerKey), interstitial: value(interstitialKey))
        guard isWellFormedAppID(ids.appID) else { return .off(reason: "No AdMob App ID in Info.plist.") }
        guard isWellFormedUnitID(ids.banner), isWellFormedUnitID(ids.interstitial) else {
            return .off(reason: "AdMob ad unit IDs are missing or malformed.")
        }
        let all = [ids.appID, ids.banner, ids.interstitial]
        let tests = all.filter(isGoogleTestID).count
        if tests != 0 && tests != all.count {
            return .off(reason: "AdMob IDs mix Google TEST IDs with production IDs.")
        }
        let publishers = Set(all.compactMap(publisher(of:)))
        guard publishers.count == 1 else {
            return .off(reason: "AdMob ad units belong to another publisher than the App ID.")
        }
        let test = tests == all.count
        if test && !debugBuild {
            return .off(reason: "Release build carries Google TEST AdMob IDs; set the production IDs.")
        }
        return .on(ids, test: test)
    }

    private static func wellFormed(_ id: String, separator: Character) -> Bool {
        let prefix = "ca-app-pub-"
        guard id.hasPrefix(prefix) else { return false }
        let rest = id.dropFirst(prefix.count)
        let parts = rest.split(separator: separator, omittingEmptySubsequences: false)
        guard parts.count == 2 else { return false }
        let digits = CharacterSet(charactersIn: "0123456789")
        func allDigits(_ s: Substring) -> Bool {
            !s.isEmpty && s.unicodeScalars.allSatisfy { digits.contains($0) }
        }
        return parts[0].count == 16 && allDigits(parts[0]) && parts[1].count == 10 && allDigits(parts[1])
    }
}

/// Paces interstitials so they appear only at a natural break (opening a new
/// tab), never on the first one, and not more often than `minimumInterval`.
public struct InterstitialPacer: Equatable, Sendable {
    public var everyNthTab: Int
    public var minimumInterval: TimeInterval
    public private(set) var tabsSinceLast: Int = 0
    public private(set) var lastShown: Date?

    public init(everyNthTab: Int = 4, minimumInterval: TimeInterval = 180) {
        self.everyNthTab = max(1, everyNthTab)
        self.minimumInterval = max(0, minimumInterval)
    }

    /// Call once per new tab. Returns true when an interstitial should be shown now.
    public mutating func noteNewTab(now: Date) -> Bool {
        tabsSinceLast += 1
        guard tabsSinceLast >= everyNthTab else { return false }
        if let last = lastShown, now.timeIntervalSince(last) < minimumInterval { return false }
        return true
    }

    /// Call when an interstitial was actually presented.
    public mutating func didShow(at date: Date) {
        lastShown = date
        tabsSinceLast = 0
    }

    /// New Identity forgets when the last ad was shown, like everything else.
    public mutating func reset() {
        tabsSinceLast = 0
        lastShown = nil
    }
}
