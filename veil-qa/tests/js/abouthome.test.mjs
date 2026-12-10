// about:veil-home's parent actor with stubbed Firefox globals, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import url from "node:url";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const MODULE = url.pathToFileURL(path.join(root, "veil-browser/src/glue/AboutVeilHomeParent.sys.mjs")).href;

async function load({ stage, guard }) {
  const modules = {
    TorConnect: { stageName: stage },
    VeilAnonymityGuard: guard,
    VeilSignIn: { subscribe: () => () => {} },
  };
  globalThis.ChromeUtils = {
    defineESModuleGetters(obj, map) {
      for (const name of Object.keys(map)) Object.defineProperty(obj, name, { get: () => modules[name] });
    },
  };
  const sent = [];
  globalThis.JSWindowActorParent = class {
    sendAsyncMessage(name, data) { sent.push([name, data]); }
  };
  const { AboutVeilHomeParent } = await import(`${MODULE}?t=${Math.random()}`);
  const actor = new AboutVeilHomeParent();
  await actor.receiveMessage({ name: "VEIL:GetTorStatus" });
  return sent;
}

for (const [stage, state] of [["Bootstrapped", "connected"], ["Bootstrapping", "connecting"], ["Offline", "error"]]) {
  test(`Tor stage ${stage} reads as ${state}`, async () => {
    const sent = await load({ stage, guard: { isBlocked: () => false } });
    assert.deepEqual(sent, [["VEIL:TorStatus", { state }]]);
  });
}

test("while the guard holds VEIL offline the page says blocked, even with Tor connected", async () => {
  const sent = await load({ stage: "Bootstrapped", guard: { isBlocked: () => true } });
  assert.deepEqual(sent, [["VEIL:TorStatus", { state: "blocked" }]]);
});

test("a guard that can't be read doesn't leave the page without an answer", async () => {
  const realError = console.error;
  console.error = () => {};
  try {
    const sent = await load({ stage: "Bootstrapped", guard: undefined });
    assert.deepEqual(sent, [["VEIL:TorStatus", { state: "connected" }]]);
  } finally {
    console.error = realError;
  }
});

test("the real guard reports blocked only while its settings are unsafe", async () => {
  const { VeilAnonymityGuard, Guard } = await import(
    url.pathToFileURL(path.join(root, "veil-browser/src/VeilAnonymityGuard.sys.mjs")).href);
  assert.equal(VeilAnonymityGuard.isBlocked(), false);        // not started
  const prefs = { read: () => undefined, watch() {} };        // no proxy at all: unsafe
  const io = { offline: false, manageOfflineStatus: true, onOfflineChange() {} };
  const guard = new Guard({ prefs, io });
  guard.start();
  VeilAnonymityGuard._guard = guard;
  try {
    assert.equal(VeilAnonymityGuard.isBlocked(), true);
  } finally {
    VeilAnonymityGuard._guard = null;
  }
});
