// VeilBrowser.init() with stubbed Firefox globals, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import url from "node:url";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const MODULE = url.pathToFileURL(path.join(root, "veil-browser/src/glue/VeilBrowser.sys.mjs")).href;

/** Fresh module instance with a registry XHR that answers `body` (or throws). */
async function load(body, overrides = {}, { initMayThrow = false } = {}) {
  const started = [];
  const finished = [];
  const observers = {};
  const lazyModules = {
    VeilAnonymityGuard: { init: () => started.push("guard") },
    VeilVpn: { init: () => started.push("vpn"), onNewIdentity() {} },
    CumulusID: class {
      constructor(o) { this.registry = o.registry; this.enabled = true; }
      isRedirect(u) { return u.startsWith("https://id.example/cb"); }
    },
    VeilSignIn: { onNewIdentity() {}, finish: async args => { finished.push(args.address); } },
    AppPanel: class {},
    createSidePanel: () => ({}),
    ...overrides,
  };
  globalThis.ChromeUtils = {
    defineESModuleGetters(obj, map) {
      for (const name of Object.keys(map)) Object.defineProperty(obj, name, { get: () => lazyModules[name] });
    },
  };
  globalThis.XMLHttpRequest = class {
    open() {}
    overrideMimeType() {}
    send() {
      if (body instanceof Error) throw body;
      this.responseText = body;
    }
  };
  globalThis.Services = { obs: { addObserver(o, topic) { observers[topic] = o; } }, wm: { getEnumerator: () => [] } };
  globalThis.Ci = { nsIHttpChannel: "nsIHttpChannel", nsIContentPolicy: { TYPE_DOCUMENT: 6, TYPE_IMAGE: 3 } };
  globalThis.Cr = { NS_BINDING_ABORTED: 0x804b0002 };
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a);
  try {
    const { VeilBrowser } = await import(`${MODULE}?t=${Math.random()}`);
    let initError = null;
    try {
      VeilBrowser.init();
    } catch (err) {
      if (!initMayThrow) throw err;
      initError = err;
    }
    return { VeilBrowser, started, errors, finished, observers, initError };
  } finally {
    console.error = realError;
  }
}

test("a good registry is loaded", async () => {
  const { VeilBrowser, started, errors } = await load(JSON.stringify({ schema: 1, apps: [{ id: "scalvs" }] }));
  assert.deepEqual(VeilBrowser.registry.apps.map(a => a.id), ["scalvs"]);
  assert.deepEqual(started, ["guard", "vpn"]);
  assert.equal(errors.length, 0);
});

for (const [what, body] of [
  ["missing", new Error("NS_ERROR_FILE_NOT_FOUND")],
  ["damaged", "{not json"],
  ["without an apps list", JSON.stringify({ schema: 1 })],
]) {
  test(`a ${what} registry still starts the anonymity guard and the VPN controller`, async () => {
    const { VeilBrowser, started, errors } = await load(body);
    assert.deepEqual(started, ["guard", "vpn"]);
    assert.deepEqual(VeilBrowser.registry, { apps: [] });
    assert.equal(VeilBrowser.cumulusId().registry, VeilBrowser.registry);
    assert.equal(errors.length, 1);
  });
}

/** A stub http channel for the given address and load type, inside a tab. */
function channel(spec, type) {
  const removed = [];
  const browser = {};
  const win = { gBrowser: { getTabForBrowser: b => (b === browser ? "tab" : null), removeTab: t => removed.push(t) } };
  browser.ownerGlobal = win;
  const ch = {
    URI: { spec },
    cancelled: false,
    cancel() { this.cancelled = true; },
    loadInfo: { externalContentPolicyType: type, browsingContext: { top: { embedderElement: browser } } },
    QueryInterface() { return this; },
  };
  return { ch, removed };
}

test("only a tab's own navigation to the redirect address finishes sign-in", async () => {
  const { observers, finished } = await load(JSON.stringify({ apps: [] }));
  const observer = observers["http-on-modify-request"];
  const img = channel("https://id.example/cb?code=x&state=forged", 3);
  observer.observe(img.ch);
  assert.ok(img.ch.cancelled, "a subresource load of the redirect address is still cancelled");
  assert.deepEqual(img.removed, []);
  assert.deepEqual(finished, []);

  const nav = channel("https://id.example/cb?code=c&state=s", 6);
  observer.observe(nav.ch);
  assert.ok(nav.ch.cancelled);
  assert.deepEqual(nav.removed, ["tab"]);
  assert.deepEqual(finished, ["https://id.example/cb?code=c&state=s"]);

  const other = channel("https://example.com/", 6);
  observer.observe(other.ch);
  assert.ok(!other.ch.cancelled);
});

/** A browser window stub with the address bar's chip and a tab strip. */
function fakeWindow() {
  const attrs = new Set();
  const chip = { textContent: "Anonymous", toggleAttribute(n, on) { if (on) attrs.add(n); else attrs.delete(n); } };
  const opened = [];
  const win = {
    document: { getElementById: id => (id === "veil-anonymous-chip" ? chip : null) },
    gBrowser: { addTrustedTab: u => { opened.push(u); return "tab"; } },
    addEventListener() {},
  };
  return { win, chip, attrs, opened };
}

