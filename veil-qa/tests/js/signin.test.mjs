// Tests for VEIL Sign In (browser side), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const { VeilSignIn, signInUrl, SignInError } =
  await import(pathToFileURL(path.join(here, "../../../veil-browser/src/VeilSignIn.sys.mjs")).href);

const REG = { signin: { label: "Sign In", url: "https://id.example/sign-in" } };

test("without Cumulus://ID settings, Sign In opens the Cumulus://ID page in a new tab", async () => {
  const opened = [];
  const href = await VeilSignIn.open({ registry: REG, openTab: (u, o) => opened.push([u, o]) });
  assert.equal(href, "https://id.example/sign-in");
  assert.deepEqual(opened, [["https://id.example/sign-in", { inBackground: false, relatedToCurrent: true }]]);
});

for (const [label, url] of [
  ["http", "http://id.example/sign-in"],
  ["javascript", "javascript:alert(1)"],
  ["data", "data:text/html,<form>"],
  ["file", "file:///etc/passwd"],
  ["embedded credentials", "https://user:pass@id.example/"],
  ["not a URL", "sign in please"],
]) {
  test(`refuses a ${label} sign-in address`, () => {
    assert.throws(() => signInUrl({ signin: { url } }), SignInError);
  });
}

test("refuses when the build has no sign-in address", () => {
  assert.throws(() => signInUrl({}), SignInError);
  assert.throws(() => signInUrl(null), SignInError);
});

test("account starts signed out", () => {
  assert.deepEqual(VeilSignIn.account(), { signedIn: false, name: "" });
});

test("sign-in and New Identity update subscribers", () => {
  const seen = [];
  const stop = VeilSignIn.subscribe(a => seen.push(a));
  VeilSignIn.setAccount({ signedIn: true, name: "Ada" });
  VeilSignIn.onNewIdentity();
  stop();
  VeilSignIn.setAccount({ signedIn: true, name: "ignored" });
  VeilSignIn.onNewIdentity();
  assert.deepEqual(seen, [{ signedIn: true, name: "Ada" }, { signedIn: false, name: "" }]);
});

test("only a strict true counts as signed in, and long names are cut", () => {
  VeilSignIn.setAccount({ signedIn: "yes", name: "x" });
  assert.equal(VeilSignIn.account().signedIn, false);
  VeilSignIn.setAccount({ signedIn: true, name: "n".repeat(200) });
  assert.equal(VeilSignIn.account().name.length, 64);
  VeilSignIn.onNewIdentity();
});

// A stand-in for VeilCumulusID with a clock the test controls.
function fakeCid(clock, expiresAt) {
  return {
    enabled: true,
    now: () => clock.t,
    session: null,
    async handleRedirect() {
      this.session = { expiresAt };
      return { signedIn: true, name: "Ada" };
    },
    signedIn() { return this.session !== null && this.session.expiresAt > clock.t; },
    forget() { this.session = null; },
  };
}

test("the start page stops saying Signed in when the ID token expires", async () => {
  const clock = { t: 1000 };
  const cid = fakeCid(clock, 61_000);
  const timers = [];
  const seen = [];
  const off = VeilSignIn.subscribe(a => seen.push(a.signedIn));
  await VeilSignIn.finish({ cumulusId: cid, address: "x", setTimer: (fn, ms) => timers.push([fn, ms]) });
  assert.deepEqual(VeilSignIn.account(), { signedIn: true, name: "Ada" });
  assert.equal(timers.length, 1);
  assert.equal(timers[0][1], 61_000);          // 60 s left, plus a second of slack
  clock.t = 62_000;
  timers[0][0]();
  assert.deepEqual(VeilSignIn.account(), { signedIn: false, name: "" });
  assert.deepEqual(seen, [true, false]);
  off();
});

test("an expired session reads as signed out even without the timer", async () => {
  const clock = { t: 0 };
  const cid = fakeCid(clock, 10_000);
  await VeilSignIn.finish({ cumulusId: cid, address: "x", setTimer: null });
  assert.equal(VeilSignIn.account().signedIn, true);
  clock.t = 10_001;
  assert.equal(VeilSignIn.account().signedIn, false);
});

test("New Identity cancels the expiry timer's effect", async () => {
  const clock = { t: 0 };
  const cid = fakeCid(clock, 10_000);
  const timers = [];
  await VeilSignIn.finish({ cumulusId: cid, address: "x", setTimer: (fn, ms) => timers.push(fn) });
  VeilSignIn.onNewIdentity(cid);
  assert.equal(cid.session, null);
  assert.equal(VeilSignIn.account().signedIn, false);
});

test("a timer from an earlier sign-in does not sign out a newer one", async () => {
  const clock = { t: 0 };
  const timers = [];
  const setTimer = fn => timers.push(fn);
  await VeilSignIn.finish({ cumulusId: fakeCid(clock, 10_000), address: "x", setTimer });
  await VeilSignIn.finish({ cumulusId: fakeCid(clock, 99_000), address: "x", setTimer });
  clock.t = 20_000;
  timers[0]();
  assert.equal(VeilSignIn.account().signedIn, true);
  VeilSignIn.onNewIdentity();
});
