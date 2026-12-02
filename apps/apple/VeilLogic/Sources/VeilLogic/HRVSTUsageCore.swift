import Foundation

/// The rules of Infinitum HRVST's official collector (`src/collector/hrvst-usage.js`)
/// in Swift, so the iOS app sends exactly what that script would send.
/// Foundation-only, so Linux CI tests it.
///
/// API (HRVST README, "Usage collection"):
///   POST {endpoint}/consents  { app }                         create the collection record
///   POST {endpoint}/events    { app, events: [{ name, at, props? }] }  at most 100 per batch
/// Both take the person's Cumulus ID token as `Authorization: Bearer`.
///
/// VEIL differs from the web collector in two ways, both narrower:
/// it records nothing while signed out (the web script queues and sends after sign-in,
/// which would tie anonymous use to the account), and it drops the queue on New Identity.
public enum HRVSTUsageRules {
    public static let maxQueue = 100
    public static let maxBatch = 100
    public static let flushAt = 20
    public static let flushSeconds: TimeInterval = 15
    public static let retrySeconds: TimeInterval = 30
    public static let maxProps = 8
    public static let maxStringLength = 80

    /// `^[a-z][a-z0-9_.:-]{0,63}$`
    public static func isValidName(_ name: String) -> Bool {
        matches(name, #"^[a-z][a-z0-9_.:-]{0,63}$"#)
    }

    /// HRVST's server rule for an app id: `^[a-z][a-z0-9-]{1,40}$`.
    public static func isValidApp(_ app: String) -> Bool {
        matches(app, #"^[a-z][a-z0-9-]{1,40}$"#)
    }

    /// `^[a-z][a-z0-9_]{0,31}$`, and not an identity, contact or location word.
    public static func isAllowedKey(_ key: String) -> Bool {
        guard matches(key, #"^[a-z][a-z0-9_]{0,31}$"#) else { return false }
        return !isBlocked(key)
    }

    /// The collector's blocked words, word for word (HRVST's server drops the same).
    static let blockedWords: [String] = [
        "email", "mail", "phone", "tel", "name", "address", "addr", "ip", "lat", "lng", "lon", "latitude", "longitude",
        "geo", "location", "loc", "gps", "device", "ua", "useragent", "agent", "token", "password", "pass", "card",
        "cid", "user", "userid", "uid", "id", "account", "session", "cookie", "fingerprint", "imei", "mac", "serial",
    ]
    static let blockedInside = blockedWords.filter { $0.count >= 4 }

    /// The collector's `blocked`: a whole word between underscores, or a word of four letters
    /// or more anywhere in the key ("firstname", "homeaddress", "devicemodel").
    static func isBlocked(_ key: String) -> Bool {
        key.split(separator: "_", omittingEmptySubsequences: false).contains { blockedWords.contains(String($0)) }
            || blockedInside.contains { key.contains($0) }
    }

    /// The collector's `clean`: at most 8 props, booleans, finite numbers and strings of 80 or fewer characters.
    /// Props are taken in key order so the result does not depend on dictionary order.
    public static func clean(_ props: [String: HRVSTValue]?) -> [String: HRVSTValue]? {
        guard let props else { return nil }
        var out: [String: HRVSTValue] = [:]
        for key in props.keys.sorted() {
            if out.count >= maxProps { break }
            guard isAllowedKey(key), let value = props[key] else { continue }
            switch value {
            case .bool:
                out[key] = value
            case .number(let number):
                if number.isFinite { out[key] = value }
            case .string(let text):
                if text.count <= maxStringLength { out[key] = value }
            }
        }
        return out.isEmpty ? nil : out
    }

    private static func matches(_ text: String, _ pattern: String) -> Bool {
        text.range(of: pattern, options: .regularExpression) != nil
    }
}

public enum HRVSTValue: Equatable, Sendable {
    case bool(Bool)
    case number(Double)
    case string(String)

    var json: Any {
        switch self {
        case .bool(let value): return value
        case .number(let value):
            if value.rounded() == value, abs(value) < 1e15 { return Int(value) }
            return value
        case .string(let value): return value
        }
    }
}

public struct HRVSTEvent: Equatable, Sendable {
    public var name: String
    /// ISO 8601 with milliseconds, as `new Date().toISOString()` writes it.
    public var at: String
    public var props: [String: HRVSTValue]?

    public init(name: String, at: String, props: [String: HRVSTValue]? = nil) {
        self.name = name
        self.at = at
        self.props = props
    }

    public static func timestamp(_ date: Date) -> String {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        formatter.timeZone = TimeZone(identifier: "UTC")
        return formatter.string(from: date)
    }
}

/// The waiting events. At most 100; the oldest go first when it is full.
public struct HRVSTQueue: Equatable, Sendable {
    public private(set) var events: [HRVSTEvent] = []

    public init() {}

    public var count: Int { events.count }
    public var isEmpty: Bool { events.isEmpty }

    /// Returns false when the name is not one HRVST accepts (nothing is queued).
    @discardableResult
    public mutating func track(_ name: String, props: [String: HRVSTValue]? = nil, at date: Date) -> Bool {
        guard HRVSTUsageRules.isValidName(name) else { return false }
        events.append(HRVSTEvent(name: name, at: HRVSTEvent.timestamp(date), props: HRVSTUsageRules.clean(props)))
        if events.count > HRVSTUsageRules.maxQueue {
            events.removeFirst(events.count - HRVSTUsageRules.maxQueue)
        }
        return true
    }

    public mutating func takeBatch() -> [HRVSTEvent] {
        let batch = Array(events.prefix(HRVSTUsageRules.maxBatch))
        events.removeFirst(batch.count)
        return batch
    }

    /// A batch that failed for a reason other than being malformed goes back in front, still at most 100.
    public mutating func putBack(_ batch: [HRVSTEvent]) {
        events = batch + events
        if events.count > HRVSTUsageRules.maxQueue {
            events.removeLast(events.count - HRVSTUsageRules.maxQueue)
        }
    }

    public mutating func clear() {
        events = []
    }
}

public enum HRVSTSendOutcome: Equatable, Sendable {
    case sent
    /// The server called the batch malformed (400 or 413): drop it.
    case drop
    /// Offline, busy, signed out, or Tor not ready: keep it and try again later.
    case retry

    public static func classify(status: Int?) -> HRVSTSendOutcome {
        guard let status else { return .retry }
        if (200..<300).contains(status) { return .sent }
        if status == 400 || status == 413 { return .drop }
        return .retry
    }
}

/// Where VEIL sends usage. Read from the signed app registry's `hrvst` block:
/// `{ "endpoint": "https://<hrvst host>/v1/usage", "app": "veil-browser" }`.
/// No endpoint means nothing is sent: no HRVST host is invented here.
public struct HRVSTEndpoint: Equatable, Sendable {
    public var base: URL
    public var app: String

    public static let defaultApp = "veil-browser"

    public static func read(_ registry: [String: Any]) -> HRVSTEndpoint? {
        guard let block = registry["hrvst"] as? [String: Any],
              let text = block["endpoint"] as? String,
              let url = URL(string: text) else { return nil }
        guard url.scheme?.lowercased() == "https", url.host?.isEmpty == false,
              url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else { return nil }
        let app = (block["app"] as? String) ?? defaultApp
        guard HRVSTUsageRules.isValidApp(app) else { return nil }
        var trimmed = url.absoluteString
        while trimmed.hasSuffix("/") { trimmed.removeLast() }
        guard let base = URL(string: trimmed) else { return nil }
        return HRVSTEndpoint(base: base, app: app)
    }

    public var consentsURL: URL { URL(string: base.absoluteString + "/consents")! }
    public var eventsURL: URL { URL(string: base.absoluteString + "/events")! }

    public func consentsBody() -> Data {
        (try? JSONSerialization.data(withJSONObject: ["app": app], options: [.sortedKeys])) ?? Data()
    }

    public func eventsBody(_ events: [HRVSTEvent]) -> Data {
        let list: [[String: Any]] = events.map { event in
            var object: [String: Any] = ["name": event.name, "at": event.at]
            if let props = event.props {
                object["props"] = props.mapValues { $0.json }
            }
            return object
        }
        return (try? JSONSerialization.data(withJSONObject: ["app": app, "events": list], options: [.sortedKeys])) ?? Data()
    }
}
