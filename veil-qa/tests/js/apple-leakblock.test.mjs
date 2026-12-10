// The Apple app's page script (apps/apple/VeilLogic/.../LeakBlock.swift),
// run with `node --test` against a small stand-in DOM. The Swift checks need
// a Mac or a Swift toolchain; this runs the script itself anywhere.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const swift = fs.readFileSync(
  path.join(here, "../../../apps/apple/VeilLogic/Sources/VeilLogic/LeakBlock.swift"), "utf8");
const start = swift.indexOf('"""');
const end = swift.indexOf('"""', start + 3);
const script = swift.slice(start + 3, end);

const HINTS = ["dns-prefetch", "preconnect"];

function makePage(readyState) {
  const observers = [];
  const notify = records => observers.forEach(o => o.callback(records));
  class Node {
    constructor(tag, attrs = {}) {
      this.tag = tag;
      this.attrs = { ...attrs };
      this.children = [];
      this.parentNode = null;
    }
    matches() {
      const rels = (this.attrs.rel || "").toLowerCase().split(/\s+/);
      return this.tag === "link" && HINTS.some(h => rels.includes(h));
    }
    querySelectorAll() {
      const out = [];
      const walk = n => n.children.forEach(c => { if (c.matches()) out.push(c); walk(c); });
      walk(this);
      return out;
    }
    attach(child) { child.parentNode = this; this.children.push(child); return child; }
    appendChild(child) { this.attach(child); notify([{ type: "childList", addedNodes: [child] }]); return child; }
    removeChild(child) { this.children = this.children.filter(c => c !== child); child.parentNode = null; }
    setAttribute(name, value) { this.attrs[name] = value; notify([{ type: "attributes", target: this, attributeName: name }]); }
  }
  const document = new Node("#document");
  document.readyState = readyState;
  document.addEventListener = () => {};
  const html = document.attach(new Node("html"));
  document.documentElement = html;
  const head = html.attach(new Node("head"));
  const parsed = head.attach(new Node("link", { rel: "dns-prefetch" }));
  class MutationObserver {
    constructor(callback) { this.callback = callback; }
    observe(target, options) { this.target = target; this.options = options; observers.push(this); }
  }
  const window = { document, MutationObserver, navigator: {} };
  window.window = window;
  vm.runInNewContext(script, window);
  return { window, document, head, parsed, observers, Node };
}

for (const readyState of ["loading", "complete"]) {
  test(`hints are removed however they arrive (readyState ${readyState})`, () => {
    const { head, parsed, observers, Node } = makePage(readyState);
    assert.ok(!head.children.includes(parsed), "a hint in the parsed head is removed at once");
    assert.equal(observers.length, 1, "watching starts at document start");

    const alone = head.appendChild(new Node("link", { rel: "preconnect" }));
    assert.ok(!head.children.includes(alone), "a hint added on its own is removed");

    const div = new Node("div");
    const inner = div.attach(new Node("link", { rel: "stylesheet dns-prefetch" }));
    head.appendChild(div);
    assert.ok(!div.children.includes(inner), "a hint inside an added subtree is removed");

    const css = head.appendChild(new Node("link", { rel: "stylesheet" }));
    assert.ok(head.children.includes(css), "an ordinary stylesheet stays");
    css.setAttribute("rel", "preconnect");
    assert.ok(!head.children.includes(css), "a link whose rel becomes a hint is removed");
  });
}

test("WebRTC constructors are replaced", () => {
  const { window } = makePage("loading");
  for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "RTCDataChannel"]) {
    assert.throws(() => new window[name](), /blocked/, name);
  }
});

test("the script itself opens no connection", () => {
  for (const word of ["fetch(", "XMLHttpRequest", "WebSocket", "sendBeacon", "EventSource", "import("]) {
    assert.ok(!script.includes(word), word);
  }
});
