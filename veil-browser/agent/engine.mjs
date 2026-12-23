// Ephemeral multi-tab headless browser engine for VEIL://Browser Agent MCP mode.
// Zero disk persistence: tabs, DOM trees, history, and cookies live strictly in RAM
// and are wiped on closeSession().

import {
  EphemeralCookieJar,
  DEFAULT_TOR_PROXY,
  fetchWithPrivacy,
} from "./privacy.mjs";
import {
  buildSnapshot,
  extractTables,
  findAncestorTag,
  normalizeSpace,
  parseHtml,
  querySelector,
  querySelectorAll,
} from "./dom.mjs";
import { evalInSandbox } from "./sandbox.mjs";

export class VeilAgentBrowser {
  #tabs = new Map();
  #activeTabId = null;
  #tabSeq = 1;
  #cookieJar = new EphemeralCookieJar();
  #options;

  constructor(options = {}) {
    const envLoopback = process.env.VEIL_AGENT_ALLOW_LOOPBACK === "1" || process.env.VEIL_AGENT_ALLOW_LOOPBACK === "true";
    const envTor = process.env.VEIL_TOR === "1" || process.env.VEIL_TOR === "true";
    const proxy = options.proxy
      || process.env.VEIL_PROXY
      || (options.tor || envTor ? DEFAULT_TOR_PROXY : null);

    this.#options = {
      proxy,
      timeoutMs: options.timeoutMs ?? 15000,
      maxRedirects: options.maxRedirects ?? 10,
      maxBytes: options.maxBytes ?? 5 * 1024 * 1024,
      stripTrackingParams: options.stripTrackingParams !== false,
      ssrfPolicy: {
        allowLoopback: Boolean(options.allowLoopback || envLoopback),
        allowPrivateNetworks: Boolean(options.allowPrivateNetworks),
        allowMetadata: Boolean(options.allowMetadata),
      },
    };
  }

  get cookieCount() {
    return this.#cookieJar.size();
  }

  #ensureTab(tabId) {
    if (tabId) {
      const existing = this.#tabs.get(tabId);
      if (!existing) throw new Error(`Unknown tab "${tabId}"`);
      this.#activeTabId = tabId;
      return existing;
    }
    if (this.#activeTabId && this.#tabs.has(this.#activeTabId)) {
      return this.#tabs.get(this.#activeTabId);
    }
    return this.#createTab();
  }

  #createTab() {
    const id = `tab-${this.#tabSeq++}`;
    const tab = {
      id,
      history: [],
      historyIndex: -1,
      doc: null,
      refMap: new Map(),
      inputValues: new Map(),
      snapshot: null,
    };
    this.#tabs.set(id, tab);
    this.#activeTabId = id;
    return tab;
  }

  #loadEntryIntoTab(tab, entry, pushHistory = true) {
    const doc = parseHtml(entry.html);
    const inputValues = new Map();
    const { refMap, snapshot } = buildSnapshot(doc, {
      url: entry.url,
      status: entry.status,
      loadTimeMs: entry.loadTimeMs,
    }, inputValues);

    if (pushHistory) {
      if (tab.historyIndex < tab.history.length - 1) {
        tab.history = tab.history.slice(0, tab.historyIndex + 1);
      }
      tab.history.push(entry);
      tab.historyIndex = tab.history.length - 1;
    }

    tab.doc = doc;
    tab.refMap = refMap;
    tab.inputValues = inputValues;
    tab.snapshot = snapshot;
    return snapshot;
  }

  #refreshSnapshot(tab, options = {}) {
    if (!tab.doc || tab.historyIndex < 0) {
      throw new Error("No page loaded in this tab; call browser_navigate first");
    }
    const entry = tab.history[tab.historyIndex];
    const { refMap, snapshot } = buildSnapshot(tab.doc, {
      url: entry.url,
      status: entry.status,
      loadTimeMs: entry.loadTimeMs,
    }, tab.inputValues, options);
    tab.refMap = refMap;
    tab.snapshot = snapshot;
    return snapshot;
  }

  #resolveElement(tab, { ref, selector }) {
    if (!tab.doc) throw new Error("No page loaded in this tab; call browser_navigate first");
    if (ref) {
      const node = tab.refMap.get(ref);
      if (!node) throw new Error(`Element ref "${ref}" not found on current page`);
      return node;
    }
    if (selector) {
      const node = querySelector(tab.doc, selector);
      if (!node) throw new Error(`No element matched selector "${selector}"`);
      return node;
    }
    throw new Error("Provide either 'ref' or 'selector'");
  }

  async navigate({ url, tabId, method = "GET", body = null, headers = {}, timeoutMs } = {}) {
    if (!url || typeof url !== "string") {
      throw new Error("browser_navigate requires a 'url' string");
    }
    const tab = this.#ensureTab(tabId);
    const res = await fetchWithPrivacy(url, {
      method,
      body,
      headers,
      cookieJar: this.#cookieJar,
      timeoutMs: timeoutMs ?? this.#options.timeoutMs,
      maxRedirects: this.#options.maxRedirects,
      maxBytes: this.#options.maxBytes,
      proxy: this.#options.proxy,
      ssrfPolicy: this.#options.ssrfPolicy,
      stripTrackingParams: this.#options.stripTrackingParams,
    });

    const snapshot = this.#loadEntryIntoTab(tab, {
      url: res.url,
      status: res.status,
      headers: res.headers,
      html: res.body,
      loadTimeMs: res.loadTimeMs,
      redirects: res.redirects,
    }, true);

    return {
      tabId: tab.id,
      url: snapshot.url,
      status: snapshot.status,
      title: snapshot.title,
      loadTimeMs: snapshot.loadTimeMs,
      redirects: res.redirects,
      counts: {
        headings: snapshot.headings.length,
        links: snapshot.links.length,
        buttons: snapshot.buttons.length,
        inputs: snapshot.inputs.length,
        forms: snapshot.forms.length,
        tables: snapshot.tables.length,
      },
    };
  }

  snapshot({ tabId, maxTextLength = 8000 } = {}) {
    const tab = this.#ensureTab(tabId);
    const snap = this.#refreshSnapshot(tab, { maxTextLength });
    return {
      tabId: tab.id,
      ...snap,
    };
  }

  fill({ ref, selector, value, append = false, tabId } = {}) {
    const tab = this.#ensureTab(tabId);
    const node = this.#resolveElement(tab, { ref, selector });
    if (!["input", "textarea", "select"].includes(node.tagName)) {
      throw new Error(`Element <${node.tagName}> is not a fillable form field`);
    }
    const prev = tab.inputValues.has(node)
      ? tab.inputValues.get(node)
      : (node.tagName === "textarea" ? node.textContent : (node.getAttribute("value") ?? ""));
    const nextVal = append ? `${prev}${value ?? ""}` : String(value ?? "");
    tab.inputValues.set(node, nextVal);
    if (node.tagName === "input") {
      node.setAttribute("value", nextVal);
    }
    const snap = this.#refreshSnapshot(tab);
    return {
      tabId: tab.id,
      filled: true,
      tag: node.tagName,
      name: node.getAttribute("name") || null,
      value: nextVal,
      url: snap.url,
    };
  }

  async click({ ref, selector, tabId } = {}) {
    const tab = this.#ensureTab(tabId);
    const node = this.#resolveElement(tab, { ref, selector });
    const currentUrl = tab.history[tab.historyIndex].url;

    // 1. Anchor or descendant of anchor
    const anchor = node.tagName === "a" ? node : findAncestorTag(node, "a");
    if (anchor && anchor.getAttribute("href")) {
      const targetUrl = new URL(anchor.getAttribute("href"), currentUrl).toString();
      const nav = await this.navigate({ url: targetUrl, tabId: tab.id });
      return { action: "navigate", ...nav };
    }

    // 2. Checkbox or radio toggle
    if (node.tagName === "input") {
      const inputType = (node.getAttribute("type") || "text").toLowerCase();
      if (inputType === "checkbox" || inputType === "radio") {
        if (node.hasAttribute("checked")) delete node.attrs.checked;
        else node.setAttribute("checked", "");
        this.#refreshSnapshot(tab);
        return {
          tabId: tab.id,
          action: "toggle",
          checked: node.hasAttribute("checked"),
          name: node.getAttribute("name") || null,
        };
      }
    }

    // 3. Submit button or element inside a form
    const form = node.tagName === "form" ? node : findAncestorTag(node, "form");
    if (form) {
      const rawAction = form.getAttribute("action") || currentUrl;
      const actionUrl = new URL(rawAction, currentUrl);
      const method = (form.getAttribute("method") || "GET").toUpperCase();
      const params = new URLSearchParams();

      for (const field of querySelectorAll(form, "input, textarea, select")) {
        const name = field.getAttribute("name");
        if (!name || field.hasAttribute("disabled")) continue;
        const type = field.tagName === "input" ? (field.getAttribute("type") || "text").toLowerCase() : field.tagName;
        if (type === "submit" || type === "button" || type === "reset") continue;
        if ((type === "checkbox" || type === "radio") && !field.hasAttribute("checked")) continue;

        let val;
        if (tab.inputValues.has(field)) {
          val = tab.inputValues.get(field);
        } else if (field.tagName === "textarea") {
          val = field.textContent;
        } else if (field.tagName === "select") {
          const opts = querySelectorAll(field, "option");
          const chosen = opts.find((o) => o.hasAttribute("selected")) || opts[0];
          val = chosen ? (chosen.getAttribute("value") ?? normalizeSpace(chosen.textContent)) : "";
        } else {
          val = field.getAttribute("value") ?? "";
        }
        params.append(name, String(val));
      }

      // Include clicked submit button's name/value if present
      const btnName = node.getAttribute("name");
      if (btnName) {
        params.append(btnName, node.getAttribute("value") ?? "");
      }

      if (method === "POST") {
        const nav = await this.navigate({
          url: actionUrl.toString(),
          tabId: tab.id,
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded" },
          body: params.toString(),
        });
        return { action: "submit", method: "POST", ...nav };
      } else {
        for (const [k, v] of params.entries()) actionUrl.searchParams.set(k, v);
        const nav = await this.navigate({
          url: actionUrl.toString(),
          tabId: tab.id,
          method: "GET",
        });
        return { action: "submit", method: "GET", ...nav };
      }
    }

    throw new Error(`Element <${node.tagName}> is not clickable (no link href or enclosing form)`);
  }

  #extractFromDoc(doc, url, { selector, fields, tableIndex }) {
    const extractFieldValue = (scope, spec) => {
      const sel = typeof spec === "string" ? spec : spec?.selector;
      const attr = typeof spec === "object" && spec ? spec.attr : null;
      const all = typeof spec === "object" && spec ? Boolean(spec.all) : false;
      if (!sel) return null;
      if (all) {
        return querySelectorAll(scope, sel).map((el) =>
          attr ? el.getAttribute(attr) : normalizeSpace(el.textContent)
        );
      }
      const el = querySelector(scope, sel);
      if (!el) return null;
      return attr ? el.getAttribute(attr) : normalizeSpace(el.textContent);
    };

    if (fields && typeof fields === "object" && Object.keys(fields).length > 0) {
      if (selector) {
        const items = querySelectorAll(doc, selector).map((scope) => {
          const row = {};
          for (const [key, spec] of Object.entries(fields)) {
            row[key] = extractFieldValue(scope, spec);
          }
          return row;
        });
        return { url, count: items.length, items };
      }
      const record = {};
      for (const [key, spec] of Object.entries(fields)) {
        record[key] = extractFieldValue(doc, spec);
      }
      return { url, record };
    }

    if (selector) {
      const matches = querySelectorAll(doc, selector).map((el) => ({
        tag: el.tagName,
        text: normalizeSpace(el.textContent),
        attrs: { ...el.attrs },
      }));
      return { url, count: matches.length, matches };
    }

    const tables = extractTables(doc);
    if (typeof tableIndex === "number") {
      return { url, table: tables[tableIndex] || null, totalTables: tables.length };
    }
    return { url, tables };
  }

  async extract({ tabId, url, urls, selector, fields, tableIndex } = {}) {
    // Multi-site batch extraction -> unified comparison table
    if (Array.isArray(urls) && urls.length > 0) {
      const rows = await Promise.all(
        urls.map(async (entry) => {
          const targetUrl = typeof entry === "string" ? entry : entry.url;
          const label = typeof entry === "object" && entry.label ? entry.label : targetUrl;
          const res = await fetchWithPrivacy(targetUrl, {
            cookieJar: this.#cookieJar,
            timeoutMs: this.#options.timeoutMs,
            maxRedirects: this.#options.maxRedirects,
            maxBytes: this.#options.maxBytes,
            proxy: this.#options.proxy,
            ssrfPolicy: this.#options.ssrfPolicy,
            stripTrackingParams: this.#options.stripTrackingParams,
          });
          const doc = parseHtml(res.body);
          const extracted = this.#extractFromDoc(doc, res.url, { selector, fields, tableIndex });
          return {
            source: label,
            url: res.url,
            status: res.status,
            loadTimeMs: res.loadTimeMs,
            ...(extracted.record ? extracted.record : extracted),
          };
        })
      );

      const columns = fields && typeof fields === "object"
        ? ["source", "url", ...Object.keys(fields)]
        : ["source", "url", "status", "loadTimeMs"];

      return {
        mode: "comparison",
        columns,
        count: rows.length,
        rows,
      };
    }

    if (url) {
      await this.navigate({ url, tabId });
    }
    const tab = this.#ensureTab(tabId);
    if (!tab.doc || tab.historyIndex < 0) {
      throw new Error("No page loaded in this tab; pass 'url'/'urls' or call browser_navigate first");
    }
    const entry = tab.history[tab.historyIndex];
    return {
      tabId: tab.id,
      ...this.#extractFromDoc(tab.doc, entry.url, { selector, fields, tableIndex }),
    };
  }

  eval({ script, tabId, timeoutMs = 1000 } = {}) {
    const tab = this.#ensureTab(tabId);
    if (!tab.doc) throw new Error("No page loaded in this tab; call browser_navigate first");
    const snap = this.#refreshSnapshot(tab);
    const result = evalInSandbox(tab.doc, snap, script, { timeoutMs });
    return {
      tabId: tab.id,
      url: snap.url,
      result,
    };
  }

  back({ tabId } = {}) {
    const tab = this.#ensureTab(tabId);
    if (tab.historyIndex <= 0) {
      throw new Error("No previous page in tab history");
    }
    tab.historyIndex -= 1;
    const entry = tab.history[tab.historyIndex];
    const snap = this.#loadEntryIntoTab(tab, entry, false);
    return {
      tabId: tab.id,
      url: snap.url,
      status: snap.status,
      title: snap.title,
      historyIndex: tab.historyIndex,
      historyLength: tab.history.length,
    };
  }

  async tabs({ action = "list", tabId, url } = {}) {
    if (action === "new") {
      const tab = this.#createTab();
      if (url) {
        const nav = await this.navigate({ url, tabId: tab.id });
        return { action: "new", ...nav };
      }
      return { action: "new", tabId: tab.id, activeTabId: this.#activeTabId };
    }
    if (action === "switch") {
      if (!tabId || !this.#tabs.has(tabId)) {
        throw new Error(`Unknown tab "${tabId}"`);
      }
      this.#activeTabId = tabId;
      const tab = this.#tabs.get(tabId);
      return {
        action: "switch",
        activeTabId: this.#activeTabId,
        url: tab.snapshot?.url || null,
        title: tab.snapshot?.title || null,
      };
    }
    if (action === "close") {
      const target = tabId || this.#activeTabId;
      if (!target || !this.#tabs.has(target)) {
        throw new Error(`Unknown tab "${target}"`);
      }
      this.#tabs.delete(target);
      if (this.#activeTabId === target) {
        const remaining = [...this.#tabs.keys()];
        this.#activeTabId = remaining.length > 0 ? remaining[remaining.length - 1] : null;
      }
      return { action: "close", closedTabId: target, activeTabId: this.#activeTabId };
    }

    const list = [...this.#tabs.values()].map((t) => ({
      tabId: t.id,
      active: t.id === this.#activeTabId,
      url: t.snapshot?.url || null,
      title: t.snapshot?.title || null,
      historyLength: t.history.length,
    }));
    return { activeTabId: this.#activeTabId, tabs: list };
  }

  closeSession() {
    const closedTabs = this.#tabs.size;
    const clearedCookies = this.#cookieJar.size();
    this.#tabs.clear();
    this.#activeTabId = null;
    this.#cookieJar.clear();
    return {
      closed: true,
      closedTabs,
      clearedCookies,
      ephemeral: true,
    };
  }
}
