// Tests for the start page script (veil-chrome/src/home/home.js), run with
// `node --test`. A tiny stand-in DOM is enough: the script only creates
// elements, sets text, attributes and links, and listens for clicks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.join(here, "../../../veil-chrome/src/home/home.js"), "utf8");

function element(tag = "div") {
  return {
    tagName: tag, hidden: true, href: "", rel: "", textContent: "", title: "", className: "",
    dataset: {}, children: [], attrs: {},
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener() {},
    querySelector() { return null; },
    contains() { return false; },
    focus() {},
  };
}

function load(registry = {}, { native = true } = {}) {
  const els = new Map();
  const handlers = new Map();
  const document = {
    getElementById: id => { if (!els.has(id)) els.set(id, element()); return els.get(id); },
    createElement: tag => element(tag),
    addEventListener() {},
  };
  const sent = [];
  const intervals = [];
  const VeilBridge = {
    native,
    on: (name, fn) => handlers.set(name, fn),
    send: name => sent.push(name),
  };
  vm.runInContext(SRC, vm.createContext({
    document, VeilBridge, VEIL_REGISTRY: registry, location: { protocol: "about:", hostname: "" },
    setInterval: (fn, ms) => intervals.push({ fn, ms }),
  }));
  return { els, sent, intervals, deliver: (name, data) => handlers.get(name)(data) };
}

test("bookmarks: only http(s) links are shown, whatever the browser side sends", () => {
  const { els, deliver } = load();
  deliver("VEIL:Bookmarks", { items: [
    { title: "Good", url: "https://example.org/" },
    { title: "Script", url: "javascript:alert(1)" },
    { title: "Data", url: "data:text/html,hi" },
    null,
    { title: "No address" },
    { title: "Plain", url: "http://example.com/" },
  ] });
  const shown = els.get("bookmarks").children;
  assert.deepEqual(shown.map(a => [a.textContent, a.href]),
                   [["Good", "https://example.org/"], ["Plain", "http://example.com/"]]);
  assert.ok(shown.every(a => a.rel === "noreferrer"));
});

test("bookmarks: a title that isn't text shows the address instead", () => {
  const { els, deliver } = load();
  deliver("VEIL:Bookmarks", { items: [{ title: { x: 1 }, url: "https://example.org/" }] });
  assert.equal(els.get("bookmarks").children[0].textContent, "https://example.org/");
});

test("Tor status: a state the page doesn't know reads as unknown, never as connected", () => {
  const { els, deliver } = load();
  deliver("VEIL:TorStatus", { state: "connected" });
  assert.equal(els.get("tor-status").dataset.state, "connected");
  for (const state of ["toString", "__proto__", "bogus", undefined]) {
    deliver("VEIL:TorStatus", { state });
    assert.equal(els.get("tor-status").dataset.state, "unknown");
    assert.equal(els.get("tor-status-text").textContent, "Tor status unknown");
  }
});

test("Tor status: the page keeps asking, so it can't stay on a state that has passed", () => {
  const { sent, intervals } = load();
  assert.equal(intervals.length, 1);
  assert.ok(intervals[0].ms >= 1000 && intervals[0].ms <= 10000);
  const before = sent.filter(n => n === "VEIL:GetTorStatus").length;
  intervals[0].fn();
  assert.equal(sent.filter(n => n === "VEIL:GetTorStatus").length, before + 1);
  assert.equal(load({}, { native: false }).intervals.length, 0);     // preview: nothing changes there
});

test("Tor status: the same answer again doesn't rewrite the announced text", () => {
  const { els, deliver } = load();
  deliver("VEIL:TorStatus", { state: "connected" });
  const text = els.get("tor-status-text");
  let writes = 0, value = text.textContent;
  Object.defineProperty(text, "textContent", { get: () => value, set: v => { writes++; value = v; } });
  deliver("VEIL:TorStatus", { state: "connected" });
  assert.equal(writes, 0);
  deliver("VEIL:TorStatus", { state: "blocked" });
  assert.equal(writes, 1);
});

test("Tor status: a translated page doesn't re-announce the same state at every poll", () => {
  const { els, deliver } = load();
  deliver("VEIL:TorStatus", { state: "connected" });
  const text = els.get("tor-status-text");
  let writes = 0, value = "\u041f\u043e\u0434\u043a\u043b\u044e\u0447\u0435\u043d\u043e \u043a Tor";   // what the interface language shows
  Object.defineProperty(text, "textContent", { get: () => value, set: v => { writes++; value = v; } });
  deliver("VEIL:TorStatus", { state: "connected" });
  assert.equal(writes, 0);
});

test("bookmarks: titles are the user's own words and are never translated", () => {
  const { els, deliver } = load();
  deliver("VEIL:Bookmarks", { items: [{ title: "Mail", url: "https://example.org/" }] });
  assert.equal(els.get("bookmarks").children[0].attrs.translate, "no");
});

test("apps: only https apps from the registry, sorted by letters and digits", () => {
  const { els } = load({ apps: [
    { id: "z", name: "Zeta", url: "https://z.example/", summary: "z", panel: true },
    { id: "h", name: "Plain", url: "http://p.example/", summary: "p", panel: true },
    { id: "j", name: "Script", url: "javascript:alert(1)", summary: "j" },
    { id: "a", name: "/Alpha/", url: "https://a.example/", summary: "a", panel: true },
  ] });
  assert.deepEqual(els.get("launcher").children.map(a => a.textContent), ["/Alpha/", "Zeta"]);
  assert.equal(els.get("apps-panel").children.length, 2);
  assert.equal(els.get("apps-button").hidden, false);
});

test("sign-in: the link comes only from an https registry address and tracks the account", () => {
  const { els, deliver } = load({ signin: { url: "https://id.example/", label: "Sign In" } });
  const signin = els.get("signin");
  assert.equal(signin.hidden, false);
  assert.equal(signin.href, "https://id.example/");
  deliver("VEIL:Account", { signedIn: true, name: "Ada" });
  assert.equal(signin.textContent, "Signed in");
  assert.equal(els.get("workspace").textContent, "Signed in · IP hidden by Tor");
  deliver("VEIL:Account", { signedIn: false });
  assert.equal(signin.textContent, "Sign In");
  assert.equal(els.get("workspace").textContent, "Anonymous");

  const insecure = load({ signin: { url: "http://id.example/" } });
  assert.equal(insecure.els.get("signin").hidden, true);
});
