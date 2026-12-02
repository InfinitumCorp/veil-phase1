import Foundation
import VeilLogic

/// JSON POST with a bearer token. The live poster is `ProxiedFormPoster`, so a
/// request can only leave through the local Tor SOCKS port.
protocol JSONPosting: AnyObject {
    func postJSON(url: URL, body: Data, bearer: String) async throws -> HTTPResult
}

/// Infinitum HRVST usage collection for the VEIL app, following HRVST's official
/// collector (`src/collector/hrvst-usage.js`) and the README's Usage API.
///
/// - Always on for a signed-in person, with no switch (HRVST rule). `beginSession`
///   creates the collection record (`POST /consents`), like the collector's `enable()`.
/// - Sends only an event name, its time, and a few small properties. VEIL never
///   tracks addresses, hosts, page titles, search text, or circuits.
/// - VEIL rules on top: nothing is recorded while signed out, every request goes
///   over Tor (refused when Tor is not ready, then retried), and New Identity or
///   sign-out drops whatever is waiting.
/// - No HRVST host is built in. Nothing is sent until the signed app registry has
///   an `hrvst.endpoint`.
@MainActor
final class HRVSTUsage {
    let endpoint: HRVSTEndpoint?
    private let poster: any JSONPosting
    private let token: @MainActor () -> String?
    private let now: () -> Date
    private(set) var queue = HRVSTQueue()
    private(set) var recordCreated = false
    private var ensuring: Task<Bool, Never>?
    private var sending: Task<Void, Never>?
    private var timer: Task<Void, Never>?
    private var recordFailedAt: Date?
    private var sendFailedAt: Date?
    private var generation = 0

    init(registryJSON: [String: Any], poster: any JSONPosting, token: @escaping @MainActor () -> String?, now: @escaping () -> Date = Date.init) {
        endpoint = HRVSTEndpoint.read(registryJSON)
        self.poster = poster
        self.token = token
        self.now = now
    }

    /// True when events would be recorded now.
    var isCollecting: Bool { endpoint != nil && token() != nil }

    /// Records one action. Ignored while signed out or with no HRVST endpoint.
    func track(_ name: String, _ props: [String: HRVSTValue]? = nil) {
        guard isCollecting else { return }
        guard queue.track(name, props: props, at: now()) else { return }
        enable()
        if queue.count >= HRVSTUsageRules.flushAt && !failedRecently(sendFailedAt) {
            flush()
        } else if timer == nil {
            schedule(after: HRVSTUsageRules.flushSeconds)
        }
    }

    /// A person just signed in. Anything left from an earlier session is dropped,
    /// so one account never receives another session's events.
    func beginSession() {
        reset()
        enable()
    }

    /// Sign-out or New Identity: drop the queue and ignore answers still on their way.
    func forget() {
        reset()
    }

    /// Creates the collection record once per sign-in. No UI.
    @discardableResult
    func enable() -> Task<Bool, Never>? {
        if let ensuring { return ensuring }
        guard !recordCreated, let endpoint, let bearer = token() else { return nil }
        if failedRecently(recordFailedAt) { return nil }
        let poster = self.poster
        let started = generation
        let task = Task { [weak self] () -> Bool in
            let status = try? await poster.postJSON(url: endpoint.consentsURL, body: endpoint.consentsBody(), bearer: bearer).status
            let ok = status.map { (200..<300).contains($0) } ?? false
            guard let self, self.generation == started else { return ok }
            self.ensuring = nil
            if ok {
                self.recordCreated = true
                self.recordFailedAt = nil
                self.flush()
            } else {
                self.recordFailedAt = self.now()
            }
            return ok
        }
        ensuring = task
        return task
    }

    /// Sends up to 100 waiting events. Returns the send so tests can wait for it.
    @discardableResult
    func flush() -> Task<Void, Never>? {
        timer?.cancel()
        timer = nil
        if let sending { return sending }
        guard let endpoint, let bearer = token(), !queue.isEmpty else { return nil }
        let batch = queue.takeBatch()
        let body = endpoint.eventsBody(batch)
        let poster = self.poster
        let started = generation
        let task = Task { [weak self] in
            let status = try? await poster.postJSON(url: endpoint.eventsURL, body: body, bearer: bearer).status
            guard let self, self.generation == started else { return }
            self.sending = nil
            switch HRVSTSendOutcome.classify(status: status) {
            case .sent:
                self.sendFailedAt = nil
                if !self.queue.isEmpty { self.schedule(after: HRVSTUsageRules.flushSeconds) }
            case .drop:
                if !self.queue.isEmpty { self.schedule(after: HRVSTUsageRules.flushSeconds) }
            case .retry:
                self.sendFailedAt = self.now()
                self.queue.putBack(batch)
                self.schedule(after: HRVSTUsageRules.retrySeconds)
            }
        }
        sending = task
        return task
    }

    private func reset() {
        generation += 1
        queue.clear()
        recordCreated = false
        ensuring = nil
        sending = nil
        timer?.cancel()
        timer = nil
        recordFailedAt = nil
        sendFailedAt = nil
    }

    private func failedRecently(_ date: Date?) -> Bool {
        guard let date else { return false }
        return now().timeIntervalSince(date) < HRVSTUsageRules.retrySeconds
    }

    private func schedule(after seconds: TimeInterval) {
        timer?.cancel()
        let started = generation
        timer = Task { [weak self] in
            try? await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
            guard !Task.isCancelled, let self, self.generation == started else { return }
            self.timer = nil
            self.flush()
        }
    }
}
