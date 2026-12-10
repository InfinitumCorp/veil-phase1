// Tests for the start page script (veil-chrome/src/home/home.js), run with
// `node --test`. A tiny stand-in DOM is enough: the script only creates
// elements, sets text, attributes and links, and listens for clicks.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(path.join(here, "../../../veil-chrome/src/home/home.js"), "utf8");

function element(tag = "div") {
  return {
    tagName: tag, hidden: true, href: "", rel: "", textContent: "", title: "", className: "",
    dataset: {}, children: [], attrs: {},
    append(...c) { this.children.push(...c); },
    replaceChildren(...c) { this.children = c; },
    setAttribute(k, v) { this.attrs[k] = v; },
    addEventListener() {},
    querySelector() { return null; },
    contains() { return false; },
    focus() {},
  };
}

function load(registry = {}) {
  const els = new Map();
  const handlers = new Map();
  const document = {
    getElementById: id => { if (!els.has(id)) els.set(id, element()); return els.get(id); },
    createElement: tag => element(tag),
    addEventListener() {},
  };
  const VeilBridge = {
    native: true,
    on: (name, fn) => handlers.set(name, fn),
    send() {},
  };
  vm.runInContext(SRC, vm.createContext({
    document, VeilBridge, VEIL_REGISTRY: registry, location: { protocol: "about:", hostname: "" },
  }));
  return { els, deliver: (name, data) => handlers.get(name)(data) };
}

test("bookmarks: only http(s) links are shown, whatever the browser side sends", () => {
  const { els, deliver } = load();
  deliver("VEIL:Bookmarks", { items: [
    { title: "Good", url: "https://example.org/" },
    { title: "Script", url: "javascript:alert(1)" },
    { title: "Data", url: "data:text/html,hi" },
    null,
    { title: "No address" },
    { title: "Plain", url: "http://example.com/" },
  ] });
  const shown = els.get("bookmarks").children;
  assert.deepEqual(shown.map(a => [a.textContent, a.href]),
                   [["Good", "https://example.org/"], ["Plain", "http://example.com/"]]);
  assert.ok(shown.every(a => a.rel === "noreferrer"));
});

test("bookmarks: a title that isn't text shows the address instead", () => {
  const { els, deliver } = load();
  deliver("VEIL:Bookmarks", { items: [{ title: { x: 1 }, url: "https://example.org/" }] });
  assert.equal(els.get("bookmarks").children[0].textContent, "https://example.org/");
});
