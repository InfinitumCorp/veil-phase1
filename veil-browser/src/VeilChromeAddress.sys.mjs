/* Chrome's internal addresses in VEIL's address bar (patch 0011).
 *
 * People coming from Chrome type chrome://settings, chrome://history and so
 * on. In this browser chrome:// is the address of the browser's own files and
 * those names do not exist, so the page would fail. This module maps the
 * well-known Chrome names to the page that does the same job here.
 *
 * Rules:
 *  - Only the exact names below are mapped (an allowlist). Every other
 *    chrome:// address, including all of the browser's own resources
 *    (chrome://browser/..., chrome://global/...), is left alone.
 *  - Chrome pages with no honest counterpart are not faked. "passwords" is
 *    mapped to nothing on purpose: VEIL does not save logins, because a
 *    stored login would link browsing sessions that New Identity must keep
 *    apart. Typing chrome://password-manager shows VEIL's explanation, not a
 *    password list. Sync, profiles and the Web Store are the same case.
 *  - Mapping is done in the browser. The typed text is never sent to the
 *    search engine and is not added to history.
 *
 * Plain JavaScript, run by `node --test`. VeilChromeUrlbarProvider (glue)
 * calls resolve() while typing and run() on Enter.
 */

/**
 * Chrome name -> VEIL address. "library:<pane>" opens the Library window on
 * that pane (Firefox has no history or bookmarks page). null means "explain,
 * don't open".
 */
export const PAGES = Object.freeze({
  settings: "about:preferences",
  "settings/privacy": "about:preferences#privacy",
  "settings/security": "about:preferences#privacy",
  "settings/search": "about:preferences#search",
  "settings/searchengines": "about:preferences#search",
  "settings/content": "about:preferences#privacy",
  "settings/cookies": "about:preferences#privacy",
  "settings/clearbrowserdata": "about:preferences#privacy",
  "settings/downloads": "about:preferences#general",
  "settings/languages": "about:preferences#general",
  "settings/appearance": "about:preferences#general",
  "settings/onstartup": "about:preferences#home",
  "settings/help": "about:preferences#general",
  history: "library:History",
  downloads: "about:downloads",
  bookmarks: "library:UnsortedBookmarks",
  extensions: "about:addons",
  "extensions/shortcuts": "about:addons",
  flags: "about:config",
  version: "about:support",
  "management": "about:policies",
  inspect: "about:debugging",
  newtab: "about:newtab",
  "new-tab-page": "about:newtab",
  "tab-search": "about:newtab",
  "process-internals": "about:processes",
  memory: "about:memory",
  "memory-internals": "about:memory",
  "net-export": "about:networking",
  "net-internals": "about:networking",
  "dns": "about:networking#dns",
  "serviceworker-internals": "about:serviceworkers",
  about: "about:about",
  "chrome-urls": "about:about",
  "about-urls": "about:about",
  policy: "about:policies",
  plugins: "about:addons",
  components: "about:addons",
  credits: "about:license",
  terms: "about:license",
  gpu: "about:support",
  accessibility: "about:preferences#general",
  "sync-internals": null,
  "password-manager": null,
  passwords: null,
  "settings/passwords": null,
  "settings/syncSetup": null,
  "settings/people": null,
  "settings/manageprofile": null,
  "profile-picker": null,
  "webstore": null,
});

/** What each unmapped name says; kept short and true. */
export const EXPLAIN = Object.freeze({
  passwords: "VEIL does not save logins. A saved login would link visits that New Identity keeps apart.",
  sync: "VEIL has no browser sync. Your account is Cumulus://ID; nothing about your browsing is synced.",
  profiles: "VEIL has one profile. New Identity gives you a clean one at any time.",
  webstore: "Extensions come from VEIL's own list (about:addons), not the Chrome Web Store.",
});

const GROUP = {
  "sync-internals": "sync",
  "settings/syncsetup": "sync",
  "settings/people": "sync",
  "settings/manageprofile": "profiles",
  "profile-picker": "profiles",
  webstore: "webstore",
  "password-manager": "passwords",
  passwords: "passwords",
  "settings/passwords": "passwords",
};

const KEYS = new Map(Object.entries(PAGES).map(([k, v]) => [k.toLowerCase(), v]));

/**
 * Normalise what was typed to a Chrome page name, or null.
 * Accepts chrome://name[/sub], chrome:name, case-insensitive, one optional
 * trailing slash, and ignores a query or fragment. Anything else is null.
 */
export function chromeName(input) {
  if (typeof input !== "string") return null;
  const m = /^\s*chrome:(?:\/\/)?([A-Za-z0-9][A-Za-z0-9\-/]{0,60}?)\/?\s*(?:[?#][^\s]*)?\s*$/i.exec(input);
  if (!m) return null;
  return m[1].toLowerCase();
}

/**
 * Resolve typed text. Returns
 *   { name, url }              open `url` in the current tab
 *   { name, url: null, library } open the Library window on that pane
 *   { name, url: null, note }  explain `note`, open nothing
 * or null when the text is not a mapped Chrome address.
 */
export function resolve(input) {
  const name = chromeName(input);
  if (!name || !KEYS.has(name)) return null;
  const url = KEYS.get(name);
  if (url?.startsWith("library:")) return { name, url: null, library: url.slice(8) };
  if (url) return { name, url };
  const group = GROUP[name];
  return { name, url: null, note: EXPLAIN[group] };
}

/** The address-bar row for the text, or null. */
export function suggestion(input) {
  const r = resolve(input);
  if (!r) return null;
  const label = r.url ? `Open ${r.url}` : r.library ? `Open ${r.library === "History" ? "History" : "Bookmarks"}` : r.note;
  return { ...r, label, recordInHistory: false, sendToSearchEngine: false };
}

/**
 * Run it. `open(url)` opens a page in the current tab, `showLibrary(pane)`
 * opens the Library. Returns the result or null.
 */
export function run(input, open, showLibrary) {
  const r = resolve(input);
  if (r?.url) open(r.url);
  else if (r?.library) showLibrary?.(r.library);
  return r;
}
