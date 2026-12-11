// The Apple app's tracker rules (apps/apple/Veil/ContentRules.swift), checked
// with `node --test`: the url-filter patterns are read from the Swift source
// and run as regular expressions, so CI covers them without a Mac.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const swift = fs.readFileSync(path.join(here, "../../../apps/apple/Veil/ContentRules.swift"), "utf8");

// Swift string literal body -> its value (only \\ and \" occur here).
const unescape = s => s.replace(/\\(["\\])/g, "$1");

const hostsBlock = /static let trackerHosts = \[([\s\S]*?)\]/.exec(swift);
assert.ok(hostsBlock, "trackerHosts list not found in ContentRules.swift");
const hosts = [...hostsBlock[1].matchAll(/"([^"]+)"/g)].map(m => m[1]);

const filtersBody = /static func filters\(for host: String\) -> \[String\] \{([\s\S]*?)\n    \}/.exec(swift);
assert.ok(filtersBody, "filters(for:) not found in ContentRules.swift");
const stemMatch = /let stem = "((?:[^"\\]|\\.)*)"/.exec(filtersBody[1]);
assert.ok(stemMatch, "stem not found in filters(for:)");
const suffixes = [...filtersBody[1].matchAll(/stem \+ "((?:[^"\\]|\\.)*)"/g)].map(m => unescape(m[1]));
assert.ok(suffixes.length > 0, "no filters returned by filters(for:)");

function filters(host) {
  const escaped = host.replaceAll(".", "\\.");
  const stem = unescape(stemMatch[1]).replace("\\(escaped)", escaped);
  return suffixes.map(s => new RegExp(stem + s, "i"));
}
const all = hosts.flatMap(filters);
const blocks = url => all.some(re => re.test(url));

test("the rules use only the regex subset WebKit content blockers accept", () => {
  for (const re of all) {
    // No alternation, counted repetition, backreferences or lookaround.
    assert.doesNotMatch(re.source, /\||\{\d|\\\d|\(\?/, re.source);
    // ^ (outside a negated class) only as the first character.
    const carets = re.source.replace(/\[\^/g, "[").split("^").length - 1;
    assert.ok(carets === 0 || (carets === 1 && re.source.startsWith("^")), re.source);
  }
});

test("known trackers are blocked, including port, user-info and trailing-dot forms", () => {
  for (const url of [
    "https://ad.doubleclick.net/page",
    "https://www.google-analytics.com/g/collect",
    "https://connect.facebook.net/en_US/fbevents.js",
    "https://doubleclick.net:443/x",
    "https://doubleclick.net./x",
    "https://DoubleClick.NET/x",
    "http://x.y.doubleclick.net?a",
    "https://u@doubleclick.net/",
  ]) assert.ok(blocks(url), url);
});

test("ordinary pages are not blocked, even with a tracker address in path, query or fragment", () => {
  for (const url of [
    "https://notdoubleclick.net/",
    "https://doubleclick.net.evil.com/",
    "https://example.com/?q=doubleclick.net",
    "https://example.com/redirect?url=https://segment.com/docs",
    "https://example.com/a/https://doubleclick.net/",
    "https://example.com/#https://doubleclick.net/",
    "https://evil.com?x=.doubleclick.net/",
    "https://infinitum-corporation.vercel.app/products/veil",
  ]) assert.ok(!blocks(url), url);
});
