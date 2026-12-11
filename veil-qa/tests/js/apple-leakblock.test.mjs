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

// A window with the DOM interfaces the frame sealing hooks: frame elements
// whose contentWindow is a child window, and insertion methods that make a
// new child reachable as window[0] (as about:blank iframes are in WebKit).
function makeWindow({ crossOrigin = false } = {}) {
  const win = {};
  const doc = { defaultView: win, querySelectorAll: () => [] };
  if (crossOrigin) {
    Object.defineProperty(win, "document", { get() { throw new Error("SecurityError"); } });
  } else {
    win.document = doc;
  }
  win.navigator = { mediaDevices: { getUserMedia: () => "real" } };
  win.length = 0;
  win.window = win;
  class Node {
    appendChild(child) {
      if (child.frameWindow) win[win.length++] = child.frameWindow;
      return child;
    }
    insertBefore() { throw new Error("insert failed"); }
    replaceChild() { return "replaced"; }
  }
  class Element extends Node {}
  Object.defineProperty(Element.prototype, "innerHTML", {
    configurable: true,
    enumerable: true,
    get() { return this.html || ""; },
    set(value) {
      this.html = value;
      if (value.includes("<iframe")) win[win.length++] = makeWindow();
    },
  });
  class HTMLIFrameElement extends Element {
    constructor(frameWindow) { super(); this.frameWindow = frameWindow; }
  }
  Object.defineProperty(HTMLIFrameElement.prototype, "contentWindow", {
    configurable: true, enumerable: true, get() { return this.frameWindow; },
  });
  Object.defineProperty(HTMLIFrameElement.prototype, "contentDocument", {
    configurable: true, enumerable: true,
    get() { try { return this.frameWindow.document; } catch { return null; } },
  });
  class ShadowRoot extends Node {}
  Object.defineProperty(ShadowRoot.prototype, "innerHTML", {
    configurable: true,
    enumerable: true,
    get() { return ""; },
    set(value) { if (value.includes("<iframe")) win[win.length++] = makeWindow(); },
  });
  Element.prototype.setHTMLUnsafe = function (value) { if (value.includes("<iframe")) win[win.length++] = makeWindow(); };
  class Document extends Node {}
  Document.prototype.write = function () { win[win.length++] = makeWindow(); };
  Object.assign(win, { Node, Element, HTMLIFrameElement, ShadowRoot, Document });
  return win;
}

const isBlocked = win => {
  try {
    new win.RTCPeerConnection();
    return false;
  } catch (e) {
    return /blocked/.test(e.message);
  }
};

function runIn(win) {
  vm.runInNewContext(script, win);
  return win;
}

test("a same-origin child frame is sealed when the page reaches it through contentWindow", async () => {
  const top = runIn(makeWindow());
  const child = makeWindow();
  assert.ok(!isBlocked(child), "stand-in child starts with WebRTC");
  const iframe = new top.HTMLIFrameElement(child);
  assert.equal(iframe.contentWindow, child, "the getter still returns the frame's window");
  assert.ok(isBlocked(child), "RTCPeerConnection blocked in the child");
  assert.throws(() => new child.webkitRTCPeerConnection(), /blocked/);
  await assert.rejects(child.navigator.mediaDevices.getUserMedia(), /blocked/, "getUserMedia replaced in the child");
});

test("a child frame reached through contentDocument is sealed", () => {
  const top = runIn(makeWindow());
  const child = makeWindow();
  const iframe = new top.HTMLIFrameElement(child);
  assert.equal(iframe.contentDocument, child.document);
  assert.ok(isBlocked(child));
});

test("a frame inserted into the page and read as window[0] is sealed", () => {
  const top = runIn(makeWindow());
  const child = makeWindow();
  const iframe = new top.HTMLIFrameElement(child);
  top.Node.prototype.appendChild.call(new top.Element(), iframe);
  assert.equal(top.length, 1);
  assert.ok(isBlocked(top[0]), "window[0] has no working RTCPeerConnection right after appendChild");
});

