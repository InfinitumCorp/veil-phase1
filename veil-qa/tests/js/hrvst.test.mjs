// Tests for VEIL's HRVST usage module, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import { readFileSync } from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const { HRVSTUsage, readConfig, clean, MAX_QUEUE, BLOCKED_WORDS } =
  await import(pathToFileURL(path.join(here, "../../../veil-browser/src/VeilHRVST.sys.mjs")).href);

const REG = { hrvst: { endpoint: "https://hrvst.example/v1/usage/" } };

function harness({ token = "cid-access", statuses = [] } = {}) {
  const calls = [];
  const timers = [];
  const state = { token, fail: false };
  const usage = new HRVSTUsage({
    registry: REG,
    token: () => state.token,
    now: () => 1_796_000_000_000,
    setTimer: (fn, ms) => { timers.push({ fn, ms }); return timers.length; },
    clearTimer: () => {},
    fetch: async (url, init) => {
      calls.push({ url, init, body: JSON.parse(init.body) });
      if (state.fail) throw new Error("Tor not ready");
      const status = statuses.length ? statuses.shift() : 200;
      return { ok: status >= 200 && status < 300, status };
    },
  });
  return { usage, calls, timers, state };
}

test("config comes only from the registry, https only", () => {
  assert.equal(readConfig({}), null);
  assert.equal(readConfig({ hrvst: { endpoint: "http://h.example/v1/usage" } }), null);
  assert.equal(readConfig({ hrvst: { endpoint: "https://u:p@h.example/v1/usage" } }), null);
  assert.equal(readConfig({ hrvst: { endpoint: "https://h.example/v1/usage?x=1" } }), null);
  assert.equal(readConfig({ hrvst: { endpoint: "https://h.example/v1/usage", app: "VEIL" } }), null);
  assert.deepEqual(readConfig(REG), { endpoint: "https://hrvst.example/v1/usage", app: "veil-browser" });
});

test("clean drops identity and location keys and big values", () => {
  assert.deepEqual(clean({ email: "a@b", user_id: 1, ip: "x", tabs: 2, on: true, long: "x".repeat(81), nan: NaN }), { tabs: 2, on: true });
  assert.equal(clean({ geo: "x" }), undefined);
  // The collector also drops words of four letters or more inside a key.
  assert.equal(clean({ firstname: "x", homeaddress: "x", devicemodel: "x", username_len_bucket: 1, mac: "x" }), undefined);
  assert.deepEqual(clean({ idle: 1, ipsum: 2, count: 3, source: "bar", platform: "veil-panel" }),
    { idle: 1, ipsum: 2, count: 3, source: "bar", platform: "veil-panel" });
  const many = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]));
  assert.equal(Object.keys(clean(many)).length, 8);
});

test("no endpoint: nothing is recorded or sent", async () => {
  const calls = [];
  const usage = new HRVSTUsage({ registry: {}, token: () => "t", fetch: async () => calls.push(1) });
  usage.track("new_tab");
  await usage.flush();
  assert.equal(usage.queue.length, 0);
  assert.equal(calls.length, 0);
});

test("signed out: nothing is queued for a later account", () => {
  const { usage, calls } = harness({ token: null });
  usage.track("new_tab");
  assert.equal(usage.queue.length, 0);
  assert.equal(calls.length, 0);
});

test("sign-in creates the record, then events go with the token", async () => {
  const { usage, calls } = harness();
  assert.equal(await usage.beginSession(), true);
  assert.equal(calls[0].url, "https://hrvst.example/v1/usage/consents");
  assert.deepEqual(calls[0].body, { app: "veil-browser" });
  assert.equal(calls[0].init.headers.authorization, "Bearer cid-access");
  assert.equal(calls[0].init.credentials, "omit");
  usage.track("new_tab", { tabs: 3, email: "a@b.c" });
  await usage.flush();
  const sent = calls.find(c => c.url.endsWith("/events"));
  assert.equal(sent.body.app, "veil-browser");
  assert.equal(sent.body.events.length, 1);
  assert.equal(sent.body.events[0].name, "new_tab");
  assert.deepEqual(sent.body.events[0].props, { tabs: 3 });
  assert.match(sent.body.events[0].at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
  assert.equal(usage.queue.length, 0);
});

test("a failed send is kept and retried in 30 s; a malformed batch is dropped", async () => {
  const { usage, state, timers } = harness();
  await usage.beginSession();
  state.fail = true;
  usage.track("new_tab");
  await usage.flush();
  assert.equal(usage.queue.length, 1);
  assert.equal(timers.at(-1).ms, 30_000);
  state.fail = false;
  const h2 = harness({ statuses: [200, 400] });
  await h2.usage.beginSession();
  h2.usage.track("new_tab");
  await h2.usage.flush();
  assert.equal(h2.usage.queue.length, 0);
});

test("the queue holds at most 100, oldest dropped", () => {
  const { usage, state } = harness();
  state.fail = true;
  for (let i = 0; i < MAX_QUEUE + 5; i++) usage.track(`e${i}`);
  assert.ok(usage.queue.length <= MAX_QUEUE);
});

test("New Identity drops what is waiting and ignores answers on their way", async () => {
  const { usage } = harness();
  await usage.beginSession();
  usage.track("new_tab");
  const inFlight = usage.flush();
  usage.track("close_tab");
  usage.forget();
  await inFlight;
  assert.equal(usage.queue.length, 0);
  assert.equal(usage.recordCreated, false);
});

test("bad event names are ignored", () => {
  const { usage } = harness();
  usage.track("New Tab");
  usage.track("https://example.com/");
  assert.equal(usage.queue.length, 0);
});

test("blocked words are the official collector's, word for word", () => {
  const collector = readFileSync(new URL("../../../infinitum-common/static/hrvst-usage.js", import.meta.url), "utf8");
  const list = collector.match(/const BLOCKED_WORDS = \[([^\]]*)\]/);
  assert.ok(list, "collector lists its BLOCKED_WORDS");
  const words = [...list[1].matchAll(/"([a-z]+)"/g)].map(m => m[1]);
  assert.deepEqual([...BLOCKED_WORDS], words);
  assert.ok(/BLOCKED_WORDS\.filter\(\(w\) => w\.length >= 4\)/.test(collector), "collector still blocks 4+ letter words inside keys");
});
