// Fast zero-dependency HTML parser, lightweight DOM, CSS selector engine,
// and compact agent snapshot builder for VEIL://Browser Agent MCP mode.

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input",
  "link", "meta", "param", "source", "track", "wbr",
]);

const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "noscript"]);

const IMPLICIT_CLOSE = {
  p: new Set(["p", "div", "section", "article", "header", "footer", "nav", "main", "aside", "ul", "ol", "li", "table", "form", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "blockquote", "pre"]),
  li: new Set(["li"]),
  dt: new Set(["dt", "dd"]),
  dd: new Set(["dt", "dd"]),
  option: new Set(["option", "optgroup"]),
  td: new Set(["td", "th", "tr"]),
  th: new Set(["td", "th", "tr"]),
  tr: new Set(["tr"]),
  thead: new Set(["tbody", "tfoot"]),
  tbody: new Set(["tbody", "tfoot"]),
};

const NAMED_ENTITIES = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”",
  bull: "•", hellip: "…", copy: "©", reg: "®", trade: "™",
  euro: "€", pound: "£", yen: "¥", cent: "¢", times: "×", divide: "÷",
};

export function decodeHtmlEntities(str) {
  if (!str || !str.includes("&")) return str || "";
  return str.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (match, code) => {
    if (code[0] === "#") {
      const cp = code[1] === "x" || code[1] === "X"
        ? parseInt(code.slice(2), 16)
        : parseInt(code.slice(1), 10);
      if (Number.isFinite(cp) && cp > 0 && cp <= 0x10ffff) {
        try { return String.fromCodePoint(cp); } catch { return match; }
      }
      return match;
    }
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, code) ? NAMED_ENTITIES[code] : match;
  });
}

export class DomNode {
  constructor(type, tagName = null, attrs = null, text = "") {
    this.type = type; // "document" | "element" | "text"
    this.tagName = tagName ? tagName.toLowerCase() : null;
    this.attrs = attrs || {};
    this.text = text;
    this.children = [];
    this.parent = null;
  }

