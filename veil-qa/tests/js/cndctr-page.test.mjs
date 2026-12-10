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
  const el = () => ({ hidden: false, replaceChildren() {}, append() {} });
  const elements = { feed: el(), tasks: el(), "task-list": el(), who: el(), cmd: el(), q: el() };
  const Infinitum = {
    api: async (p, body) => answers(p, body),
    bubble: (feed, kind, text) => shown.push(`${kind}: ${text}`),
    renderWho() {},
    composer: (form, textarea, onSend) => { send = onSend; },
    takePrompt: () => "",
  };
  const context = vm.createContext({
    Infinitum, Intl, Math,
    document: { getElementById: id => elements[id], createElement: () => ({}) },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    setInterval: () => 0,
  });
  vm.runInContext(source, context);
  return { shown, send: text => send(text) };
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
