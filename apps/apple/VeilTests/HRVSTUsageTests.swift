import XCTest
import VeilLogic
@testable import Veil

/// Records what would be sent to HRVST. No network.
final class RecordingJSONPoster: JSONPosting {
    struct Call: Equatable {
        var url: URL
        var body: Data
        var bearer: String
    }

    var calls: [Call] = []
    var statuses: [Int] = []
    var fails = false

    func postJSON(url: URL, body: Data, bearer: String) async throws -> HTTPResult {
        calls.append(Call(url: url, body: body, bearer: bearer))
        if fails { throw TorClientError.trafficPaused }
        let status = statuses.isEmpty ? 200 : statuses.removeFirst()
        return HTTPResult(status: status, body: Data("{}".utf8))
    }

    func events(at index: Int) -> [[String: Any]] {
        let object = try? JSONSerialization.jsonObject(with: calls[index].body) as? [String: Any]
        return object?["events"] as? [[String: Any]] ?? []
    }

    var eventCalls: [Call] { calls.filter { $0.url.path.hasSuffix("/events") } }
    var consentCalls: [Call] { calls.filter { $0.url.path.hasSuffix("/consents") } }
}

@MainActor
final class HRVSTUsageTests: XCTestCase {
    private let registry: [String: Any] = ["hrvst": ["endpoint": "https://hrvst.example/v1/usage"]]
    private var signedIn: String? = "cid-access-token"

    private func makeUsage(_ poster: RecordingJSONPoster, registry: [String: Any]? = nil) -> HRVSTUsage {
        HRVSTUsage(registryJSON: registry ?? self.registry, poster: poster, token: { [unowned self] in self.signedIn })
    }

    func testNoEndpointMeansNothingIsRecorded() async {
        let poster = RecordingJSONPoster()
        let usage = makeUsage(poster, registry: [:])
        XCTAssertFalse(usage.isCollecting)
        usage.track("new_tab")
        XCTAssertNil(usage.enable())
        XCTAssertNil(usage.flush())
        XCTAssertTrue(usage.queue.isEmpty)
        XCTAssertTrue(poster.calls.isEmpty)
    }

    func testSignedOutRecordsNothing() {
        signedIn = nil
        let poster = RecordingJSONPoster()
        let usage = makeUsage(poster)
        usage.track("new_tab")
        XCTAssertTrue(usage.queue.isEmpty, "anonymous use is never queued for a later account")
        XCTAssertTrue(poster.calls.isEmpty)
    }

    func testSignInCreatesTheRecordAndEventsAreSentWithTheToken() async throws {
        let poster = RecordingJSONPoster()
        let usage = makeUsage(poster)
        usage.beginSession()
        usage.track("new_tab", ["tabs": .number(2), "email": .string("a@b.c")])
        let created = await usage.enable()?.value
        XCTAssertEqual(created ?? usage.recordCreated, true)
        XCTAssertEqual(poster.consentCalls.count, 1)
        XCTAssertEqual(poster.consentCalls.first?.url.absoluteString, "https://hrvst.example/v1/usage/consents")
        XCTAssertEqual(poster.consentCalls.first?.bearer, "cid-access-token")
        await usage.flush()?.value
        let sent = try XCTUnwrap(poster.calls.lastIndex { $0.url.path.hasSuffix("/events") })
        let events = poster.events(at: sent)
        XCTAssertEqual(events.count, 1)
        XCTAssertEqual(events.first?["name"] as? String, "new_tab")
        let props = events.first?["props"] as? [String: Any]
        XCTAssertNotNil(props?["tabs"])
        XCTAssertNil(props?["email"], "identity keys never leave")
        XCTAssertTrue(usage.queue.isEmpty)
    }

    func testFailedSendIsKeptAndMalformedIsDropped() async {
        let poster = RecordingJSONPoster()
        let usage = makeUsage(poster)
        poster.fails = true
        usage.track("new_tab")
        await usage.flush()?.value
        XCTAssertEqual(usage.queue.count, 1, "Tor not ready: kept for later")
        poster.fails = false
        poster.statuses = [400]
        await usage.flush()?.value
        XCTAssertTrue(usage.queue.isEmpty, "a batch HRVST calls malformed is dropped")
    }

    func testNewIdentityDropsWhatIsWaiting() async {
        let poster = RecordingJSONPoster()
        let usage = makeUsage(poster)
        usage.track("new_tab")
        XCTAssertEqual(usage.queue.count, 1)
        usage.forget()
        XCTAssertTrue(usage.queue.isEmpty)
        XCTAssertFalse(usage.recordCreated)
        XCTAssertNil(usage.flush())
    }

    func testBrowserRecordsNothingWhileSignedOut() async throws {
        let (appRegistry, json) = try fixtureRegistry()
        var withHRVST = json
        withHRVST["hrvst"] = ["endpoint": "https://hrvst.example/v1/usage"]
        let poster = RecordingJSONPoster()
        let model = BrowserModel(
            registry: appRegistry,
            registryJSON: withHRVST,
            settingsStore: SettingsStore(store: MemoryKeyValueStore()),
            sessions: SessionStore(persistence: MemorySessionPersistence(), persists: false),
            tor: EmbeddedTorClient(configuration: .veilDefault, locator: .missing),
            fetcher: RefusingFetcher(),
            usagePoster: poster
        )
        XCTAssertNotNil(model.usage.endpoint)
        // Signed out: browsing actions record nothing.
        model.newTab()
        model.togglePanel(appID: "scalvs")
        XCTAssertTrue(model.usage.queue.isEmpty)
        XCTAssertTrue(poster.calls.isEmpty)
    }
}