  appendChild(child) {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  get id() {
    return this.attrs.id || "";
  }

  get className() {
    return this.attrs.class || "";
  }

  get classList() {
    return this.className ? this.className.trim().split(/\s+/).filter(Boolean) : [];
  }

  getAttribute(name) {
    const key = String(name).toLowerCase();
    return Object.prototype.hasOwnProperty.call(this.attrs, key) ? this.attrs[key] : null;
  }

  hasAttribute(name) {
    return Object.prototype.hasOwnProperty.call(this.attrs, String(name).toLowerCase());
  }

  setAttribute(name, value) {
    this.attrs[String(name).toLowerCase()] = String(value);
  }

  get textContent() {
    if (this.type === "text") return this.text;
    let out = "";
    for (const c of this.children) out += c.textContent;
    return out;
  }

  get visibleText() {
    if (this.type === "text") return this.text;
    if (this.tagName === "script" || this.tagName === "style" || this.tagName === "noscript" || this.tagName === "template") {
      return "";
    }
    const isBlock = BLOCK_TAGS.has(this.tagName);
    let out = isBlock ? "\n" : "";
    for (const c of this.children) out += c.visibleText;
    if (this.tagName === "br") out += "\n";
    if (isBlock) out += "\n";
    return out;
  }

  querySelector(selector) {
    return querySelector(this, selector);
  }

  querySelectorAll(selector) {
    return querySelectorAll(this, selector);
  }
}

const BLOCK_TAGS = new Set([
  "address", "article", "aside", "blockquote", "dd", "div", "dl", "dt",
  "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3",
  "h4", "h5", "h6", "header", "hr", "li", "main", "nav", "ol", "p", "pre",
  "section", "table", "tr", "ul",
]);

function parseAttributes(attrStr) {
  const attrs = {};
  let i = 0;
  const len = attrStr.length;
  while (i < len) {
    while (i < len && /\s/.test(attrStr[i])) i++;
    if (i >= len) break;
    let nameStart = i;
    while (i < len && !/[\s=/>]/.test(attrStr[i])) i++;
    const name = attrStr.slice(nameStart, i).toLowerCase();
    if (!name) { i++; continue; }
    while (i < len && /\s/.test(attrStr[i])) i++;
    let value = "";
    if (i < len && attrStr[i] === "=") {
      i++;
      while (i < len && /\s/.test(attrStr[i])) i++;
      if (i < len && (attrStr[i] === '"' || attrStr[i] === "'")) {
        const quote = attrStr[i++];
        const valStart = i;
        while (i < len && attrStr[i] !== quote) i++;
        value = decodeHtmlEntities(attrStr.slice(valStart, i));
        if (i < len && attrStr[i] === quote) i++;
      } else {
        const valStart = i;
        while (i < len && !/[\s>]/.test(attrStr[i])) i++;
        value = decodeHtmlEntities(attrStr.slice(valStart, i));
      }
    }
    attrs[name] = value;
  }
  return attrs;
}

export function parseHtml(html) {
  const doc = new DomNode("document");
  const stack = [doc];
  const src = String(html || "");
  const len = src.length;
  let i = 0;

  while (i < len) {
    const lt = src.indexOf("<", i);
    if (lt === -1) {
      const text = decodeHtmlEntities(src.slice(i));
      if (text) stack[stack.length - 1].appendChild(new DomNode("text", null, null, text));
      break;
    }
    if (lt > i) {
      const text = decodeHtmlEntities(src.slice(i, lt));
      if (text) stack[stack.length - 1].appendChild(new DomNode("text", null, null, text));
    }

    // Comment
    if (src.startsWith("<!--", lt)) {
      const end = src.indexOf("-->", lt + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }
    // Doctype or declaration
    if (src[lt + 1] === "!" || src[lt + 1] === "?") {
      const end = src.indexOf(">", lt + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }
    // Closing tag
    if (src[lt + 1] === "/") {
      const end = src.indexOf(">", lt + 2);
      if (end === -1) { i = len; break; }
      const closeName = src.slice(lt + 2, end).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tagName === closeName) {
          stack.length = s;
          break;
        }
      }
      i = end + 1;
      continue;
    }
    // Opening tag
    let j = lt + 1;
    while (j < len && /[a-zA-Z0-9:-]/.test(src[j])) j++;
    const tagName = src.slice(lt + 1, j).toLowerCase();
    if (!tagName) {
      stack[stack.length - 1].appendChild(new DomNode("text", null, null, "<"));
      i = lt + 1;
      continue;
    }
    // Find tag end respecting quotes
    let inQuote = null;
    let k = j;
    while (k < len) {
      const ch = src[k];
      if (inQuote) {
        if (ch === inQuote) inQuote = null;
      } else if (ch === '"' || ch === "'") {
        inQuote = ch;
      } else if (ch === ">") {
        break;
      }
      k++;
    }
    if (k >= len) { i = len; break; }

    let rawAttrs = src.slice(j, k);
    const selfClosing = /\/\s*$/.test(rawAttrs);
    if (selfClosing) rawAttrs = rawAttrs.replace(/\/\s*$/, "");

    // Implicit close of open tags like <p>, <li>, <td>, <tr>
    const topTag = stack[stack.length - 1].tagName;
    if (topTag && IMPLICIT_CLOSE[topTag] && IMPLICIT_CLOSE[topTag].has(tagName)) {
      stack.pop();
    }

    const attrs = parseAttributes(rawAttrs);
    const el = new DomNode("element", tagName, attrs);
    stack[stack.length - 1].appendChild(el);
    i = k + 1;

    if (RAW_TEXT_TAGS.has(tagName) && !selfClosing) {
      const closeRe = new RegExp(`</\\s*${tagName}\\s*>`, "i");
      const rest = src.slice(i);
      const m = closeRe.exec(rest);
      if (m) {
        const inner = rest.slice(0, m.index);
        if (inner) {
          const decoded = (tagName === "textarea" || tagName === "title") ? decodeHtmlEntities(inner) : inner;
          el.appendChild(new DomNode("text", null, null, decoded));
        }
        i += m.index + m[0].length;
      } else {
        el.appendChild(new DomNode("text", null, null, rest));
        i = len;
      }
      continue;
    }

    if (!selfClosing && !VOID_TAGS.has(tagName)) {
      stack.push(el);
    }
  }

  return doc;
}

// --- CSS Selector Engine ---

function splitTopLevel(str, delimiter) {
  const parts = [];
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;
  let start = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === quote && str[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; continue; }
    if (ch === "(") depthParen++;
    else if (ch === ")") depthParen--;
    else if (ch === "[") depthBracket++;
    else if (ch === "]") depthBracket--;
    else if (ch === delimiter && depthParen === 0 && depthBracket === 0) {
      parts.push(str.slice(start, i).trim());
      start = i + 1;
    }
  }
  const tail = str.slice(start).trim();
  if (tail) parts.push(tail);
  return parts;
}

