// Sandboxed V8 JavaScript evaluation (node:vm) for VEIL://Browser Agent MCP mode.
// Zero host-realm objects or functions are exposed inside the VM context so user
// scripts cannot escape to host `process`, `require`, `fs`, or environment secrets.

import vm from "node:vm";

function serializeNode(node) {
  if (node.type === "text") {
    return { t: 3, v: node.text };
  }
  return {
    t: node.type === "document" ? 9 : 1,
    tag: node.tagName,
    attrs: { ...node.attrs },
    children: node.children.map(serializeNode),
  };
}

// Pure guest-realm DOM & CSS helper script executed inside the isolated V8 context.
// Because every object and function is constructed inside the VM context, even
// `fn.constructor.constructor` stays inside the isolated context where codeGeneration
// is disabled (`strings: false, wasm: false`).
const GUEST_BOOTSTRAP = `
(function(payloadJson) {
  const payload = JSON.parse(payloadJson);

  function norm(s) { return String(s || "").replace(/\\s+/g, " ").trim(); }

  function hydrate(raw, parent) {
    if (raw.t === 3) {
      return { nodeType: 3, textContent: raw.v, parentNode: parent };
    }
    const el = {
      nodeType: raw.t,
      tagName: raw.tag ? raw.tag.toUpperCase() : null,
      _tag: raw.tag || null,
      _attrs: raw.attrs || {},
      parentNode: parent,
      children: [],
      childNodes: [],
      get id() { return this._attrs.id || ""; },
      get className() { return this._attrs.class || ""; },
      get classList() { return this.className ? this.className.trim().split(/\\s+/).filter(Boolean) : []; },
      getAttribute(name) {
        const k = String(name).toLowerCase();
        return Object.prototype.hasOwnProperty.call(this._attrs, k) ? this._attrs[k] : null;
      },
      hasAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this._attrs, String(name).toLowerCase());
      },
      get textContent() {
        let out = "";
        for (const c of this.childNodes) out += c.textContent;
        return out;
      },
      get innerText() {
        return norm(this.textContent);
      },
      querySelector(sel) { return queryAll(this, sel)[0] || null; },
      querySelectorAll(sel) { return queryAll(this, sel); },
    };
    for (const c of raw.children || []) {
      const h = hydrate(c, el);
      el.childNodes.push(h);
      if (h.nodeType === 1) el.children.push(h);
    }
    return el;
  }

  function matchSimple(el, part) {
    if (!el || el.nodeType !== 1) return false;
    let rem = part.trim();
    if (!rem || rem === "*") return true;
    const attrs = [];
    rem = rem.replace(/\\[([^\\]]+)\\]/g, (_, inner) => {
      const m = /^([^=^$*~|]+)\\s*(?:([~|^$*]?=)\\s*["']?([^"']*)["']?)?$/.exec(inner.trim());
      if (m) attrs.push({ name: m[1].trim().toLowerCase(), op: m[2] || null, val: m[3] ?? "" });
      return "";
    });
    const tokens = rem.match(/([#.][^#.]+|[^#.]+)/g) || [];
    for (const tok of tokens) {
      if (tok[0] === "#") { if (el.id !== tok.slice(1)) return false; }
      else if (tok[0] === ".") { if (!el.classList.includes(tok.slice(1))) return false; }
      else if (tok !== "*" && el._tag !== tok.toLowerCase()) return false;
    }
    for (const a of attrs) {
      if (!el.hasAttribute(a.name)) return false;
      if (a.op) {
        const v = el.getAttribute(a.name) || "";
        if (a.op === "=" && v !== a.val) return false;
        if (a.op === "^=" && !v.startsWith(a.val)) return false;
        if (a.op === "$=" && !v.endsWith(a.val)) return false;
        if (a.op === "*=" && !v.includes(a.val)) return false;
      }
    }
    return true;
  }

  function matchChain(el, chain) {
    const parts = chain.trim().split(/\\s+/);
    if (!matchSimple(el, parts[parts.length - 1])) return false;
    let cur = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      let matched = false;
      while (cur && cur.nodeType === 1) {
        if (matchSimple(cur, parts[i])) { matched = true; cur = cur.parentNode; break; }
        cur = cur.parentNode;
      }
      if (!matched) return false;
    }
    return true;
  }

  function queryAll(root, selector) {
    const groups = String(selector || "").split(",").map((s) => s.trim()).filter(Boolean);
    const out = [];
    function walk(n) {
      for (const c of n.children || []) {
        for (const g of groups) {
          if (matchChain(c, g)) { out.push(c); break; }
        }
        walk(c);
      }
    }
    walk(root);
    return out;
  }

  const root = hydrate(payload.dom, null);
  const body = queryAll(root, "body")[0] || root;

  const docObj = {
    title: payload.snapshot.title,
    URL: payload.snapshot.url,
    body,
    links: payload.snapshot.links,
    inputs: payload.snapshot.inputs,
    buttons: payload.snapshot.buttons,
    headings: payload.snapshot.headings,
    tables: payload.snapshot.tables,
    querySelector: (sel) => queryAll(root, sel)[0] || null,
    querySelectorAll: (sel) => queryAll(root, sel),
    getElementById: (id) => queryAll(root, "#" + id)[0] || null,
  };

  globalThis.document = docObj;
  globalThis.window = {
    location: { href: payload.snapshot.url },
    document: docObj,
  };
  globalThis.page = payload.snapshot;
})(__VEIL_PAYLOAD_JSON__);
delete globalThis.__VEIL_PAYLOAD_JSON__;
`;

export function evalInSandbox(doc, snapshot, script, options = {}) {
  if (typeof script !== "string" || !script.trim()) {
    throw new Error("browser_eval requires a non-empty JavaScript string");
  }
  const timeoutMs = Math.min(Math.max(Number(options.timeoutMs) || 1000, 50), 5000);
  const payloadJson = JSON.stringify({
    dom: serializeNode(doc),
    snapshot,
  });

  // Null-prototype sandbox with codeGeneration disabled (blocks eval/Function/Wasm)
  const sandbox = Object.create(null);
  sandbox.__VEIL_PAYLOAD_JSON__ = payloadJson;

  const ctx = vm.createContext(sandbox, {
    name: "veil-browser-agent-sandbox",
    codeGeneration: { strings: false, wasm: false },
  });

  vm.runInContext(GUEST_BOOTSTRAP, ctx, { timeout: timeoutMs });

  // Run user script inside an IIFE and JSON-serialize the return value inside the
  // guest realm so no guest object reference crosses back to the host.
  const wrapped = `
    JSON.stringify((function() {
      const __res = (function() {
        "use strict";
        return (${script});
      })();
      return __res === undefined ? null : __res;
    })())
  `;

  // If the user passed statements instead of an expression, fall back to statement body.
  let rawJson;
  try {
    rawJson = vm.runInContext(wrapped, ctx, { timeout: timeoutMs, filename: "veil-eval.js" });
  } catch (err) {
    if (err && err.name === "SyntaxError") {
      const stmtWrapped = `
        JSON.stringify((function() {
          "use strict";
          ${script}
        })() ?? null)
      `;
      rawJson = vm.runInContext(stmtWrapped, ctx, { timeout: timeoutMs, filename: "veil-eval.js" });
    } else {
      throw err;
    }
  }

  return rawJson ? JSON.parse(rawJson) : null;
}
