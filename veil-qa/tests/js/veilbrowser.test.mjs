// VeilBrowser.init() with stubbed Firefox globals, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import url from "node:url";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const MODULE = url.pathToFileURL(path.join(root, "veil-browser/src/glue/VeilBrowser.sys.mjs")).href;

/** Fresh module instance with a registry XHR that answers `body` (or throws). */
async function load(body) {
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
    VeilBrowser.init();
    return { VeilBrowser, started, errors, finished, observers };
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
