import Foundation

/// Address-bar commands. The words, the 2000-character cap, and the fragment
/// rule match `veil-browser/src/VeilAppCommands.sys.mjs`.
enum AppCommands {
    static let maxPrompt = 2000
    static let ordered: [(id: String, words: [String])] = [
        ("scalvs", ["scalvs", "scalus"]),
        ("cndctr", ["cndctr", "conductor"]),
    ]
    static let verbs = ["scalvs": "Ask", "cndctr": "Run in"]

    struct Command: Equatable {
        var id: String
        var prompt: String
    }

    static func parse(_ input: String) -> Command? {
        guard let commandExpression,
              let match = commandExpression.firstMatch(in: input, range: NSRange(input.startIndex..., in: input)) else {
            return nil
        }
        guard let wordRange = Range(match.range(at: 1), in: input) else { return nil }
        let word = input[wordRange].lowercased()
        guard let id = ordered.first(where: { $0.words.contains(word) })?.id else { return nil }
        var prompt = ""
        if match.range(at: 2).location != NSNotFound, let promptRange = Range(match.range(at: 2), in: input) {
            prompt = input[promptRange].replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        if prompt.count > maxPrompt {
            prompt = String(prompt.prefix(maxPrompt))
        }
        return Command(id: id, prompt: prompt)
    }

    struct Suggestion: Equatable {
        var id: String
        var prompt: String
        var label: String
        var recordInHistory = false
        var sendToSearchEngine = false
    }

    static func suggestion(for input: String, registry: AppRegistry) -> Suggestion? {
        guard let command = parse(input), let app = registry.app(id: command.id) else { return nil }
        let verb = verbs[command.id] ?? "Open"
        let label = command.prompt.isEmpty ? "Open \(app.name)" : "\(verb) \(app.name): \(command.prompt)"
        return Suggestion(id: command.id, prompt: command.prompt, label: label)
    }

    /// The prompt rides in the URL fragment, which is not sent to the server.
    static func panelURL(base: String, prompt: String) -> String {
        let baseWithoutHash = base.split(separator: "#", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? base
        guard !prompt.isEmpty else { return baseWithoutHash }
        return baseWithoutHash + "#prompt=" + encodeURIComponent(prompt)
    }

    static func encodeURIComponent(_ value: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_.!~*'()")
        return value.addingPercentEncoding(withAllowedCharacters: allowed) ?? value
    }

    private static let commandExpression: NSRegularExpression? = try? NSRegularExpression(
        pattern: #"^\s*@([A-Za-z]+)(?:\s+([\s\S]*))?$"#
    )
}

enum AddressOutcome: Equatable {
    case empty
    case command(AppCommands.Command)
    case navigate(URL)
    case search(URL)
    case blocked(String)

    var recordsHistory: Bool {
        switch self {
        case .navigate, .search: return true
        case .empty, .command, .blocked: return false
        }
    }

    var sendsToSearchEngine: Bool {
        if case .search = self { return true }
        return false
    }
}

enum NavigationVerdict: Equatable {
    case allow(URL)
    case block(String)
}

/// What may be loaded in a tab. Private and local addresses are refused so a
/// page cannot ask WebKit to connect to the device itself.
enum NavigationPolicy {
    static let localRefusal = "That address stays on the local network, so VEIL will not open it."
    static let schemeRefusal = "VEIL only opens https pages."

    static func classify(_ url: URL, settings: VeilSettings) -> NavigationVerdict {
        guard var components = URLComponents(url: url, resolvingAgainstBaseURL: false) else {
            return .block(schemeRefusal)
        }
        let scheme = (components.scheme ?? "").lowercased()
        if scheme == "about" {
            return .allow(url)
        }
        guard scheme == "http" || scheme == "https" else {
            return .block(schemeRefusal)
        }
        if components.user != nil || components.password != nil {
            return .block(schemeRefusal)
        }
        guard let host = components.host?.lowercased(), !host.isEmpty else {
            return .block(schemeRefusal)
        }
        if HostPolicy.isNonGlobal(host) {
            return .block(localRefusal)
        }
        let onion = host.hasSuffix(".onion") || host.hasSuffix(".onion.")
        if scheme == "http" {
            if onion && settings.allowOnionHTTP {
                return .allow(url)
            }
            if settings.httpsOnly && !onion {
                components.scheme = "https"
                guard let upgraded = components.url else { return .block(schemeRefusal) }
                return .allow(upgraded)
            }
            return .block(schemeRefusal)
        }
        return .allow(url)
    }
}

enum HostPolicy {
    static func isNonGlobal(_ host: String) -> Bool {
        var trimmed = host.trimmingCharacters(in: CharacterSet(charactersIn: "[]")).lowercased()
        // "localhost." and "127.0.0.1." are the same hosts to WebKit.
        if trimmed.hasSuffix("."), !trimmed.contains(":") { trimmed.removeLast() }
        if trimmed.isEmpty { return true }
        if trimmed == "localhost" || trimmed.hasSuffix(".localhost") || trimmed.hasSuffix(".local") || trimmed.hasSuffix(".localdomain") {
            return true
        }
        // IPv6 literals only: a host name such as fdroid.org or fcbarcelona.com
        // starts with "fd"/"fc" too and is an ordinary public site. Every
        // spelling of an address counts ([0::1] and [::0:1] are ::1), and a
        // literal that can't be parsed is refused.
        if trimmed.contains(":") {
            guard let groups = parseIPv6(trimmed) else { return true }
            return isNonGlobalIPv6(groups)
        }
        if let ipv4 = parseIPv4(trimmed) { return isNonGlobalIPv4(ipv4) }
        return false
    }

    /// The eight 16-bit groups of an IPv6 literal, with "::" expanded and a
    /// dotted IPv4 tail (::ffff:1.2.3.4) folded in; a zone (%en0) is ignored.
    /// `nil` if it is not a valid IPv6 address.
    static func parseIPv6(_ host: String) -> [Int]? {
        var text = host.split(separator: "%", maxSplits: 1, omittingEmptySubsequences: false).first.map(String.init) ?? host
        var tail: [Int] = []
        if let lastColon = text.lastIndex(of: ":"), text[text.index(after: lastColon)...].contains(".") {
            guard let octets = parseIPv4(String(text[text.index(after: lastColon)...])), octets.count == 4 else { return nil }
            tail = [octets[0] << 8 | octets[1], octets[2] << 8 | octets[3]]
            text = String(text[...lastColon])
            if !text.hasSuffix("::") { text.removeLast() }
        }
        func groups(_ part: String) -> [Int]? {
            if part.isEmpty { return [] }
            var values: [Int] = []
            for group in part.split(separator: ":", omittingEmptySubsequences: false) {
                guard (1...4).contains(group.count),
                      group.allSatisfy({ ("0"..."9").contains($0) || ("a"..."f").contains($0) || ("A"..."F").contains($0) }),
                      let value = Int(group, radix: 16) else { return nil }
                values.append(value)
            }
            return values
        }
        let halves = text.components(separatedBy: "::")
        guard halves.count <= 2, let head = groups(halves[0]) else { return nil }
        if halves.count == 2 {
            guard let rest = groups(halves[1]) else { return nil }
            let used = head.count + rest.count + tail.count
            guard used <= 7 else { return nil }
            return head + Array(repeating: 0, count: 8 - used) + rest + tail
        }
        guard head.count + tail.count == 8 else { return nil }
        return head + tail
    }

    private static func isNonGlobalIPv6(_ groups: [Int]) -> Bool {
        guard groups.count == 8 else { return true }
        let first = groups[0]
        if first & 0xfe00 == 0xfc00 { return true }                       // fc00::/7 unique local
        if first & 0xffc0 == 0xfe80 || first & 0xffc0 == 0xfec0 { return true }  // link-local, old site-local
        if first & 0xff00 == 0xff00 { return true }                       // multicast
        let embedded = [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff]
        // ::a.b.c.d (also :: and ::1), ::ffff:a.b.c.d and NAT64 64:ff9b::a.b.c.d
        // reach the IPv4 address inside them.
        if groups[0..<5].allSatisfy({ $0 == 0 }) && (groups[5] == 0 || groups[5] == 0xffff) {
            return isNonGlobalIPv4(embedded)
        }
        if groups[0] == 0x64 && groups[1] == 0xff9b && groups[2..<6].allSatisfy({ $0 == 0 }) {
            return isNonGlobalIPv4(embedded)
        }
        return false
    }

    /// Four plain decimal octets, or `[]` for any other host that WebKit's URL
    /// parser would still read as IPv4 (2130706433, 127.1, 0x7f.0.0.1,
    /// 0177.0.0.1 are all 127.0.0.1): those are refused. `nil` means this is
    /// not an IPv4 address.
    static func parseIPv4(_ host: String) -> [Int]? {
        var name = Substring(host)
        if name.hasSuffix(".") { name = name.dropLast() }
        let parts = name.split(separator: ".", omittingEmptySubsequences: false)
        guard let last = parts.last, endsInNumber(last) else { return nil }
        guard parts.count == 4 else { return [] }
        var octets: [Int] = []
        for part in parts {
            guard !part.isEmpty, part.count <= 3, part.allSatisfy({ ("0"..."9").contains($0) }),
                  let value = Int(part), (0...255).contains(value) else {
                return []
            }
            if part.count > 1, part.hasPrefix("0") { return [] }
            octets.append(value)
        }
        return octets
    }

    /// The URL standard's "ends in a number": the last label is all ASCII
    /// digits, or 0x followed by hex digits. Such a host is parsed as IPv4.
    private static func endsInNumber(_ label: Substring) -> Bool {
        if !label.isEmpty, label.allSatisfy({ ("0"..."9").contains($0) }) { return true }
        let lower = label.lowercased()
        return lower.hasPrefix("0x") && lower.dropFirst(2).allSatisfy(\.isHexDigit)
    }

    private static func isNonGlobalIPv4(_ octets: [Int]) -> Bool {
        if octets.isEmpty { return true }
        guard octets.count == 4 else { return true }
        let a = octets[0], b = octets[1]
        if a == 0 || a == 10 || a == 127 { return true }
        if a == 169 && b == 254 { return true }
        if a == 172 && (16...31).contains(b) { return true }
        if a == 192 && b == 168 { return true }
        if a == 100 && (64...127).contains(b) { return true }            // 100.64.0.0/10 shared (carrier NAT, tailnets)
        if a >= 224 { return true }
        return false
    }
}

enum VeilSearch {
    static let duckDuckGoOnion: URL = {
        guard let url = URL(string: "https://duckduckgogg42xjoc72x3sjasowoarfbgcmvfimaftt6twagswzczad.onion/") else {
            preconditionFailure("DuckDuckGo onion address is not a URL")
        }
        return url
    }()

    static func query(_ text: String) -> URL {
        var components = URLComponents(url: duckDuckGoOnion, resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "q", value: text)]
        return components?.url ?? duckDuckGoOnion
    }
}

enum AddressInterpreter {
    static func decide(_ raw: String, registry: AppRegistry, settings: VeilSettings) -> AddressOutcome {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return .empty }
        if let command = AppCommands.parse(text) {
            return .command(command)
        }
        // "example.com:8080", "localhost:3000" and "[::1]:8080" are a host and
        // a port, not a scheme: open them (local ones are then blocked) rather
        // than send the address to the search engine.
        if let hostPortURL = hostWithPortURL(text) {
            return outcome(for: hostPortURL, settings: settings)
        }
        if text.range(of: #"^[a-z][a-z0-9+.-]*:"#, options: [.regularExpression, .caseInsensitive]) != nil {
            if let url = directURL(text) {
                return outcome(for: url, settings: settings)
            }
            return .search(VeilSearch.query(text))
        }
        if let hostURL = hostURL(text) {
            return outcome(for: hostURL, settings: settings)
        }
        return .search(VeilSearch.query(text))
    }

