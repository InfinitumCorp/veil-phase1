import WebKit
import XCTest
@testable import Veil

final class AddressInterpreterTests: XCTestCase {
    func testCommandSpellingsAndPromptTidying() {
        XCTAssertEqual(AppCommands.parse("@scalvs hi")?.id, "scalvs")
        XCTAssertEqual(AppCommands.parse("@Scalus hi")?.id, "scalvs")
        XCTAssertEqual(AppCommands.parse("@CNDCTR go")?.id, "cndctr")
        XCTAssertEqual(AppCommands.parse("@conductor go")?.id, "cndctr")
        XCTAssertEqual(AppCommands.parse("  @scalvs   summarize\n this   page "), AppCommands.Command(id: "scalvs", prompt: "summarize this page"))
        XCTAssertEqual(AppCommands.parse("@scalvs"), AppCommands.Command(id: "scalvs", prompt: ""))
    }

    func testOrdinaryInputIsNotACommand() {
        for input in ["scalvs hi", "@scalvsx hi", "email@scalvs.com", "@", "@unknown hi", "https://scalvs.ai", "what is @scalvs", ""] {
            XCTAssertNil(AppCommands.parse(input), input)
        }
    }

    func testPromptsAreCapped() {
        let prompt = AppCommands.parse("@scalvs " + String(repeating: "x", count: AppCommands.maxPrompt + 50))?.prompt
        XCTAssertEqual(prompt?.count, AppCommands.maxPrompt)
    }

    func testSuggestionNeverSearchesOrRecordsHistory() throws {
        let (registry, _) = try fixtureRegistry()
        let suggestion = AppCommands.suggestion(for: "@scalvs summarize this page", registry: registry)
        XCTAssertEqual(suggestion?.label, "Ask SCALVS.ai™: summarize this page")
        XCTAssertEqual(suggestion?.sendToSearchEngine, false)
        XCTAssertEqual(suggestion?.recordInHistory, false)
        XCTAssertEqual(AppCommands.suggestion(for: "@cndctr export reports", registry: registry)?.label, "Run in /CNDCTR/™: export reports")
        XCTAssertEqual(AppCommands.suggestion(for: "@cndctr", registry: registry)?.label, "Open /CNDCTR/™")
        XCTAssertNil(AppCommands.suggestion(for: "@scalvs hi", registry: AppRegistry.empty))
    }

    func testPromptRidesInTheFragment() {
        let url = URL(string: AppCommands.panelURL(base: "https://apps.example/scalus?x=1", prompt: "a&b #c"))!
        XCTAssertEqual(url.query, "x=1")
        let fragment = String(url.fragment?.dropFirst("prompt=".count) ?? "")
        XCTAssertEqual(fragment.removingPercentEncoding, "a&b #c")
        XCTAssertEqual(AppCommands.panelURL(base: "https://apps.example/scalus#old", prompt: ""), "https://apps.example/scalus")
    }

    func testCommandOutcomeIsNotASearch() throws {
        let (registry, _) = try fixtureRegistry()
        let outcome = AddressInterpreter.decide("@scalvs summarize", registry: registry, settings: .veilDefault)
        guard case .command(let command) = outcome else { return XCTFail("expected a command") }
        XCTAssertEqual(command.id, "scalvs")
        XCTAssertFalse(outcome.recordsHistory)
        XCTAssertFalse(outcome.sendsToSearchEngine)
        let rows = AddressSuggestions.rows(for: "@scalvs summarize", registry: registry, settings: .veilDefault)
        XCTAssertEqual(rows.count, 1)
        XCTAssertFalse(rows.contains { if case .search = $0.kind { return true }; return false })
    }