function tokenizeComplexSelector(sel) {
  const tokens = [];
  let i = 0;
  const len = sel.length;
  let pendingSpace = false;

  while (i < len) {
    if (/\s/.test(sel[i])) {
      pendingSpace = true;
      while (i < len && /\s/.test(sel[i])) i++;
      continue;
    }
    if (sel[i] === ">" || sel[i] === "+" || sel[i] === "~") {
      tokens.push({ type: "combinator", value: sel[i] });
      pendingSpace = false;
      i++;
      while (i < len && /\s/.test(sel[i])) i++;
      continue;
    }
    if (pendingSpace && tokens.length > 0 && tokens[tokens.length - 1].type !== "combinator") {
      tokens.push({ type: "combinator", value: " " });
    }
    pendingSpace = false;

    let start = i;
    let depthParen = 0;
    let depthBracket = 0;
    let quote = null;
    while (i < len) {
      const ch = sel[i];
      if (quote) {
        if (ch === quote && sel[i - 1] !== "\\") quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") { quote = ch; i++; continue; }
      if (ch === "(") { depthParen++; i++; continue; }
      if (ch === ")") { depthParen--; i++; continue; }
      if (ch === "[") { depthBracket++; i++; continue; }
      if (ch === "]") { depthBracket--; i++; continue; }
      if (depthParen === 0 && depthBracket === 0 && (/[\s>+~]/.test(ch))) break;
      i++;
    }
    tokens.push({ type: "compound", value: parseCompoundSelector(sel.slice(start, i)) });
  }
  return tokens;
}

function parseCompoundSelector(raw) {
  const parsed = { tag: null, id: null, classes: [], attrs: [], pseudos: [] };
  let i = 0;
  const len = raw.length;
  while (i < len) {
    const ch = raw[i];
    if (ch === "*") {
      parsed.tag = "*";
      i++;
    } else if (ch === "#") {
      i++;
      const s = i;
      while (i < len && !/[.#[:\s]/.test(raw[i])) i++;
      parsed.id = raw.slice(s, i);
    } else if (ch === ".") {
      i++;
      const s = i;
      while (i < len && !/[.#[:\s]/.test(raw[i])) i++;
      parsed.classes.push(raw.slice(s, i));
    } else if (ch === "[") {
      i++;
      const s = i;
      let quote = null;
      while (i < len) {
        if (quote) { if (raw[i] === quote) quote = null; }
        else if (raw[i] === '"' || raw[i] === "'") quote = raw[i];
        else if (raw[i] === "]") break;
        i++;
      }
      const inner = raw.slice(s, i).trim();
      if (i < len && raw[i] === "]") i++;
      const m = /^([^\s~|^$*=]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/.exec(inner);
      if (m) {
        parsed.attrs.push({
          name: m[1].toLowerCase(),
          op: m[2] || null,
          value: m[3] ?? m[4] ?? m[5] ?? null,
        });
      }
    } else if (ch === ":") {
      i++;
      if (raw[i] === ":") i++; // ignore pseudo-element double colon
      const s = i;
      while (i < len && !/[.#[:(\s]/.test(raw[i])) i++;
      const name = raw.slice(s, i).toLowerCase();
      let arg = null;
      if (raw[i] === "(") {
        i++;
        const aStart = i;
        let depth = 1;
        while (i < len && depth > 0) {
          if (raw[i] === "(") depth++;
          else if (raw[i] === ")") depth--;
          if (depth > 0) i++;
        }
        arg = raw.slice(aStart, i).trim();
        if (raw[i] === ")") i++;
      }
      parsed.pseudos.push({ name, arg });
    } else {
      const s = i;
      while (i < len && !/[.#[:\s]/.test(raw[i])) i++;
      parsed.tag = raw.slice(s, i).toLowerCase();
    }
  }
  return parsed;
}

function elementSiblings(node) {
  if (!node.parent) return [];
  return node.parent.children.filter((c) => c.type === "element");
}

function matchesCompound(node, c) {
  if (!node || node.type !== "element") return false;
  if (c.tag && c.tag !== "*" && node.tagName !== c.tag) return false;
  if (c.id && node.id !== c.id) return false;
  if (c.classes.length > 0) {
    const cls = node.classList;
    for (const req of c.classes) {
      if (!cls.includes(req)) return false;
    }
  }
  for (const a of c.attrs) {
    if (!node.hasAttribute(a.name)) return false;
    if (a.op) {
      const actual = node.getAttribute(a.name) ?? "";
      const val = a.value ?? "";
      if (a.op === "=" && actual !== val) return false;
      if (a.op === "^=" && !actual.startsWith(val)) return false;
      if (a.op === "$=" && !actual.endsWith(val)) return false;
      if (a.op === "*=" && !actual.includes(val)) return false;
      if (a.op === "~=" && !actual.split(/\s+/).includes(val)) return false;
      if (a.op === "|=" && actual !== val && !actual.startsWith(`${val}-`)) return false;
    }
  }
  for (const p of c.pseudos) {
    if (p.name === "first-child") {
      const sibs = elementSiblings(node);
      if (sibs[0] !== node) return false;
    } else if (p.name === "last-child") {
      const sibs = elementSiblings(node);
      if (sibs[sibs.length - 1] !== node) return false;
    } else if (p.name === "nth-child" && p.arg) {
      const sibs = elementSiblings(node);
      const idx = sibs.indexOf(node) + 1;
      if (p.arg === "odd") { if (idx % 2 === 0) return false; }
      else if (p.arg === "even") { if (idx % 2 !== 0) return false; }
      else {
        const n = Number(p.arg);
        if (Number.isFinite(n) && idx !== n) return false;
      }
    } else if (p.name === "not" && p.arg) {
      if (matchesSelector(node, p.arg)) return false;
    } else if (p.name === "contains" && p.arg) {
      const needle = p.arg.replace(/^["']|["']$/g, "").toLowerCase();
      if (!normalizeSpace(node.textContent).toLowerCase().includes(needle)) return false;
    }
  }
  return true;
}

function matchesTokens(node, tokens, idx) {
  if (!matchesCompound(node, tokens[idx].value)) return false;
  if (idx === 0) return true;
  const comb = tokens[idx - 1].value;
  const prevIdx = idx - 2;
  if (comb === ">") {
    return node.parent && node.parent.type === "element" && matchesTokens(node.parent, tokens, prevIdx);
  }
  if (comb === " ") {
    let p = node.parent;
    while (p && p.type === "element") {
      if (matchesTokens(p, tokens, prevIdx)) return true;
      p = p.parent;
    }
    return false;
  }
  if (comb === "+") {
    const sibs = elementSiblings(node);
    const pos = sibs.indexOf(node);
    return pos > 0 && matchesTokens(sibs[pos - 1], tokens, prevIdx);
  }
  if (comb === "~") {
    const sibs = elementSiblings(node);
    const pos = sibs.indexOf(node);
    for (let s = pos - 1; s >= 0; s--) {
      if (matchesTokens(sibs[s], tokens, prevIdx)) return true;
    }
    return false;
  }
  return false;
}

export function matchesSelector(node, selector) {
  const groups = splitTopLevel(String(selector || ""), ",");
  for (const g of groups) {
    const tokens = tokenizeComplexSelector(g);
    if (tokens.length > 0 && matchesTokens(node, tokens, tokens.length - 1)) return true;
  }
  return false;
}

export function querySelectorAll(root, selector) {
  const groups = splitTopLevel(String(selector || ""), ",").map(tokenizeComplexSelector).filter((t) => t.length > 0);
  if (groups.length === 0) return [];
  const results = [];
  function walk(node) {
    for (const child of node.children) {
      if (child.type === "element") {
        for (const tokens of groups) {
          if (matchesTokens(child, tokens, tokens.length - 1)) {
            results.push(child);
            break;
          }
        }
        walk(child);
      }
    }
  }
  walk(root);
  return results;
}

export function querySelector(root, selector) {
  const all = querySelectorAll(root, selector);
  return all.length > 0 ? all[0] : null;
}

export function normalizeSpace(str) {
  return String(str || "").replace(/\s+/g, " ").trim();
}

export function extractTables(doc) {
  const tables = [];
  for (const table of querySelectorAll(doc, "table")) {
    const headerCells = [];
    const thead = querySelector(table, "thead");
    const allRows = querySelectorAll(table, "tr");
    let dataStart = 0;

    if (thead) {
      const ths = querySelectorAll(thead, "th, td");
      for (const th of ths) headerCells.push(normalizeSpace(th.textContent));
    } else if (allRows.length > 0) {
      const firstThs = querySelectorAll(allRows[0], "th");
      if (firstThs.length > 0) {
        for (const th of firstThs) headerCells.push(normalizeSpace(th.textContent));
        dataStart = 1;
      }
    }

    const rows = [];
    const bodyRows = thead ? querySelectorAll(table, "tbody tr") : allRows.slice(dataStart);
    const effectiveRows = bodyRows.length > 0 ? bodyRows : allRows.slice(dataStart);
    for (const tr of effectiveRows) {
      if (thead && isDescendantOf(tr, thead)) continue;
      const cells = querySelectorAll(tr, "td, th").map((c) => normalizeSpace(c.textContent));
      if (cells.length === 0) continue;
      if (headerCells.length > 0) {
        const obj = {};
        for (let i = 0; i < Math.max(headerCells.length, cells.length); i++) {
          const key = headerCells[i] || `col_${i + 1}`;
          obj[key] = cells[i] ?? "";
        }
        rows.push(obj);
      } else {
        rows.push(cells);
      }
    }

    tables.push({
      id: table.id || null,
      headers: headerCells,
      rows,
    });
  }
  return tables;
}

function isDescendantOf(node, ancestor) {
  let p = node.parent;
  while (p) {
    if (p === ancestor) return true;
    p = p.parent;
  }
  return false;
}

export function findAncestorTag(node, tag) {
  let p = node.parent;
  while (p && p.type === "element") {
    if (p.tagName === tag) return p;
    p = p.parent;
  }
  return null;
}

export function buildSnapshot(doc, meta, inputValues = new Map(), options = {}) {
  const maxTextLength = options.maxTextLength ?? 8000;
  const baseUrl = meta.url || "about:blank";
  const refMap = new Map();
  const nodeToRef = new Map();
  let refSeq = 1;

  function assignRef(node) {
    if (nodeToRef.has(node)) return nodeToRef.get(node);
    const ref = `e${refSeq++}`;
    refMap.set(ref, node);
    nodeToRef.set(node, ref);
    return ref;
  }

  const titleEl = querySelector(doc, "title");
  const title = titleEl ? normalizeSpace(titleEl.textContent) : "";

  const headings = querySelectorAll(doc, "h1, h2, h3, h4, h5, h6").map((h) => ({
    level: Number(h.tagName.slice(1)),
    text: normalizeSpace(h.textContent),
  })).filter((h) => h.text);

  // Build label lookup (<label for="id">)
  const labelsById = new Map();
  for (const lbl of querySelectorAll(doc, "label")) {
    const forId = lbl.getAttribute("for");
    if (forId) labelsById.set(forId, normalizeSpace(lbl.textContent));
  }

  const forms = [];
  const formToRef = new Map();
  let formSeq = 1;
  for (const f of querySelectorAll(doc, "form")) {
    const fRef = `f${formSeq++}`;
    formToRef.set(f, fRef);
    let action = baseUrl;
    const rawAction = f.getAttribute("action");
    if (rawAction) {
      try { action = new URL(rawAction, baseUrl).toString(); } catch { action = rawAction; }
    }
    forms.push({
      ref: fRef,
      id: f.id || null,
      method: (f.getAttribute("method") || "GET").toUpperCase(),
      action,
      inputs: [],
      submitRef: null,
    });
  }

  const links = [];
  for (const a of querySelectorAll(doc, "a[href]")) {
    const rawHref = a.getAttribute("href");
    if (!rawHref || rawHref.startsWith("javascript:")) continue;
    let href = rawHref;
    try { href = new URL(rawHref, baseUrl).toString(); } catch {}
    const ref = assignRef(a);
    links.push({
      ref,
      text: normalizeSpace(a.textContent) || a.getAttribute("aria-label") || a.getAttribute("title") || href,
      href,
    });
  }

  const inputs = [];
  const buttons = [];

  for (const el of querySelectorAll(doc, "input, textarea, select, button")) {
    const parentForm = findAncestorTag(el, "form");
    const formRef = parentForm ? formToRef.get(parentForm) || null : null;
    const formEntry = formRef ? forms.find((f) => f.ref === formRef) : null;

    if (el.tagName === "button" || (el.tagName === "input" && ["submit", "button", "reset"].includes((el.getAttribute("type") || "text").toLowerCase()))) {
      const ref = assignRef(el);
      const type = (el.getAttribute("type") || (el.tagName === "button" ? "submit" : "button")).toLowerCase();
      const text = el.tagName === "button"
        ? normalizeSpace(el.textContent) || el.getAttribute("aria-label") || el.getAttribute("value") || ""
        : el.getAttribute("value") || el.getAttribute("aria-label") || type;
      buttons.push({
        ref,
        text,
        type,
        name: el.getAttribute("name") || null,
        disabled: el.hasAttribute("disabled"),
        formRef,
      });
      if (formEntry && type === "submit" && !formEntry.submitRef) {
        formEntry.submitRef = ref;
      }
      continue;
    }

    const type = el.tagName === "input" ? (el.getAttribute("type") || "text").toLowerCase() : el.tagName;
    if (type === "hidden") continue;

    const ref = assignRef(el);
    const id = el.id || null;
    const name = el.getAttribute("name") || null;
    const wrappingLabel = findAncestorTag(el, "label");
    const label = (id && labelsById.get(id))
      || el.getAttribute("aria-label")
      || (wrappingLabel ? normalizeSpace(wrappingLabel.textContent) : null);

    let currentValue = inputValues.has(el)
      ? inputValues.get(el)
      : (el.tagName === "textarea" ? el.textContent : (el.getAttribute("value") ?? ""));

    let optionsList = undefined;
    if (el.tagName === "select") {
      optionsList = querySelectorAll(el, "option").map((o) => ({
        value: o.getAttribute("value") ?? normalizeSpace(o.textContent),
        text: normalizeSpace(o.textContent),
        selected: o.hasAttribute("selected"),
      }));
      if (!inputValues.has(el)) {
        const selOpt = optionsList.find((o) => o.selected) || optionsList[0];
        currentValue = selOpt ? selOpt.value : "";
      }
    }

    const inputEntry = {
      ref,
      tag: el.tagName,
      type,
      name,
      id,
      label: label || null,
      placeholder: el.getAttribute("placeholder") || null,
      value: currentValue,
      formRef,
    };
    if (optionsList) inputEntry.options = optionsList;
    inputs.push(inputEntry);
    if (formEntry) formEntry.inputs.push(ref);
  }

  const tables = extractTables(doc);

  const rawText = (querySelector(doc, "body") || doc).visibleText
    .replace(/[ \t]+/g, " ")
    .replace(/\n[ \t]*\n+/g, "\n")
    .trim();
  const text = rawText.length > maxTextLength
    ? `${rawText.slice(0, maxTextLength)}\n...[truncated]`
    : rawText;

  return {
    refMap,
    snapshot: {
      url: baseUrl,
      status: meta.status ?? 200,
      title,
      loadTimeMs: meta.loadTimeMs ?? 0,
      headings,
      links,
      buttons,
      inputs,
      forms,
      tables,
      text,
    },
  };
}
