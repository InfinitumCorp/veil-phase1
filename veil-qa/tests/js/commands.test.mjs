// Tests for VEIL address-bar app commands, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import path from "node:path";
import url from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = p => url.pathToFileURL(path.join(here, "../../../veil-browser/src", p)).href;
const { parse, suggestion, run, panelUrl, MAX_PROMPT } = await import(src("VeilAppCommands.sys.mjs"));
const { AppPanel } = await import(src("VeilAppPanel.sys.mjs"));

const REGISTRY = { apps: [
  { id: "cndctr", name: "/CNDCTR/™", url: "https://apps.example/cndctr", panel: true },
  { id: "scalvs", name: "SCALVS.ai™", url: "https://apps.example/scalus#old", panel: true },
] };

test("both spellings reach each app, any case", () => {
  for (const [input, id] of [["@scalvs hi", "scalvs"], ["@Scalus hi", "scalvs"],
                             ["@CNDCTR go", "cndctr"], ["@conductor go", "cndctr"]]) {
    assert.equal(parse(input).id, id, input);
  }
});

test("the rest of the line becomes the prompt, tidied", () => {
  assert.deepEqual(parse("  @scalvs   summarize\n this   page "), { id: "scalvs", prompt: "summarize this page" });
  assert.deepEqual(parse("@scalvs"), { id: "scalvs", prompt: "" });
});

test("ordinary input is not a command", () => {
  for (const input of ["scalvs hi", "@scalvsx hi", "email@scalvs.com", "@", "@unknown hi",
                       "https://scalvs.ai", "what is @scalvs", "", null, 42]) {
    assert.equal(parse(input), null, String(input));
  }
});

test("prompts are capped", () => {
  assert.equal(parse("@scalvs " + "x".repeat(MAX_PROMPT + 50)).prompt.length, MAX_PROMPT);
});

test("the suggestion row names the app and never searches or records history", () => {
  const s = suggestion("@scalvs summarize this page", REGISTRY);
  assert.equal(s.label, "Ask SCALVS.ai™: summarize this page");
  assert.equal(s.sendToSearchEngine, false);
  assert.equal(s.recordInHistory, false);
  assert.equal(suggestion("@cndctr export reports", REGISTRY).label, "Run in /CNDCTR/™: export reports");
  assert.equal(suggestion("@cndctr", REGISTRY).label, "Open /CNDCTR/™");
  assert.equal(suggestion("@scalvs hi", { apps: [] }), null);   // app not in this build
});

test("the prompt rides in the fragment, never the query string", () => {
  const url = new URL(panelUrl("https://apps.example/scalus?x=1", "a&b #c"));
  assert.equal(url.search, "?x=1");
  assert.equal(decodeURIComponent(url.hash.slice("#prompt=".length)), "a&b #c");
  assert.equal(panelUrl("https://apps.example/scalus#old", ""), "https://apps.example/scalus");
});

test("running a command opens the panel with the prompt", () => {
  const calls = [];
  const panel = { show: a => calls.push(["show", a]), hide: () => calls.push(["hide"]), setWidth: w => calls.push(["width", w]) };
  const p = new AppPanel({ registry: REGISTRY, panel });
  run("@scalvs summarize this page", p);
  assert.deepEqual(calls.at(-1), ["show", { url: "https://apps.example/scalus#prompt=summarize%20this%20page", title: "SCALVS.ai™" }]);
  run("@scalvs again", p);                       // already open: stays open, new prompt
  assert.equal(calls.filter(c => c[0] === "hide").length, 0);
  assert.equal(run("not a command", p), null);
});

test("a long prompt is never cut inside an emoji (the panel address stays encodable)", () => {
  const input = "@scalvs " + "a".repeat(MAX_PROMPT - 1) + "\u{1F600}tail";
  const cmd = parse(input);
  assert.ok(cmd.prompt.length <= MAX_PROMPT);
  assert.ok(!/[\uD800-\uDBFF]$/.test(cmd.prompt), "prompt ends with half a surrogate pair");
  assert.doesNotThrow(() => panelUrl("https://scalvs.example/", cmd.prompt));
  const shown = [];
  const appPanel = new AppPanel({ registry: REGISTRY, panel: { show: o => shown.push(o), hide() {}, setWidth() {} } });
  assert.doesNotThrow(() => run(input, appPanel));
  assert.equal(shown.length, 1);
});

test("a lone surrogate typed in the address bar doesn't break the command", () => {
  const cmd = parse("@scalvs hi \uD83D there");
  assert.doesNotThrow(() => encodeURIComponent(cmd.prompt));
});

test("a damaged registry entry doesn't break address-bar suggestions", () => {
  assert.doesNotThrow(() => suggestion("@scalvs hi", { apps: [null, ...REGISTRY.apps] }));
  assert.ok(suggestion("@scalvs hi", { apps: [null, ...REGISTRY.apps] }));
});
