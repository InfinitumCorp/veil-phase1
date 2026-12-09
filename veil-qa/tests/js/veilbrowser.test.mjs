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
  const lazyModules = {
    VeilAnonymityGuard: { init: () => started.push("guard") },
    VeilVpn: { init: () => started.push("vpn"), onNewIdentity() {} },
    CumulusID: class { constructor(o) { this.registry = o.registry; } },
    VeilSignIn: { onNewIdentity() {} },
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
  globalThis.Services = { obs: { addObserver() {} }, wm: { getEnumerator: () => [] } };
  const errors = [];
  const realError = console.error;
  console.error = (...a) => errors.push(a);
  try {
    const { VeilBrowser } = await import(`${MODULE}?t=${Math.random()}`);
    VeilBrowser.init();
    return { VeilBrowser, started, errors };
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
