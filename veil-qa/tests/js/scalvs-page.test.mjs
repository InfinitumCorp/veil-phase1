// Tests for SCALVS.ai's panel script (apps/scalvs/static/scalvs.js), run with
// `node --test`, with stand-ins for the page and the shared panel helpers.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";
import { MAX_BODY } from "../../../infinitum-common/http.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.join(here, "../../../apps/scalvs/static/scalvs.js"), "utf8");

function load(reply) {
  const sent = [], bubbles = [];
  let onSend, onPrompt;
  const node = () => ({ classList: { add() {} }, remove() {} });
  const Infinitum = {
    api: async (url, body) => {
      if (url === "/api/me") return { user: null };
      sent.push(JSON.parse(JSON.stringify(body)));
      return { reply: await reply(body) };
    },
    bubble: (_feed, kind, text) => { bubbles.push([kind, text]); return node(); },
    composer: (_form, _ta, fn) => { onSend = fn; },
    renderWho() {},
    takePrompt: () => "",
    onNewPrompt: fn => { onPrompt = fn; },
  };
  vm.runInContext(SRC, vm.createContext({ document: { getElementById: () => node() }, Infinitum, TextEncoder }));
  const ask = async text => { assert.equal(onSend(text), true); await new Promise(r => setTimeout(r, 0)); };
  return { sent, bubbles, ask, prompt: text => onPrompt(text) };
}

test("a long conversation keeps fitting in a request, so the chat never gets stuck on 'too long'", async () => {
  const { sent, ask } = load(() => "Ответ ".repeat(800));          // ~4.8k chars of Cyrillic per answer
  for (let i = 0; i < 40; i++) await ask(`question ${i}`);
  assert.equal(sent.length, 40);
  for (const body of sent) {
    assert.ok(Buffer.byteLength(JSON.stringify(body)) < MAX_BODY, "request fits the server's body limit");
  }
  const last = sent.at(-1).messages;
  assert.equal(last.at(-1).content, "question 39");                // the new question always goes
  assert.equal(last[0].role, "user");
  assert.ok(last.length <= 20);
  assert.ok(last.every(m => m.content.length <= 4000));
});

test("a long answer is sent back with its start and its end, so 'continue' knows where it stopped", async () => {
  // The emoji straddle both cuts.
  const answer = "START" + "😀".repeat(3000) + "a".repeat(5000) + "😀".repeat(1500) + "THE END";
  const { sent, ask } = load(() => answer);
  await ask("tell me everything");
  await ask("continue");
  const kept = sent.at(-1).messages[1].content;
  assert.ok(kept.length <= 4000 && kept.length > 3990);
  assert.ok(kept.startsWith("START😀"));
  assert.ok(kept.endsWith("😀THE END"));
  assert.ok(kept.includes("[…]"));
  assert.ok(kept.isWellFormed(), "no half of an emoji");
});

test("a short conversation is sent whole", async () => {
  const { sent, ask } = load(() => "ok");
  await ask("one");
  await ask("two");
  assert.deepEqual(sent.at(-1).messages, [
    { role: "user", content: "one" }, { role: "assistant", content: "ok" }, { role: "user", content: "two" },
  ]);
});

test("'@scalvs …' while SCALVS.ai is open is asked, and one that comes mid-answer waits its turn", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const { sent, prompt } = load(() => "ok");
  prompt("first");                                   // asked at once
  assert.deepEqual(sent.map(b => b.messages.at(-1).content), ["first"]);
  const slow = load(async () => { await gate; return "ok"; });
  slow.prompt("one");
  slow.prompt("two");                                // comes while "one" is being answered
  assert.equal(slow.sent.length, 1);
  release();
  await new Promise(r => setTimeout(r, 0));
  await new Promise(r => setTimeout(r, 0));
  assert.deepEqual(slow.sent.map(b => b.messages.at(-1).content), ["one", "two"]);
});

test("a question over 4000 characters says that only the first 4000 are read", async () => {
  const { sent, bubbles, ask } = load(() => "ok");
  await ask("short");
  assert.equal(bubbles.filter(([k]) => k === "notice").length, 0);
  await ask("q".repeat(4001));
  const notices = bubbles.filter(([k]) => k === "notice");
  assert.equal(notices.length, 1);
  assert.match(notices[0][1], /4001 characters.*first 4000/);
  assert.equal(sent.at(-1).messages.at(-1).content.length, 4000);
});
