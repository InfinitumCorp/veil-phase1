// Chrome's internal addresses (VeilChromeAddress), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const { resolve, chromeName, suggestion, run, PAGES } = await import(pathToFileURL(path.join(root, "veil-browser/src/VeilChromeAddress.sys.mjs")).href);

test("well-known Chrome names open VEIL's matching pages", () => {
  assert.deepEqual(resolve("chrome://settings"), { name: "settings", url: "about:preferences" });
  assert.equal(resolve("chrome://settings/privacy").url, "about:preferences#privacy");
  assert.equal(resolve("chrome://settings/clearBrowserData").url, "about:preferences#privacy");
  assert.equal(resolve("chrome://downloads").url, "about:downloads");
  assert.equal(resolve("chrome://extensions").url, "about:addons");
  assert.equal(resolve("chrome://flags").url, "about:config");
  assert.equal(resolve("chrome://version").url, "about:support");
  assert.equal(resolve("chrome://inspect").url, "about:debugging");
  assert.equal(resolve("chrome://newtab").url, "about:newtab");
});

test("Chrome's list and diagnostic pages open the matching about: page", () => {
  for (const [typed, url] of [["chrome://about", "about:about"], ["chrome://chrome-urls", "about:about"],
    ["chrome://policy", "about:policies"], ["chrome://components", "about:addons"],
    ["chrome://credits", "about:license"], ["chrome://gpu", "about:support"]]) {
    assert.equal(resolve(typed).url, url, typed);
  }
});

test("history and bookmarks open the Library, not a page", () => {
  assert.deepEqual(resolve("chrome://history"), { name: "history", url: null, library: "History" });
  assert.deepEqual(resolve("chrome://bookmarks/"), { name: "bookmarks", url: null, library: "UnsortedBookmarks" });
  const opened = [], lib = [];
  run("chrome://history", u => opened.push(u), p => lib.push(p));
  assert.deepEqual(opened, []);
  assert.deepEqual(lib, ["History"]);
});

test("typing is forgiving about case, a slash, a query and spaces", () => {
  assert.equal(resolve("  CHROME://Settings/  ").url, "about:preferences");
  assert.equal(resolve("chrome:settings").url, "about:preferences");
  assert.equal(resolve("chrome://settings?search=x").url, "about:preferences");
  assert.equal(resolve("chrome://settings#privacy").url, "about:preferences");
});

test("passwords, sync, profiles and the Web Store explain and open nothing", () => {
  for (const [typed, word] of [["chrome://password-manager", "logins"], ["chrome://settings/passwords", "logins"],
    ["chrome://sync-internals", "sync"], ["chrome://settings/manageProfile", "profile"], ["chrome://profile-picker", "profile"],
    ["chrome://webstore", "Web Store"]]) {
    const r = resolve(typed);
    assert.equal(r.url, null, typed);
    assert.ok(!r.library);
    assert.match(r.note, new RegExp(word), typed);
    const opened = [];
    run(typed, u => opened.push(u), () => opened.push("lib"));
    assert.deepEqual(opened, [], typed);
  }
});

test("the browser's own chrome:// resources and unknown names are left alone", () => {
  for (const s of ["chrome://browser/content/browser.xhtml", "chrome://global/content/aboutAbout.html",
    "chrome://browser/skin/x.png", "chrome://settings/../browser", "chrome://nonsense", "chrome://", "chrome://settings/a/b/c",
    "https://chrome.example/settings", "chrome://settings.evil", "javascript:chrome://settings", "chrome://settings chrome://flags", "", null, undefined, 5]) {
    assert.equal(resolve(s), null, String(s));
  }
  assert.equal(chromeName("chrome://browser/content/browser.xhtml"), null);
});

test("every mapped target is an about: page or a Library pane, never a web address", () => {
  for (const [k, v] of Object.entries(PAGES)) {
    assert.ok(v === null || v.startsWith("about:") || v.startsWith("library:"), `${k} -> ${v}`);
  }
});

test("the row never goes to the search engine or history", () => {
  const s = suggestion("chrome://settings");
  assert.equal(s.sendToSearchEngine, false);
  assert.equal(s.recordInHistory, false);
  assert.equal(suggestion("settings"), null);
});
