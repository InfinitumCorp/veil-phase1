import XCTest
@testable import VeilLogic

final class HRVSTUsageCoreTests: XCTestCase {
    private let now = Date(timeIntervalSince1970: 1_796_000_000)

    func testNamesFollowTheCollector() {
        for good in ["new_tab", "app.open", "sign_in", "a", "panel:toggle", "x-1"] {
            XCTAssertTrue(HRVSTUsageRules.isValidName(good), good)
        }
        for bad in ["", "New_tab", "1tab", "tab open", "_x", String(repeating: "a", count: 65), "tab/open"] {
            XCTAssertFalse(HRVSTUsageRules.isValidName(bad), bad)
        }
    }

    func testIdentityAndLocationKeysAreDropped() {
        for blocked in ["email", "user_id", "ip", "geo", "device", "session", "cid", "account_type", "home_address",
                        "lat", "url_user", "name", "token", "cookie", "firstname", "homeaddress", "devicemodel",
                        "username_len_bucket", "mac", "imei", "pass", "addr", "loc"] {
            XCTAssertFalse(HRVSTUsageRules.isAllowedKey(blocked), blocked)
        }
        for allowed in ["app", "count", "kind", "panel", "via", "ipsum", "idle", "tabs", "ok", "status", "source", "platform"] {
            XCTAssertTrue(HRVSTUsageRules.isAllowedKey(allowed), allowed)
        }
        XCTAssertFalse(HRVSTUsageRules.isAllowedKey("Kind"))
        XCTAssertFalse(HRVSTUsageRules.isAllowedKey(String(repeating: "k", count: 33)))
    }

    func testCleanKeepsAtMostEightSmallValues() {
        var props: [String: HRVSTValue] = [:]
        for index in 0..<12 { props["k\(index)"] = .number(Double(index)) }
        props["long"] = .string(String(repeating: "x", count: 81))
        props["ok"] = .string(String(repeating: "x", count: 80))
        props["nan"] = .number(.nan)
        props["email"] = .string("a@b.c")
        let cleaned = HRVSTUsageRules.clean(props) ?? [:]
        XCTAssertEqual(cleaned.count, 8)
        XCTAssertNil(cleaned["long"])
        XCTAssertNil(cleaned["nan"])
        XCTAssertNil(cleaned["email"])
        XCTAssertNil(HRVSTUsageRules.clean(["email": .string("x")]))
        let small = HRVSTUsageRules.clean([
            "long": .string(String(repeating: "x", count: 81)),
            "ok": .string(String(repeating: "x", count: 80)),
            "nan": .number(.nan),
            "inf": .number(.infinity),
            "on": .bool(true),
        ])
        XCTAssertEqual(small?.keys.sorted(), ["ok", "on"])
        XCTAssertNil(HRVSTUsageRules.clean(nil))
    }

    func testQueueHoldsAtMostOneHundredAndDropsTheOldest() {
        var queue = HRVSTQueue()
        XCTAssertFalse(queue.track("Bad Name", at: now))
        for index in 0..<105 { queue.track("e\(index)", at: now) }
        XCTAssertEqual(queue.count, 100)
        XCTAssertEqual(queue.events.first?.name, "e5")
        let batch = queue.takeBatch()
        XCTAssertEqual(batch.count, 100)
        XCTAssertTrue(queue.isEmpty)
        queue.track("later", at: now)
        queue.putBack(batch)
        XCTAssertEqual(queue.count, 100)
        XCTAssertEqual(queue.events.first?.name, "e5", "a failed batch goes back in front")
        XCTAssertFalse(queue.events.contains { $0.name == "later" }, "still at most 100 waiting")
        queue.clear()
        XCTAssertTrue(queue.isEmpty)
    }

    func testTimestampIsLikeToISOString() {
        XCTAssertEqual(HRVSTEvent.timestamp(Date(timeIntervalSince1970: 0)), "1970-01-01T00:00:00.000Z")
    }

    func testOutcomes() {
        XCTAssertEqual(HRVSTSendOutcome.classify(status: 200), .sent)
        XCTAssertEqual(HRVSTSendOutcome.classify(status: 202), .sent)
        XCTAssertEqual(HRVSTSendOutcome.classify(status: 400), .drop)
        XCTAssertEqual(HRVSTSendOutcome.classify(status: 413), .drop)
        for retry in [401, 403, 409, 429, 500, 503] {
            XCTAssertEqual(HRVSTSendOutcome.classify(status: retry), .retry, "\(retry)")
        }
        XCTAssertEqual(HRVSTSendOutcome.classify(status: nil), .retry)
    }

    func testEndpointComesOnlyFromTheRegistry() {
        XCTAssertNil(HRVSTEndpoint.read([:]), "no hrvst block: nothing is sent")
        XCTAssertNil(HRVSTEndpoint.read(["hrvst": ["endpoint": "http://h.example/v1/usage"]]))
        XCTAssertNil(HRVSTEndpoint.read(["hrvst": ["endpoint": "https://u:p@h.example/v1/usage"]]))
        XCTAssertNil(HRVSTEndpoint.read(["hrvst": ["endpoint": "https://h.example/v1/usage?x=1"]]))
        XCTAssertNil(HRVSTEndpoint.read(["hrvst": ["endpoint": "https://h.example/v1/usage", "app": "VEIL"]]))
        let endpoint = HRVSTEndpoint.read(["hrvst": ["endpoint": "https://h.example/v1/usage/"]])
        XCTAssertEqual(endpoint?.app, "veil-browser")
        XCTAssertEqual(endpoint?.consentsURL.absoluteString, "https://h.example/v1/usage/consents")
        XCTAssertEqual(endpoint?.eventsURL.absoluteString, "https://h.example/v1/usage/events")
    }

    func testBodiesMatchTheAPI() throws {
        let endpoint = try XCTUnwrap(HRVSTEndpoint.read(["hrvst": ["endpoint": "https://h.example/v1/usage"]]))
        XCTAssertEqual(String(data: endpoint.consentsBody(), encoding: .utf8), #"{"app":"veil-browser"}"#)
        let events = [
            HRVSTEvent(name: "new_tab", at: "2026-12-02T00:00:00.000Z"),
            HRVSTEvent(name: "app_open", at: "2026-12-02T00:00:01.000Z", props: ["app": .string("scalvs"), "panel": .bool(true), "n": .number(2)]),
        ]
        let object = try JSONSerialization.jsonObject(with: endpoint.eventsBody(events)) as? [String: Any]
        XCTAssertEqual(object?["app"] as? String, "veil-browser")
        let list = object?["events"] as? [[String: Any]]
        XCTAssertEqual(list?.count, 2)
        XCTAssertNil(list?[0]["props"])
        let props = list?[1]["props"] as? [String: Any]
        XCTAssertEqual(props?["app"] as? String, "scalvs")
        XCTAssertEqual(props?["panel"] as? Bool, true)
        XCTAssertEqual(props?["n"] as? Int, 2)
    }
}