test("frames made by innerHTML, document.write, a shadow root or setHTMLUnsafe are sealed; insertion results and errors pass through", () => {
  const top = runIn(makeWindow());
  const el = new top.Element();
  el.innerHTML = "<iframe></iframe>";
  assert.equal(el.innerHTML, "<iframe></iframe>", "innerHTML getter still works");
  assert.ok(isBlocked(top[0]), "innerHTML frame sealed");
  new top.Document().write("<iframe>");
  assert.ok(isBlocked(top[1]), "document.write frame sealed");
  new top.ShadowRoot().innerHTML = "<iframe></iframe>";
  assert.ok(isBlocked(top[2]), "shadow root innerHTML frame sealed");
  new top.Element().setHTMLUnsafe("<iframe></iframe>");
  assert.ok(isBlocked(top[3]), "setHTMLUnsafe frame sealed");
  assert.equal(new top.Element().replaceChild(), "replaced", "a wrapped method returns its result");
  assert.throws(() => new top.Element().insertBefore(), /insert failed/, "a wrapped method's error is not swallowed");
});

test("nested frames are sealed through the child's own hooks", () => {
  const top = runIn(makeWindow());
  const child = makeWindow();
  const grandchild = makeWindow();
  new top.HTMLIFrameElement(child).contentWindow;
  const inner = new child.HTMLIFrameElement(grandchild);
  assert.equal(inner.contentWindow, grandchild);
  assert.ok(isBlocked(grandchild), "grandchild sealed by the hooks installed in the child");
});

test("a cross-origin frame is left alone without an error, and sealing twice is harmless", () => {
  const top = runIn(makeWindow());
  const foreign = makeWindow({ crossOrigin: true });
  const iframe = new top.HTMLIFrameElement(foreign);
  assert.equal(iframe.contentWindow, foreign);
  assert.ok(!Object.prototype.hasOwnProperty.call(foreign, "RTCPeerConnection"), "nothing written into a cross-origin window");
  const child = makeWindow();
  const same = new top.HTMLIFrameElement(child);
  same.contentWindow;
  same.contentWindow;
  runIn(child);           // the frame's own copy of the script, if WebKit runs it there too
  assert.ok(isBlocked(child));
});

test("a frame that navigates keeps its window object but its new document is sealed again", async () => {
  const top = runIn(makeWindow());
  const child = makeWindow();
  const watched = [];
  child.MutationObserver = class { observe(target) { watched.push(target); } };
  const iframe = new top.HTMLIFrameElement(child);
  iframe.contentWindow;
  assert.deepEqual(watched, [child.document], "first document watched for DNS hints");
  // WebKit keeps the WindowProxy across a srcdoc/src navigation; the new
  // document arrives with fresh navigator APIs (and a fresh RTCPeerConnection).
  const next = { defaultView: child, querySelectorAll: () => [] };
  child.document = next;
  child.navigator = { mediaDevices: { getUserMedia: () => "real" } };
  assert.equal(iframe.contentWindow, child);
  assert.deepEqual(watched.at(-1), next, "the new document is watched too");
  await assert.rejects(child.navigator.mediaDevices.getUserMedia(), /blocked/, "getUserMedia replaced after navigation");
  iframe.contentWindow;
  assert.equal(watched.length, 2, "the same document is not sealed twice");
});

test("a navigated frame read only as window[0] is sealed when it loads, before the page's own load handler", async () => {
  const top = makeWindow();
  const listeners = [];
  top.document.addEventListener = (type, fn, capture) => listeners.push({ type, fn, capture });
  runIn(top);
  const load = listeners.find(l => l.type === "load");
  assert.ok(load && load.capture === true, "a capturing load listener on the document");
  const child = makeWindow();
  top.Node.prototype.appendChild.call(new top.Element(), new top.HTMLIFrameElement(child));
  // The frame navigates: same window object, new document and navigator.
  child.document = { defaultView: child, querySelectorAll: () => [] };
  child.navigator = { mediaDevices: { getUserMedia: () => "real" } };
  assert.equal(top[0].navigator.mediaDevices.getUserMedia(), "real", "stand-in: not sealed before the load event");
  load.fn();
  await assert.rejects(top[0].navigator.mediaDevices.getUserMedia(), /blocked/, "sealed by the load sweep");
});