    func testAddressesSearchAndBlockedSchemes() throws {
        let (registry, _) = try fixtureRegistry()
        let settings = VeilSettings.veilDefault
        guard case .navigate(let https) = AddressInterpreter.decide("example.com", registry: registry, settings: settings) else {
            return XCTFail("host")
        }
        XCTAssertEqual(https.absoluteString, "https://example.com")
        guard case .navigate(let upgraded) = AddressInterpreter.decide("http://example.com/a", registry: registry, settings: settings) else {
            return XCTFail("upgrade")
        }
        XCTAssertEqual(upgraded.scheme, "https")
        guard case .navigate(let onion) = AddressInterpreter.decide("http://example.onion/path", registry: registry, settings: settings) else {
            return XCTFail("onion")
        }
        XCTAssertEqual(onion.absoluteString, "http://example.onion/path")
        guard case .search(let search) = AddressInterpreter.decide("private search", registry: registry, settings: settings) else {
            return XCTFail("search")
        }
        XCTAssertEqual(search.host, "duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion")
        XCTAssertNotEqual(search.host, "duckduckgo.com")
        XCTAssertEqual(URLComponents(url: search, resolvingAgainstBaseURL: false)?.queryItems?.first?.value, "private search")
        for text in ["c++", "1+1=2 & a#b", "привет мир"] {
            let url = VeilSearch.query(text)
            let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedQuery ?? ""
            XCTAssertTrue(query.hasPrefix("q="), query)
            XCTAssertFalse(query.dropFirst(2).contains { "+&=# ".contains($0) || !$0.isASCII }, query)
            XCTAssertEqual(String(query.dropFirst(2)).removingPercentEncoding, text)
        }
        XCTAssertEqual(AppCommands.encodeURIComponent("é+ x"), "%C3%A9%2B%20x")
        for input in ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "blob:https://example.com/id"] {
            guard case .search = AddressInterpreter.decide(input, registry: registry, settings: settings) else {
                return XCTFail("\(input) must not navigate")
            }
        }
    }

    func testHostWithPortOrAtSignInThePathIsNotSearched() throws {
        let (registry, _) = try fixtureRegistry()
        for input in ["example.com:8080", "example.com:8080/a?b=1", "medium.com/@name", "example.com/?to=a@b.org"] {
            guard case .navigate(let url) = AddressInterpreter.decide(input, registry: registry, settings: .veilDefault) else {
                return XCTFail(input)
            }
            XCTAssertEqual(url.absoluteString, "https://\(input)")
        }
        guard case .blocked = AddressInterpreter.decide("192.168.1.5:8080/admin", registry: registry, settings: .veilDefault) else {
            return XCTFail("local host with a port")
        }
        for input in ["name@example.com", "name@example.com/x"] {
            guard case .search = AddressInterpreter.decide(input, registry: registry, settings: .veilDefault) else {
                return XCTFail(input)
            }
        }
    }

    func testLocalAddressesAreBlockedAndNotSearched() throws {
        let (registry, _) = try fixtureRegistry()
        for input in ["127.0.0.1", "http://localhost/", "https://192.168.1.5/admin", "http://[::1]/", "10.1.2.3", "http://169.254.1.1/", "printer.local"] {
            guard case .blocked = AddressInterpreter.decide(input, registry: registry, settings: .veilDefault) else {
                return XCTFail(input)
            }
            let rows = AddressSuggestions.rows(for: input, registry: registry, settings: .veilDefault)
            XCTAssertFalse(rows.contains { if case .search = $0.kind { return true }; return false }, input)
        }
        XCTAssertFalse(HostPolicy.isNonGlobal("8.8.8.8"))
        XCTAssertFalse(HostPolicy.isNonGlobal("example.com"))
        XCTAssertTrue(HostPolicy.isNonGlobal("0177.0.0.1"))
        XCTAssertTrue(HostPolicy.isNonGlobal("100.64.0.1"))
        XCTAssertTrue(HostPolicy.isNonGlobal("100.127.255.254"))
        XCTAssertFalse(HostPolicy.isNonGlobal("100.63.0.1"))
        XCTAssertFalse(HostPolicy.isNonGlobal("100.128.0.1"))
    }

    func testPublicHostNamesStartingLikeIPv6PrefixesAreAllowed() {
        for host in ["fdroid.org", "fcbarcelona.com", "fc2.com", "fe80.example", "fd.example"] {
            XCTAssertFalse(HostPolicy.isNonGlobal(host), host)
        }
        for host in ["[fd12:3456::1]", "fc00::1", "fe80::1", "febf::1", "::", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:c0a8:101"] {
            XCTAssertTrue(HostPolicy.isNonGlobal(host), host)
        }
        XCTAssertFalse(HostPolicy.isNonGlobal("2001:4860:4860::8888"))
        XCTAssertFalse(HostPolicy.isNonGlobal("::ffff:808:808"))
    }

    /// Every spelling of a local IPv6 address is local: [0::1] is ::1, and
    /// IPv4-compatible / NAT64 forms reach the IPv4 address inside them.
    func testOtherIPv6SpellingsAreNotPublic() throws {
        for host in ["[0::1]", "::0:1", "0000::0001", "0:0:0:0:0:0:0:0", "::127.0.0.1", "0::ffff:7f00:1",
                     "::ffff:10.0.0.1", "64:ff9b::7f00:1", "64:ff9b::192.168.0.1", "fe80::1%en0", "ff02::1",
                     "fec0::1", "FD00::1", "1::2::3", ":::", "::1:2:3:4:5:6:7:8", "1:2:3:4:5:6:7", "gggg::1", "::ffff:1.2.3"] {
            XCTAssertTrue(HostPolicy.isNonGlobal(host), host)
        }
        for host in ["2606:4700::1111", "64:ff9b::808:808", "::ffff:8.8.8.8", "1:2:3:4:5:6:7:8", "2001:db8:0:0:0:0:102:304"] {
            XCTAssertFalse(HostPolicy.isNonGlobal(host), host)
        }
        XCTAssertEqual(HostPolicy.parseIPv6("::ffff:1.2.3.4"), [0, 0, 0, 0, 0, 0xffff, 0x0102, 0x0304])
        let (registry, _) = try fixtureRegistry()
        for input in ["https://[0::1]/", "https://[::0:1]:8080/", "http://[::ffff:127.0.0.1]/"] {
            guard case .blocked = AddressInterpreter.decide(input, registry: registry, settings: .veilDefault) else {
                return XCTFail(input)
            }
        }
    }

    /// WebKit's URL parser reads all of these as 127.0.0.1 (or another IPv4
    /// address), so they must not pass as public host names.
    func testOtherIPv4SpellingsAndTrailingDotsAreNotPublic() throws {
        for host in ["2130706433", "127.1", "0x7f.0.0.1", "0x7f000001", "0177.0.0.1", "127.0.0.1.",
                     "localhost.", "printer.local.", "0", "0x", "foo.123", "08.8.8.8", "256.1.1.1"] {
            XCTAssertTrue(HostPolicy.isNonGlobal(host), host)
        }
        for host in ["8.8.8.8", "8.8.8.8.", "example.com", "example.com.", "1password.com", "123.com", "0x.example"] {
            XCTAssertFalse(HostPolicy.isNonGlobal(host), host)
        }
        let (registry, _) = try fixtureRegistry()
        for input in ["https://2130706433/", "http://127.1/", "https://0x7f.0.0.1/", "https://localhost./"] {
            guard case .blocked = AddressInterpreter.decide(input, registry: registry, settings: .veilDefault) else {
                return XCTFail(input)
            }
        }
    }

    func testRegistrySortAndHttpsOnly() throws {
        let names = ["+SPCTR™", "ÆTHER™", "/CNDCTR/™", "E(O)N™"]
        XCTAssertEqual(names.sorted { AppRegistry.sortKey($0) < AppRegistry.sortKey($1) }, ["ÆTHER™", "/CNDCTR/™", "E(O)N™", "+SPCTR™"])
        let data = try JSONSerialization.data(withJSONObject: [
            "signin": ["label": "Sign In", "url": "http://id.example/"],
            "apps": [
                ["id": "bad", "name": "Bad", "summary": "no", "url": "http://bad.example/"],
                ["id": "ok", "name": "Ok", "summary": "yes", "url": "https://ok.example/a"],
                ["id": "user", "name": "User", "summary": "no", "url": "https://user:pass@ok.example/"],
            ],
        ])
        let registry = try AppRegistry.load(data: data)
        XCTAssertNil(registry.signIn)
        XCTAssertEqual(registry.apps.map(\.id), ["ok"])
    }

    func testShippedRegistryMatchesTheBrowserList() throws {
        let shipped = try Data(contentsOf: RepoPaths.root.appendingPathComponent("veil-chrome/registry/registry.json"))
        let bundled = try Data(contentsOf: RepoPaths.apple.appendingPathComponent("Veil/Resources/registry.json"))
        let left = try JSONSerialization.jsonObject(with: shipped) as! NSDictionary
        let right = try JSONSerialization.jsonObject(with: bundled) as! NSDictionary
        XCTAssertEqual(left, right)
        let registry = try AppRegistry.load(data: bundled)
        XCTAssertEqual(registry.apps.map(\.id), ["cndctr", "cumulus", "mail", "fabric", "firm", "metatron", "scalvs"])
        XCTAssertEqual(registry.apps.filter(\.panel).map(\.id), ["cndctr", "scalvs"])
        XCTAssertEqual(registry.apps.filter(\.footer).map(\.id), ["fabric"])
        XCTAssertEqual(registry.signIn?.label, "Sign In")
        let raw = try JSONSerialization.jsonObject(with: bundled) as! [String: Any]
        // The shipped registry turns on the full Cumulus://ID sign-in (PKCE, public client "veil").
        let cid = try XCTUnwrap(try CumulusConfigReader.read(raw))
        XCTAssertEqual(cid.issuerString, "https://id.cumuluscloud.app/realms/cumulus")
        XCTAssertEqual(cid.authorizeURL.absoluteString, "https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/auth")
        XCTAssertEqual(cid.tokenURL.absoluteString, "https://id.cumuluscloud.app/realms/cumulus/protocol/openid-connect/token")
        XCTAssertEqual(cid.clientID, "veil")
        XCTAssertEqual(cid.redirectURI.absoluteString, "https://infinitumveil.app/cid/callback")
    }

    func testStartPageCopyAndColorsMatchTheBrowser() throws {
        let html = try String(contentsOf: RepoPaths.root.appendingPathComponent("veil-chrome/src/home/home.html"), encoding: .utf8)
        let script = try String(contentsOf: RepoPaths.root.appendingPathComponent("veil-chrome/src/home/home.js"), encoding: .utf8)
        let shell = try String(contentsOf: RepoPaths.root.appendingPathComponent("veil-prototype/static/index.html"), encoding: .utf8)
        XCTAssertTrue(html.contains("VEIL&lt;/&gt;"))
        XCTAssertTrue(html.contains(VeilCopy.searchPlaceholder))
        XCTAssertTrue(html.contains(VeilCopy.workspace))
        XCTAssertTrue(html.contains(VeilCopy.signIn))
        XCTAssertTrue(html.contains(VeilCopy.newCircuit))
        XCTAssertTrue(html.contains(VeilCopy.newIdentity))
        XCTAssertTrue(html.contains("Blockchain-governed&#8482;."))
        XCTAssertTrue(html.contains("&#169; 2026 Infinitum Corporation"))
        XCTAssertTrue(html.contains(VeilCopy.statusChecking))
        for text in [VeilCopy.statusConnected, VeilCopy.statusConnecting, VeilCopy.statusError, VeilCopy.statusBlocked] {
            XCTAssertTrue(script.contains(text), text)
        }
        XCTAssertTrue(shell.contains(VeilCopy.addressPlaceholder))
        let css = try String(contentsOf: RepoPaths.root.appendingPathComponent("veil-chrome/src/shared/veil.css"), encoding: .utf8)
        let shellCSS = try String(contentsOf: RepoPaths.root.appendingPathComponent("veil-prototype/static/shell.css"), encoding: .utf8)
        let theme = try String(contentsOf: RepoPaths.apple.appendingPathComponent("Veil/VeilTheme.swift"), encoding: .utf8)
        for hex in ["111820", "6b6b74", "e8e8ec", "f3f3f5", "1f5fd6", "5b3fd1", "49545e", "1f9d55", "d29a00", "d1342f"] {
            XCTAssertTrue(css.lowercased().contains("#\(hex)"), hex)
            XCTAssertTrue(theme.lowercased().contains("0x\(hex)"), hex)
        }
        for hex in ["eef0f3", "5f6670", "e3e4e8", "e2e5e9", "b4b8bf"] {
            XCTAssertTrue(shellCSS.lowercased().contains("#\(hex)"), hex)
            XCTAssertTrue(theme.lowercased().contains("0x\(hex)"), hex)
        }
        XCTAssertTrue(css.contains("Helvetica Neue"))
        XCTAssertTrue(shellCSS.contains("Helvetica Neue"))
        XCTAssertTrue(theme.contains("Helvetica Neue"))
    }

    func testAppleTreeDoesNotUseTheRetiredDomainOrADirectSession() throws {
        let forbidden = [
            ["infinitumcorporation", ".", "ai"].joined(),
            ["URLSession", ".", "shared"].joined(),
            ["connectionProxy", "Dictionary"].joined(),
        ]
        let root = RepoPaths.apple
        let files = try FileManager.default.subpathsOfDirectory(atPath: root.path)
        for relative in files where relative.hasSuffix(".swift") || relative.hasSuffix(".md") || relative.hasSuffix(".plist") || relative.hasSuffix(".json") || relative.hasSuffix(".yml") {
            let text = try String(contentsOf: root.appendingPathComponent(relative), encoding: .utf8)
            for needle in forbidden {
                XCTAssertFalse(text.contains(needle), "\(relative) contains \(needle)")
            }
        }
    }

    @MainActor
    func testSubmittingACommandDoesNotRecordHistory() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        model.addressText = "@scalvs summarize this page"
        model.submitAddress()
        XCTAssertTrue(model.history.isEmpty)
        XCTAssertEqual(model.panel?.appID, "scalvs")
        XCTAssertEqual(model.panel?.url.fragment?.removingPercentEncoding, "prompt=summarize this page")
        XCTAssertNil(model.panel?.url.query)
        model.openURL(URL(string: "https://example.com/")!, newTab: false)
        XCTAssertTrue(model.history.isEmpty)
        XCTAssertFalse(model.selected.showsStartPage)
        XCTAssertFalse(model.gate.allowsLoads)
        model.openURL(URL(string: "http://127.0.0.1/")!, newTab: false)
        XCTAssertEqual(model.selected.url?.host, "example.com")
    }

    @MainActor
    func testATabKeepsItsWebViewUntilItIsClosedOrTheSessionEnds() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        let first = model.selected.id
        let view = WKWebView(frame: .zero)
        let coordinator = WebCoordinator(model: model, tabID: first)
        model.keep(view, coordinator: coordinator, for: first)
        model.newTab()
        XCTAssertTrue(model.keptWebView(for: first)?.view === view, "switching tabs must not drop the web view")
        model.selectTab(first)
        XCTAssertTrue(model.keptWebView(for: first)?.coordinator === coordinator)

        model.closeTab(first)
        XCTAssertNil(model.keptWebView(for: first))
        model.keep(view, coordinator: coordinator, for: first)
        XCTAssertNil(model.keptWebView(for: first), "a closed tab gets no web view")

        let second = model.selected.id
        model.keep(view, coordinator: coordinator, for: second)
        model.newIdentity()
        XCTAssertNil(model.keptWebView(for: second))
        let third = model.selected.id
        model.keep(view, coordinator: coordinator, for: third)
        model.sessionGeneration += 1
        XCTAssertNil(model.keptWebView(for: third), "a view from an earlier session is not shown again")
    }

    @MainActor
    func testEachToastRestartsTheDismissTimer() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        let start = model.toastSerial
        model.toast = "first"
        model.toast = "second"
        XCTAssertEqual(model.toastSerial, start + 2, "a toast replacing another gets its own timer")
        model.toast = "second"
        XCTAssertEqual(model.toastSerial, start + 3, "the same text shown again gets a fresh timer")
        model.toast = nil
        XCTAssertEqual(model.toastSerial, start + 3, "hiding a toast starts no timer")
    }

    @MainActor
    func testOpeningAPanelAppKeepsThePageAddress() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        model.openURL(URL(string: "https://example.com/a")!, newTab: false)
        model.addressText = "@scalvs what is this"
        model.submitAddress()
        XCTAssertEqual(model.panel?.appID, "scalvs")
        XCTAssertEqual(model.addressText, "https://example.com/a", "the tab still shows its page")
        XCTAssertTrue(model.suggestions.isEmpty)
        model.menuOpen = true
        model.openCommand(AppCommands.Command(id: "cndctr", prompt: ""))
        XCTAssertEqual(model.addressText, "https://example.com/a")
        XCTAssertFalse(model.menuOpen)
        model.menuOpen = true
        model.openCommand(AppCommands.Command(id: "nope", prompt: ""))
        XCTAssertFalse(model.menuOpen, "the menu closes even when the app is missing")
        model.newTab()
        model.openCommand(AppCommands.Command(id: "scalvs", prompt: ""))
        XCTAssertEqual(model.addressText, "", "the start page has no address")
    }

    @MainActor
    func testOpeningThePanelInATabLeavesThePromptOut() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        model.addressText = "@scalvs a private question"
        model.submitAddress()
        XCTAssertEqual(model.panel?.url.fragment?.removingPercentEncoding, "prompt=a private question")
        model.openPanelInNewTab()
        XCTAssertNil(model.panel)
        XCTAssertEqual(model.tabs.count, 2)
        XCTAssertEqual(model.selected.url?.absoluteString, "https://apps.example/scalus")
        XCTAssertFalse(model.addressText.contains("private"))
    }

    @MainActor
    func testArrowKeysMoveSuggestionsOnlyWhenThereAreSome() throws {
        let (registry, json) = try fixtureRegistry()
        let model = makeModel(registry: registry, json: json)
        model.addressText = ""
        model.addressChanged()
        XCTAssertTrue(model.suggestions.isEmpty)
        XCTAssertFalse(model.moveSuggestion(1), "with no list the address field keeps the arrow key")
        model.addressText = "@scalvs summarize"
        model.addressChanged()
        XCTAssertFalse(model.suggestions.isEmpty)
        XCTAssertTrue(model.moveSuggestion(-1))
        XCTAssertEqual(model.suggestionIndex, model.suggestions.count - 1)
    }
}

@MainActor
func makeModel(registry: AppRegistry, json: [String: Any]) -> BrowserModel {
    BrowserModel(
        registry: registry,
        registryJSON: json,
        settingsStore: SettingsStore(store: MemoryKeyValueStore()),
        sessions: SessionStore(persistence: MemorySessionPersistence(), persists: false),
        tor: EmbeddedTorClient(configuration: .veilDefault, locator: .missing),
        fetcher: RefusingFetcher()
    )
}
