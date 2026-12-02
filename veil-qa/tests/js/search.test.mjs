// Google is the only search engine (VeilSearch), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const mod = await import(pathToFileURL(path.join(root, "veil-browser/src/VeilSearch.sys.mjs")).href);
const { enforceGoogleOnly, isGoogleSearchAddress, GOOGLE_SEARCH_URL, VeilSearch, init, _reset, ENGINE_TOPIC } = mod;

function engine(name, template) {
  return { name, getSubmission: term => ({ uri: { spec: template.replace("{searchTerms}", encodeURIComponent(term)) } }) };
}

function service(initial) {
  const s = {
    engines: [...initial],
    defaultEngine: null,
    defaultPrivateEngine: null,
    inits: 0,
    async init() { s.inits++; },
    async getEngines() { return [...s.engines]; },
    async removeEngine(e) {
      s.engines = s.engines.filter(x => x !== e);
      if (s.defaultEngine === e) s.defaultEngine = null;
      if (s.defaultPrivateEngine === e) s.defaultPrivateEngine = null;
    },
    async addUserEngine({ name, url }) { const e = engine(name, url); s.engines.push(e); return e; },
    async setDefault(e) { s.defaultEngine = e; },
    async setDefaultPrivate(e) { s.defaultPrivateEngine = e; },
  };
  return s;
}

const DDG = () => engine("DuckDuckGo", "https://duckduckgo.com/?q={searchTerms}");
const BING = () => engine("Bing", "https://www.bing.com/search?q={searchTerms}");
const YAHOO = () => engine("Yahoo", "https://search.yahoo.com/search?p={searchTerms}");

test("the official Google address is recognised, lookalikes are not", () => {
  assert.ok(isGoogleSearchAddress("https://www.google.com/search?q=a"));
  assert.ok(isGoogleSearchAddress("https://google.com/search?q=a"));
  assert.ok(isGoogleSearchAddress(GOOGLE_SEARCH_URL.replace("{searchTerms}", "x")));
  for (const bad of ["http://www.google.com/search?q=a", "https://www.google.com.evil.example/search?q=a",
    "https://evil.example/?u=https://www.google.com/search", "https://www.google.com/other?q=a",
    "https://user@www.google.com/search?q=a", "https://google.onion/search?q=a", "not a url", ""]) {
    assert.equal(isGoogleSearchAddress(bad), false, bad);
  }
});

test("every other engine is removed and Google is the default", async () => {
  const google = engine("Google", "https://www.google.com/search?client=x&q={searchTerms}");
  const s = service([DDG(), google, BING(), YAHOO()]);
  const r = await enforceGoogleOnly(s, 5);
  assert.deepEqual(s.engines.map(e => e.name), ["Google"]);
  assert.equal(s.defaultEngine, google);
  assert.equal(s.defaultPrivateEngine, google);
  assert.equal(r.added, false);
  assert.deepEqual(r.removed.sort(), ["Bing", "DuckDuckGo", "Yahoo"]);
});

test("Google is added when the build has none, and it is the only engine", async () => {
  const s = service([DDG(), BING()]);
  const r = await enforceGoogleOnly(s);
  assert.equal(r.added, true);
  assert.deepEqual(s.engines.map(e => e.name), ["Google"]);
  assert.equal(s.defaultEngine.name, "Google");
  assert.ok(isGoogleSearchAddress(s.defaultEngine.getSubmission("q").uri.spec));
});

test("an engine called Google that searches elsewhere is replaced", async () => {
  const fake = engine("Google", "https://duckduckgo.com/?q={searchTerms}");
  const s = service([fake]);
  const r = await enforceGoogleOnly(s);
  assert.equal(r.added, true);
  assert.equal(s.engines.length, 1);
  assert.notEqual(s.engines[0], fake);
  assert.ok(isGoogleSearchAddress(s.engines[0].getSubmission("q").uri.spec));
});

test("no onion host is ever used or invented for search", () => {
  const src = readFileSync(path.join(root, "veil-browser/src/VeilSearch.sys.mjs"), "utf8");
  const code = src.split("\n").filter(l => !/^\s*(\/\*|\*|\/\/)/.test(l)).join("\n");
  assert.ok(!/\.onion/.test(code));
  assert.ok(GOOGLE_SEARCH_URL.startsWith("https://www.google.com/search"));
  assert.match(src, /official onion search service/i);
});

test("init enforces now and again when an engine is added; own changes do not loop", async () => {
  _reset();
  const s = service([DDG()]);
  const observers = [];
  const obs = { addObserver: (o, topic) => observers.push([o, topic]) };
  init({ search: s, obs, log: { error() {} } });
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(s.engines.map(e => e.name), ["Google"]);
  assert.equal(observers.length, 1);
  assert.equal(observers[0][1], ENGINE_TOPIC);
  s.engines.push(BING()); // a page or a sync adds an engine
  observers[0][0].observe(null, ENGINE_TOPIC, "engine-added");
  await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(s.engines.map(e => e.name), ["Google"]);
  // Changing the default is our own doing and must not trigger another pass.
  const before = s.inits;
  observers[0][0].observe(null, ENGINE_TOPIC, "engine-default");
  await new Promise(r => setTimeout(r, 10));
  assert.equal(s.inits, before);
  _reset();
});

test("a failing search service is logged, not thrown", async () => {
  _reset();
  const s = service([DDG()]);
  s.getEngines = async () => { throw new Error("boom"); };
  const errors = [];
  init({ search: s, obs: { addObserver() {} }, log: { error: (...a) => errors.push(a) } });
  await new Promise(r => setTimeout(r, 10));
  assert.equal(errors.length, 1);
  _reset();
});

test("VeilBrowser starts it, and the start page and prototype send to Google only", () => {
  const glue = readFileSync(path.join(root, "veil-browser/src/glue/VeilBrowser.sys.mjs"), "utf8");
  assert.match(glue, /lazy\.VeilSearch\.init\(\)/);
  assert.equal(typeof VeilSearch.init, "function");
  const home = readFileSync(path.join(root, "veil-chrome/src/home/home.html"), "utf8");
  assert.match(home, /action="https:\/\/www\.google\.com\/search"/);
  assert.doesNotMatch(home, /duckduckgo|bing\.com|yahoo|\.onion/i);
  const shell = readFileSync(path.join(root, "veil-prototype/static/shell.js"), "utf8");
  assert.match(shell, /www\.google\.com\/search\?q=/);
  assert.doesNotMatch(shell, /duckduckgo|bing\.com|yahoo\.com/i);
});
