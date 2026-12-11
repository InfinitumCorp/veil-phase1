// Tests for VEIL Sign In (browser side), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import url from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const { VeilSignIn, signInUrl, SignInError } =
  await import(url.pathToFileURL(path.join(here, "../../../veil-browser/src/VeilSignIn.sys.mjs")).href);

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

test("New Identity signs out even if forgetting the session throws or a listener throws", () => {
  const seen = [];
  const stopBad = VeilSignIn.subscribe(() => { throw new Error("listener broke"); });
  const stopGood = VeilSignIn.subscribe(a => seen.push(a));
  const errors = console.error;
  console.error = () => {};
  try {
    VeilSignIn.setAccount({ signedIn: true, name: "Ada" });
    assert.deepEqual(seen.at(-1), { signedIn: true, name: "Ada" }, "a throwing listener must not hide the change from others");
    assert.throws(() => VeilSignIn.onNewIdentity({ forget() { throw new Error("forget failed"); } }), /forget failed/);
    assert.equal(VeilSignIn.account().signedIn, false);
    assert.deepEqual(seen.at(-1), { signedIn: false, name: "" });
  } finally {
    console.error = errors;
    stopBad();
    stopGood();
    VeilSignIn.onNewIdentity();
  }
});

test("open start pages hear when the session expires, without a reload", t => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  const seen = [];
  const stop = VeilSignIn.subscribe(a => seen.push(a));
  try {
    VeilSignIn.setAccount({ signedIn: true, name: "Ada", expiresAt: 1_000_000 + 60_000 });
    assert.deepEqual(seen, [{ signedIn: true, name: "Ada" }]);
    t.mock.timers.tick(59_999);
    assert.equal(seen.length, 1, "nothing before the session ends");
    t.mock.timers.tick(1);
    assert.deepEqual(seen.at(-1), { signedIn: false, name: "" });
    assert.equal(seen.length, 2);

    // A new sign-in replaces the old timer: the earlier expiry must not fire.
    VeilSignIn.setAccount({ signedIn: true, name: "Ada", expiresAt: Date.now() + 10_000 });
    VeilSignIn.setAccount({ signedIn: true, name: "Ada", expiresAt: Date.now() + 30_000 });
    seen.length = 0;
    t.mock.timers.tick(10_000);
    assert.deepEqual(seen, [], "the replaced session's expiry is not announced");
    t.mock.timers.tick(20_000);
    assert.deepEqual(seen, [{ signedIn: false, name: "" }]);

    // Signing out cancels the expiry; no second "signed out" later.
    VeilSignIn.setAccount({ signedIn: true, name: "Ada", expiresAt: Date.now() + 5_000 });
    VeilSignIn.onNewIdentity();
    seen.length = 0;
    t.mock.timers.tick(5_000);
    assert.deepEqual(seen, []);

    // Beyond setTimeout's longest delay (~24.8 days) the wait is taken in steps.
    const far = 40 * 24 * 3600 * 1000;
    VeilSignIn.setAccount({ signedIn: true, name: "Ada", expiresAt: Date.now() + far });
    seen.length = 0;
    t.mock.timers.tick(2 ** 31 - 1);
    assert.deepEqual(seen, [], "not signed out early when the first step ends");
    t.mock.timers.tick(far - (2 ** 31 - 1));
    assert.deepEqual(seen, [{ signedIn: false, name: "" }]);
  } finally {
    stop();
    VeilSignIn.onNewIdentity();
  }
});