test("the Anonymous chip follows the real sign-in state, also after New Identity", async () => {
  const subscribers = [];
  const { VeilBrowser } = await load(JSON.stringify({ apps: [] }), {
    VeilSignIn: { onNewIdentity() {}, finish: async () => {}, subscribe: fn => { subscribers.push(fn); return () => {}; } },
  });
  const { win, chip, attrs } = fakeWindow();
  VeilBrowser.onWindowLoaded(win);
  assert.equal(subscribers.length, 1);
  subscribers[0]({ signedIn: true, name: "Ada" });
  assert.equal(chip.textContent, "Signed in");
  assert.ok(attrs.has("signed-in"));
  subscribers[0]({ signedIn: false, name: "" });      // what VeilSignIn sends on sign-out / New Identity
  assert.equal(chip.textContent, "Anonymous");
  assert.ok(!attrs.has("signed-in"));
});

test("Open in tab uses the checked registry address, never an unsafe one", async () => {
  const { AppPanel, appEntry } = await import(url.pathToFileURL(path.join(root, "veil-browser/src/VeilAppPanel.sys.mjs")).href);
  let handlers;
  const registry = { apps: [null,
    { id: "scalvs", name: "SCALVS.ai", url: "https://scalvs.example/app", panel: true },
    { id: "evil", name: "Evil", url: "http://evil.example/", panel: true }] };
  const { VeilBrowser } = await load(JSON.stringify(registry), {
    AppPanel, appEntry,
    VeilSignIn: { onNewIdentity() {}, finish: async () => {}, subscribe: () => () => {} },
    createSidePanel: (w, h) => { handlers = h; return { show() {}, hide() {}, setWidth() {} }; },
  });
  const { win, opened } = fakeWindow();
  VeilBrowser.onWindowLoaded(win);
  const panel = VeilBrowser.appPanelFor(win);
  panel.toggle("scalvs");
  handlers.onOpenInTab();
  assert.deepEqual(opened, ["https://scalvs.example/app"]);
  assert.equal(panel.openId, null);
  // A plain-http entry can never be shown in the panel, and never opened as a trusted tab.
  panel.openId = "evil";
  assert.doesNotThrow(() => handlers.onOpenInTab());
  assert.deepEqual(opened, ["https://scalvs.example/app"]);
});

test("a sign-in setup that can't be used leaves sign-in off and the rest of VEIL running", async () => {
  const signedOut = [];
  const { VeilBrowser, started, errors, observers } = await load(JSON.stringify({ apps: [] }), {
    CumulusID: class { constructor() { throw new Error("cid.token_url must be a plain https:// address"); } },
    VeilSignIn: { onNewIdentity: cid => signedOut.push(cid), finish: async () => {} },
  });
  assert.deepEqual(started, ["guard", "vpn"]);
  assert.equal(VeilBrowser.cumulusId(), null);
  assert.equal(errors.length, 1);
  assert.ok(observers["http-on-modify-request"]);
  observers["new-identity-requested"]();
  assert.deepEqual(signedOut, [null]);
});

test("New Identity reaches VEIL even when a later startup step failed", async () => {
  const signedOut = [];
  const { initError, observers } = await load(JSON.stringify({ apps: [] }), {
    VeilVpn: { init: () => { throw new Error("vpn failed"); }, onNewIdentity() {} },
    VeilSignIn: { onNewIdentity: () => signedOut.push(true), finish: async () => {} },
  }, { initMayThrow: true });
  assert.match(String(initError), /vpn failed/);
  assert.equal(typeof observers["new-identity-requested"], "function");
  observers["new-identity-requested"]();
  assert.deepEqual(signedOut, [true]);
});

test("New Identity signs out and resets the VPN even if a window's panel throws", async () => {
  const done = [];
  const { VeilBrowser } = await load(JSON.stringify({ apps: [] }), {
    AppPanel: class { onNewIdentity() { throw new Error("panel gone"); } },
    VeilSignIn: { onNewIdentity: () => done.push("signed out"), finish: async () => {}, subscribe: () => () => {} },
    VeilVpn: { init() {}, onNewIdentity: () => done.push("vpn reset") },
  });
  const { win } = fakeWindow();
  VeilBrowser.onWindowLoaded(win);
  globalThis.Services.wm.getEnumerator = () => [win];
  const realError = console.error;
  const errors = [];
  console.error = (...a) => errors.push(a);
  try {
    assert.doesNotThrow(() => VeilBrowser.onNewIdentity());
  } finally {
    console.error = realError;
  }
  assert.deepEqual(done, ["signed out", "vpn reset"]);
  assert.equal(errors.length, 1);
});

test("a window opened after signing in says so at once", async () => {
  const { VeilBrowser } = await load(JSON.stringify({ apps: [] }), {
    VeilSignIn: { onNewIdentity() {}, finish: async () => {}, subscribe: () => () => {}, account: () => ({ signedIn: true, name: "Ada" }) },
  });
  const { win, chip } = fakeWindow();
  VeilBrowser.onWindowLoaded(win);
  assert.equal(chip.textContent, "Signed in");
});
