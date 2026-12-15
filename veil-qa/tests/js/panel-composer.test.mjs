// Tests for the side-panel apps' shared composer (infinitum-common/static/panel.js),
// run in node against a stand-in DOM.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import vm from "node:vm";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const source = fs.readFileSync(path.join(root, "infinitum-common/static/panel.js"), "utf8");

class Target {
  constructor() { this.handlers = {}; }
  addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); }
  fire(type, event = {}) {
    for (const fn of this.handlers[type] || []) fn({ preventDefault() {}, ...event });
  }
}

function load(page = {}) {
  const window = page.window || new Target();
  const location = page.location || { hash: "", pathname: "/", search: "", origin: "http://app.test" };
  const context = vm.createContext({
    window, location, performance: page.performance,
    history: { replaceState() { location.hash = ""; } }, BroadcastChannel: class { set onmessage(_) {} },
  });
  vm.runInContext(`${source}\nthis.Infinitum = Infinitum;`, context);
  return context.Infinitum;
}

function composerParts() {
  const button = { disabled: true };
  const textarea = Object.assign(new Target(), { value: "", style: {}, scrollHeight: 20 });
  const form = Object.assign(new Target(), {
    querySelector: sel => (sel === ".send" ? button : null),
    requestSubmit() { form.fire("submit"); },
  });
  return { form, textarea, button };
}

test("sending clears the box and hands over the trimmed text", () => {
  const { form, textarea, button } = composerParts();
  const sent = [];
  load().composer(form, textarea, text => { sent.push(text); });
  textarea.value = "  what is Tor?  ";
  textarea.fire("input");
  assert.equal(button.disabled, false);
  textarea.fire("keydown", { key: "Enter", shiftKey: false });
  assert.deepEqual(sent, ["what is Tor?"]);
  assert.equal(textarea.value, "");
  assert.equal(button.disabled, true);
});

test("text the app declines (an answer is still coming) stays in the box", () => {
  const { form, textarea, button } = composerParts();
  let busy = true;
  const sent = [];
  load().composer(form, textarea, text => {
    if (busy) return false;
    sent.push(text);
    return true;
  });
  textarea.value = "second question";
  form.fire("submit");
  assert.deepEqual(sent, []);
  assert.equal(textarea.value, "second question");
  assert.equal(button.disabled, false);
  busy = false;
  form.fire("submit");
  assert.deepEqual(sent, ["second question"]);
  assert.equal(textarea.value, "");
});

test("an async onSend (a promise) never counts as declined", () => {
  const { form, textarea } = composerParts();
  load().composer(form, textarea, async () => false);
  textarea.value = "hello";
  form.fire("submit");
  assert.equal(textarea.value, "");
});

test("Shift+Enter and empty text send nothing", () => {
  const { form, textarea } = composerParts();
  const sent = [];
  load().composer(form, textarea, text => { sent.push(text); });
  textarea.value = "line one";
  textarea.fire("keydown", { key: "Enter", shiftKey: true });
  textarea.value = "   ";
  form.fire("submit");
  assert.deepEqual(sent, []);
});

test("Enter that confirms an input-method candidate does not send", () => {
  const { form, textarea } = composerParts();
  const sent = [];
  load().composer(form, textarea, text => { sent.push(text); });
  textarea.value = "東京";
  textarea.fire("keydown", { key: "Enter", shiftKey: false, isComposing: true });
  textarea.fire("keydown", { key: "Process", shiftKey: false, keyCode: 229 });
  assert.deepEqual(sent, []);
  assert.equal(textarea.value, "東京");
  textarea.fire("keydown", { key: "Enter", shiftKey: false, isComposing: false });
  assert.deepEqual(sent, ["東京"]);
});

test("a prompt sent while the app is already open reaches it (only the #fragment changes, so no reload)", () => {
  const window = new Target();
  const location = { hash: "#prompt=first", pathname: "/", search: "", origin: "http://app.test" };
  const Infinitum = load({ window, location });
  assert.equal(Infinitum.takePrompt(), "first");
  assert.equal(location.hash, "");
  const later = [];
  Infinitum.onNewPrompt(text => later.push(text));
  location.hash = "#prompt=" + encodeURIComponent("what is Tor?");
  window.fire("hashchange");
  location.hash = "#somewhere-else";                       // not a prompt: ignored
  window.fire("hashchange");
  location.hash = "#prompt=" + encodeURIComponent("what is Tor?");   // the same question again still counts
  window.fire("hashchange");
  assert.deepEqual(later, ["what is Tor?", "what is Tor?"]);
});

test("a prompt in a link from another site is dropped; one VEIL adds later still runs", () => {
  const window = new Target();
  const location = { hash: "#prompt=cancel%201", pathname: "/", search: "", origin: "http://app.test" };
  const performance = { getEntriesByType: () => [{ serverTiming: [{ name: "cross-site" }] }] };
  const app = load({ window, location, performance });
  assert.equal(app.takePrompt(), "");
  assert.equal(location.hash, "", "and removed from the address");
  const seen = [];
  app.onNewPrompt(p => seen.push(p));
  location.hash = "#prompt=list";
  window.fire("hashchange");
  assert.deepEqual(seen, ["list"]);
});

test("a prompt on a page VEIL opened runs", () => {
  const location = { hash: "#prompt=list", pathname: "/", search: "", origin: "http://app.test" };
  const performance = { getEntriesByType: () => [{ serverTiming: [] }] };
  assert.equal(load({ location, performance }).takePrompt(), "list");
});

test("a refused request's error carries the server's reason and status", async () => {
  const context = vm.createContext({
    window: new Target(), location: { origin: "http://app.test" }, BroadcastChannel: class { set onmessage(_) {} },
    fetch: async () => ({ ok: false, status: 401, json: async () => ({ error: "Sign in first." }) }),
  });
  vm.runInContext(`${source}\nthis.Infinitum = Infinitum;`, context);
  await assert.rejects(context.Infinitum.api("/api/command", { text: "list" }), { message: "Sign in first.", status: 401 });
});
