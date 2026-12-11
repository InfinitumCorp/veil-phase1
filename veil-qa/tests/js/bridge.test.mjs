// Tests for the start page's bridge (veil-chrome/src/shared/bridge.js), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.join(here, "../../../veil-chrome/src/shared/bridge.js"), "utf8");

// Loads the bridge as the browser would, with fake RemotePageManager functions.
function load() {
  const rpm = { sent: [], handlers: new Map() };
  const errors = [];
  const ctx = vm.createContext({
    queueMicrotask,
    console: { error: (...a) => errors.push(a) },
    RPMSendAsyncMessage: (name, data) => rpm.sent.push([name, data]),
    RPMAddMessageListener: (name, fn) => rpm.handlers.set(name, fn),
  });
  const bridge = vm.runInContext(`${SRC}\nVeilBridge`, ctx);
  const deliver = (name, data) => rpm.handlers.get(name)({ name, data });
  return { bridge, rpm, errors, deliver };
}

test("in the browser, allowed messages go to the parent and unknown ones are refused", () => {
  const { bridge, rpm } = load();
  assert.equal(bridge.native, true);
  bridge.send("VEIL:GetTorStatus");
  assert.deepEqual(rpm.sent.map(([n]) => n), ["VEIL:GetTorStatus"]);
  assert.throws(() => bridge.send("VEIL:Shutdown"), /not allowed/);
  assert.throws(() => bridge.on("VEIL:Anything", () => {}), /not allowed/);
});

test("a listener that throws does not keep the other listeners from running", () => {
  const { bridge, errors, deliver } = load();
  const seen = [];
  bridge.on("VEIL:TorStatus", () => { throw new Error("boom"); });
  bridge.on("VEIL:TorStatus", ({ state }) => seen.push(state));
  deliver("VEIL:TorStatus", { state: "connected" });
  assert.deepEqual(seen, ["connected"]);
  assert.equal(errors.length, 1);
  assert.match(String(errors[0][0]), /VEIL:TorStatus/);
});

test("a message with no payload reaches listeners as an empty object", () => {
  const { bridge, errors, deliver } = load();
  const seen = [];
  bridge.on("VEIL:Account", ({ signedIn }) => seen.push(signedIn));
  deliver("VEIL:Account", undefined);
  deliver("VEIL:Account", null);
  deliver("VEIL:Account", "signed in");
  assert.deepEqual(seen, [undefined, undefined, undefined]);
  assert.deepEqual(errors, []);
});
