// Tests for /CNDCTR/'s page script (apps/cndctr/static/cndctr.js), run in node
// with stand-ins for the DOM and the shared panel helpers.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import url from "node:url";
import vm from "node:vm";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const source = fs.readFileSync(path.join(root, "apps/cndctr/static/cndctr.js"), "utf8");

function page(answers) {
  const shown = [];
  let send = null;
  let poll = null;
  let onPrompt = null;
  const el = () => ({ hidden: false, items: [], replaceChildren() { this.items = []; }, append(x) { this.items.push(x); } });
  const stored = {};
  const elements = { feed: el(), tasks: el(), "task-list": el(), who: el(), cmd: el(), q: el() };
  const Infinitum = {
    api: async (p, body) => answers(p, body),
    bubble: (feed, kind, text) => shown.push(`${kind}: ${text}`),
    renderWho() {},
    composer: (form, textarea, onSend) => { send = onSend; },
    takePrompt: () => "",
    onNewPrompt: fn => { onPrompt = fn; },
  };
  const context = vm.createContext({
    Infinitum, Intl, Math,
    document: { getElementById: id => elements[id], createElement: () => ({}) },
    sessionStorage: { getItem: k => stored[k] ?? null, setItem: (k, v) => { stored[k] = v; }, removeItem: k => { delete stored[k]; } },
    setInterval: fn => { poll = fn; return 0; },
  });
  vm.runInContext(source, context);
  return { shown, stored, elements, send: text => send(text), poll: () => poll(), prompt: text => onPrompt(text) };
}

const settle = () => new Promise(r => setTimeout(r, 0));

test("a reminder that fired while a command ran is shown, and the command's own line only once", async () => {
  const user = { sub: "u", name: "U" };
  const earlier = { at: 1000, kind: "remind", text: "Reminder: old" };
  const p = page((apiPath, body) => {
    if (apiPath === "/api/state") return { user, tasks: [], activity: [earlier] };
    assert.equal(body.text, "ask scalvs what changed?");
    return {
      reply: "SCALVS.ai — what changed?\nnothing", tasks: [],
      activity: [
        { at: 3000, kind: "ask", text: "SCALVS.ai — what changed?\nnothing" },
        { at: 2000, kind: "remind", text: "Reminder: stretch" },      // fired while the question waited
        earlier,
      ],
    };
  });
  await settle();
  await p.send("ask scalvs what changed?");
  assert.deepEqual(p.shown, [
    "user: ask scalvs what changed?",
    "app: SCALVS.ai — what changed?\nnothing",
    "app: Reminder: stretch",
  ]);
});

test("a new account's first reminder shows up when it fires, though the feed started empty", async () => {
  const user = { sub: "u", name: "U" };
  let activity = [];
  const p = page(apiPath => {
    if (apiPath === "/api/state") return { user, tasks: [], activity };
    return { reply: "OK, I'll remind you to stretch, in 1 minute.", tasks: [{ text: "stretch" }], activity };   // scheduling logs nothing
  });
  await settle();
  await p.send("in 1 minute remind me to stretch");
  activity = [{ at: 5000, kind: "remind", text: "Reminder: stretch" }];
  await p.poll();
  await settle();
  assert.deepEqual(p.shown, [
    "user: in 1 minute remind me to stretch",
    "app: OK, I'll remind you to stretch, in 1 minute.",
    "app: Reminder: stretch",
  ]);
  await p.poll();
  await settle();
  assert.equal(p.shown.length, 3);                                  // shown once
});

test("activity from before the page opened is not replayed", async () => {
  const p = page(() => ({ user: { sub: "u" }, tasks: [], activity: [{ at: 1000, kind: "remind", text: "Reminder: old" }] }));
  await settle();
  await p.poll();
  await settle();
  assert.deepEqual(p.shown, []);
});

test("'@cndctr …' while /CNDCTR/ is open runs the command", async () => {
  const p = page((apiPath, body) => apiPath === "/api/state"
    ? { user: { sub: "u" }, tasks: [], activity: [] }
    : { reply: `ran ${body.text}`, tasks: [], activity: [] });
  await settle();
  await p.prompt("list");
  assert.deepEqual(p.shown, ["user: list", "app: ran list"]);
});

test("a session that ends under an open panel takes its tasks off the screen", async () => {
  let state = { user: { sub: "u" }, tasks: [{ text: "remind you to stretch every hour" }],
                activity: [{ at: 1000, kind: "remind", text: "Reminder: old" }] };
  const p = page(() => state);
  await settle();
  assert.equal(p.elements["task-list"].items.length, 1);
  state = { user: null };
  await p.poll();
  await settle();
  assert.deepEqual(p.elements["task-list"].items, []);
  assert.equal(p.elements.tasks.hidden, true);
  // Signed in again (possibly as someone else): their past activity isn't replayed.
  state = { user: { sub: "v" }, tasks: [], activity: [{ at: 2000, kind: "remind", text: "Reminder: earlier" }] };
  await p.poll();
  await settle();
  assert.deepEqual(p.shown, []);
});

test("a command refused because the session ended is held until sign-in, not dropped", async () => {
  const p = page(apiPath => {
    if (apiPath === "/api/state") return { user: { sub: "u" }, tasks: [{ text: "stretch" }], activity: [] };
    throw Object.assign(new Error("Sign in with Cumulus://ID to run commands."), { status: 401 });
  });
  await settle();
  await p.send("note pick up the drive");
  assert.equal(p.stored["cndctr:pending"], "note pick up the drive");
  assert.deepEqual(p.shown, [
    "user: note pick up the drive",
    "notice: Sign in with Cumulus://ID to run this. It will run as soon as you're signed in.",
  ]);
  assert.deepEqual(p.elements["task-list"].items, []);
});

test("a hint is shown after the reply, and the reminder's line only once", async () => {
  const user = { sub: "u", name: "U" };
  const p = page(apiPath => apiPath === "/api/state" ? { user, tasks: [], activity: [] }
    : { reply: "Reminder: call Sam at 5pm", hint: "Put the time first.", tasks: [],
        activity: [{ at: 1000, kind: "remind", text: "Reminder: call Sam at 5pm" }] });
  await settle();
  await p.send("remind me to call Sam at 5pm");
  assert.deepEqual(p.shown, [
    "user: remind me to call Sam at 5pm",
    "app: Reminder: call Sam at 5pm",
    "notice: Put the time first.",
  ]);
});