    private static func outcome(for url: URL, settings: VeilSettings) -> AddressOutcome {
        switch NavigationPolicy.classify(url, settings: settings) {
        case .allow(let allowed): return .navigate(allowed)
        case .block(let reason): return .blocked(reason)
        }
    }

    static func looksLikeAddress(_ text: String) -> Bool {
        if text.range(of: #"^[a-z][a-z0-9+.-]*://"#, options: [.regularExpression, .caseInsensitive]) != nil {
            return true
        }
        if text.hasPrefix("@") { return false }
        return text.range(of: #"^[^\s]+\.[^\s]{2,}$"#, options: .regularExpression) != nil
    }

    private static func directURL(_ text: String) -> URL? {
        guard text.range(of: #"^[a-z][a-z0-9+.-]*:"#, options: [.regularExpression, .caseInsensitive]) != nil else {
            return nil
        }
        guard text.range(of: #"^https?://"#, options: [.regularExpression, .caseInsensitive]) != nil else {
            return nil
        }
        return URL(string: text)
    }

    private static func hostWithPortURL(_ text: String) -> URL? {
        let pattern = #"^(?:(?:localhost|[a-z0-9-]+(?:\.[a-z0-9-]+)+):[0-9]{1,5}|\[[0-9a-f:.]+\](?::[0-9]{1,5})?)(?:[/?#]\S*)?$"#
        guard text.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        return URL(string: "https://\(text)")
    }

    private static func hostURL(_ text: String) -> URL? {
        // "@" is refused only before the path (user@host, mail addresses):
        // medium.com/@name is a page, and must not go to the search engine.
        let authority = text.prefix { $0 != "/" && $0 != "?" && $0 != "#" }
        guard !authority.contains("@"), !text.contains("\\"), !text.hasPrefix("//") else { return nil }
        guard text.range(of: #"^[^\s/]+\.[^\s]{2,}"#, options: .regularExpression) != nil else { return nil }
        guard !text.contains(" ") else { return nil }
        return URL(string: "https://\(text)")
    }
}

struct AddressSuggestion: Identifiable, Equatable {
    enum Kind: Equatable {
        case command(AppCommands.Command)
        case complete(String)
        case open(URL)
        case search(URL)
        case blocked(String)
    }

    var icon: String
    var title: String
    var hint: String
    var kind: Kind
    var isCommand: Bool

    var id: String { "\(icon)|\(title)|\(hint)" }
}

enum AddressSuggestions {
    static func rows(for raw: String, registry: AppRegistry, settings: VeilSettings) -> [AddressSuggestion] {
        let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return [] }
        var rows: [AddressSuggestion] = []
        if let suggestion = AppCommands.suggestion(for: text, registry: registry), let command = AppCommands.parse(text) {
            let icon = command.id == "cndctr" ? "C" : "S"
            rows.append(AddressSuggestion(icon: icon, title: suggestion.label, hint: "Opens in side panel", kind: .command(command), isCommand: true))
        } else if text.hasPrefix("@") {
            let typed = text.dropFirst().split(whereSeparator: \.isWhitespace).first.map { String($0).lowercased() } ?? ""
            for entry in AppCommands.ordered {
                guard registry.app(id: entry.id) != nil, let word = entry.words.first(where: { $0.hasPrefix(typed) }) else { continue }
                let name = registry.app(id: entry.id)?.name ?? entry.id
                let verb = AppCommands.verbs[entry.id] ?? "Open"
                rows.append(AddressSuggestion(
                    icon: entry.id == "cndctr" ? "C" : "S",
                    title: "@\(word)",
                    hint: "\(verb) \(name)",
                    kind: .complete("@\(word) "),
                    isCommand: true
                ))
            }
        }
        if rows.isEmpty || rows[0].isCommand == false {
            let outcome = AddressInterpreter.decide(text, registry: registry, settings: settings)
            switch outcome {
            case .navigate(let url):
                rows.append(AddressSuggestion(icon: "↗", title: url.absoluteString, hint: "Open", kind: .open(url), isCommand: false))
                rows.append(searchRow(text))
            case .search(let url):
                rows.append(AddressSuggestion(icon: "⌕", title: "Search for “\(text)”", hint: "DuckDuckGo", kind: .search(url), isCommand: false))
            case .blocked(let reason):
                rows.append(AddressSuggestion(icon: "·", title: reason, hint: "Blocked", kind: .blocked(reason), isCommand: false))
            case .empty, .command:
                break
            }
        }
        return rows
    }

    private static func searchRow(_ text: String) -> AddressSuggestion {
        AddressSuggestion(
            icon: "⌕",
            title: "Search for “\(text)”",
            hint: "DuckDuckGo",
            kind: .search(VeilSearch.query(text)),
            isCommand: false
        )
    }
}
