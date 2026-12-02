// A small stand-in for the Firefox globals VEIL's glue modules use
// (veil-browser/src/glue), so their behaviour runs under `node --test`.
//
// It is not Firefox: it only records what the glue asks for. Each test
// supplies stubs for the Firefox modules it needs (by the name the glue's
// lazy getter uses); VEIL's own modules load from veil-browser/src.
import { registerHooks, createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(here, "../../../veil-browser/src");
const STUBS = path.join(here, "stubs");
const require = createRequire(import.meta.url);

/** moz-src:/// or resource:// URL -> a file VEIL or the stubs provide. */
export function localFile(url) {
  const veil = url.match(/^moz-src:\/\/\/browser\/components\/veil\/([\w.]+)$/);
  if (veil) {
    for (const dir of [SRC, path.join(SRC, "glue")]) {
      const f = path.join(dir, veil[1]);
      if (fs.existsSync(f)) return f;
    }
    throw new Error(`no VEIL module ${veil[1]}`);
  }
  const fixed = {
    "moz-src:///browser/components/urlbar/UrlbarUtils.sys.mjs": "UrlbarUtils.mjs",
    "resource://gre/actors/RemotePageChild.sys.mjs": "RemotePageChild.mjs",
    "resource://gre/modules/Timer.sys.mjs": "Timer.mjs",
  }[url];
  return fixed ? path.join(STUBS, fixed) : null;
}

registerHooks({
  resolve(specifier, context, next) {
    const file = localFile(specifier);
    if (file) return { url: pathToFileURL(file).href, format: "module", shortCircuit: true };
    return next(specifier, context);
  },
});

/** Stubs for lazy getters, by export name. Tests set and clear entries. */
export const stubs = new Map();

class Observers {
  constructor() { this.list = []; }
  addObserver(observer, topic) { this.list.push({ observer, topic }); }
  removeObserver(observer, topic) {
    this.list = this.list.filter(o => !(o.observer === observer && o.topic === topic));
  }
  notifyObservers(subject, topic, data) {
    for (const o of [...this.list]) {
      if (o.topic !== topic) continue;
      if (typeof o.observer === "function") o.observer(subject, topic, data);
      else o.observer.observe(subject, topic, data);
    }
  }
  count(topic) { return this.list.filter(o => o.topic === topic).length; }
}

class Prefs {
  constructor() { this.values = new Map(); this.watchers = []; }
  getBoolPref(name, dflt) {
    if (this.values.has(name)) return this.values.get(name);
    if (dflt === undefined) throw new Error(`NS_ERROR_UNEXPECTED: ${name}`);
    return dflt;
  }
  setBoolPref(name, value) {
    this.values.set(name, value);
    for (const w of [...this.watchers]) if (name.startsWith(w.name)) w.observer.observe(null, "nsPref:changed", name);
  }
  addObserver(name, observer) { this.watchers.push({ name, observer }); }
  removeObserver(name, observer) {
    this.watchers = this.watchers.filter(w => !(w.name === name && w.observer === observer));
  }
}

export const Ci = {
  nsIHttpChannel: "nsIHttpChannel",
  nsIFile: "nsIFile",
  nsIContentPolicy: { TYPE_DOCUMENT: 6, TYPE_SUBDOCUMENT: 7, TYPE_IMAGE: 3, TYPE_SCRIPT: 2 },
};
export const Cr = { NS_BINDING_ABORTED: 0x804b0002, NS_ERROR_BLOCKED_BY_POLICY: 0x805d0003 };

/** chrome:// files the glue reads with a synchronous XMLHttpRequest. */
export const chromeFiles = new Map();

class FakeXHR {
  open(method, url) { this.url = url; }
  overrideMimeType() {}
  send() {
    if (!chromeFiles.has(this.url)) throw new Error(`no chrome file ${this.url}`);
    this.responseText = chromeFiles.get(this.url);
  }
}

/** Fresh Services for a test. */
export function resetServices({ windows = [] } = {}) {
  const services = {
    obs: new Observers(),
    prefs: new Prefs(),
    wm: {
      windows,
      getMostRecentBrowserWindow: () => services.wm.windows.at(-1),
      *getEnumerator() { yield* services.wm.windows; },
    },
    scriptSecurityManager: { getSystemPrincipal: () => ({ system: true }) },
    io: { newURI: spec => ({ spec }) },
    // GreD is Contents/Resources on macOS; tests set dirs to model that.
    dirs: { GreD: "/install", XCurProcD: "/install" },
    dirsvc: { get: key => ({ path: services.dirs[key] ?? "/install" }) },
  };
  globalThis.Services = services;
  return services;
}

globalThis.Ci = Ci;
globalThis.Cr = Cr;
globalThis.XMLHttpRequest = FakeXHR;
globalThis.JSWindowActorParent = class JSWindowActorParent {};
globalThis.ChromeUtils = {
  defineESModuleGetters(target, modules) {
    for (const [name, url] of Object.entries(modules)) {
      Object.defineProperty(target, name, {
        configurable: true,
        enumerable: true,
        get() {
          if (stubs.has(name)) return stubs.get(name);
          const file = localFile(url);
          if (!file) throw new Error(`test needs a stub for ${name} (${url})`);
          return require(file)[name];
        },
      });
    }
  },
};
resetServices();

/** A fake channel for http-on-modify-request. */
export function channel(spec, { type = Ci.nsIContentPolicy.TYPE_DOCUMENT, browser = null } = {}) {
  return {
    URI: { spec },
    cancelled: null,
    loadInfo: {
      externalContentPolicyType: type,
      browsingContext: { top: { embedderElement: browser } },
    },
    QueryInterface() { return this; },
    cancel(status) { this.cancelled = status; },
  };
}

/** A fake browser window with a tab strip and the chip element. */
export function fakeWindow({ chip = true } = {}) {
  const listeners = {};
  const el = chip ? {
    textContent: "Anonymous",
    attrs: new Set(),
    toggleAttribute(name, on) { if (on) this.attrs.add(name); else this.attrs.delete(name); },
  } : null;
  const win = {
    opened: [],
    removed: [],
    document: { getElementById: id => (id === "veil-anonymous-chip" ? el : null) },
    addEventListener(type, fn) { listeners[type] = fn; },
    fire(type) { listeners[type]?.(); },
    chip: el,
    gBrowser: {
      selectedTab: null,
      selectedBrowser: { id: "selected" },
      addTrustedTab(url, opts) { const tab = { url, opts }; win.opened.push(tab); return tab; },
      getTabForBrowser(browser) { return browser ? { browser } : null; },
      removeTab(tab) { win.removed.push(tab); },
    },
  };
  return win;
}
