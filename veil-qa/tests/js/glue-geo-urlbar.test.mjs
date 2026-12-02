// VeilGeoNavigation (patch 0008) and VeilUrlbarProvider (patch 0006),
// run under Node (see _firefox.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { stubs, chromeFiles, resetServices, channel, Ci, Cr } from "./_firefox.mjs";

const PREF = "veil.geosite.extraBlocking";
const HASH = "a".repeat(64);
chromeFiles.set("chrome://browser/content/veil/geo/geo-lock.json",
  JSON.stringify({ version: 1, datasets: [{ id: "geosite", sha256: HASH }] }));

let made = null;
class FakeBlocker {
  constructor(deps) { this.deps = deps; this.refreshes = 0; this.resets = 0; made = this; }
  refresh() { this.refreshes++; }
  reset() { this.resets++; }
  get status() { return "on"; }
  check(spec, { topLevel }) { return { block: topLevel && new URL(spec).hostname === "ads.example" }; }
}
stubs.set("GeoBlocker", FakeBlocker);

const { VeilGeoNavigation } = await import("moz-src:///browser/components/veil/VeilGeoNavigation.sys.mjs");

test("geo blocking is off and inert until started", () => {
  resetServices();
  assert.equal(VeilGeoNavigation.status, "off");
});

test("geo blocking reads the pinned hash and the pref, and cancels only top-level ad navigations", () => {
  const services = resetServices();
  VeilGeoNavigation.init();
  VeilGeoNavigation.init();                      // a second init is a no-op
  assert.equal(services.obs.count("http-on-modify-request"), 1);
  assert.equal(made.deps.expectedSha256, HASH);
  assert.equal(made.deps.readPref(), false, "off by default");
  services.prefs.setBoolPref(PREF, true);
  assert.equal(made.deps.readPref(), true);
  assert.equal(made.refreshes, 2, "startup, then the pref change");

  const top = channel("https://ads.example/x");
  const sub = channel("https://ads.example/pixel.gif", { type: Ci.nsIContentPolicy.TYPE_IMAGE });
  const frame = channel("https://ads.example/frame", { type: Ci.nsIContentPolicy.TYPE_SUBDOCUMENT });
  const other = channel("https://news.example/");
  for (const ch of [top, sub, frame, other]) services.obs.notifyObservers(ch, "http-on-modify-request");
  assert.equal(top.cancelled, Cr.NS_ERROR_BLOCKED_BY_POLICY);
  assert.equal(sub.cancelled, null, "subresources are never touched");
  assert.equal(frame.cancelled, null, "frames are never touched");
  assert.equal(other.cancelled, null);

  const statuses = [];
  services.obs.addObserver((s, t, data) => statuses.push(data), "veil-geo-block-status");
  made.deps.onStatus("unavailable", "geosite list not found");
  made.deps.onStatus("on");
  assert.deepEqual(statuses, ["unavailable: geosite list not found", "on"]);

  VeilGeoNavigation.uninit();
  assert.equal(made.resets, 1);
  assert.equal(services.obs.count("http-on-modify-request"), 0);
  assert.equal(services.prefs.watchers.length, 0);
  const after = channel("https://ads.example/x");
  services.obs.notifyObservers(after, "http-on-modify-request");
  assert.equal(after.cancelled, null);
});

test("non-http channels are ignored", () => {
  const services = resetServices();
  VeilGeoNavigation.init();
  const ch = channel("https://ads.example/");
  ch.QueryInterface = () => { throw new Error("NS_NOINTERFACE"); };
  services.obs.notifyObservers(ch, "http-on-modify-request");
  assert.equal(ch.cancelled, null);
  VeilGeoNavigation.uninit();
});

test("the list shipped in GreD is found on macOS, where it is not beside the binary", async () => {
  const services = resetServices();
  // Contents/Resources (GreD) holds veil-geo; Contents/MacOS is the binary's folder.
  services.dirs = { GreD: "/VEIL.app/Contents/Resources", XCurProcD: "/VEIL.app/Contents/MacOS" };
  const files = new Map([["/VEIL.app/Contents/Resources/veil-geo/geosite.dat", new Uint8Array([1, 2, 3])]]);
  const tried = [];
  globalThis.PathUtils = { profileDir: "/profile", join: (...parts) => parts.join("/") };
  globalThis.IOUtils = {
    async stat(path) {
      tried.push(path);
      if (!files.has(path)) throw new Error("NotFoundError");
      return { type: "regular", size: files.get(path).length };
    },
    async read(path) { return files.get(path); },
  };
  try {
    VeilGeoNavigation.init();
    assert.deepEqual(await made.deps.readList(), new Uint8Array([1, 2, 3]));
    assert.deepEqual(tried, ["/profile/veil-geo/geosite.dat", "/VEIL.app/Contents/Resources/veil-geo/geosite.dat"]);

    files.set("/profile/veil-geo/geosite.dat", new Uint8Array([9]));
    assert.deepEqual(await made.deps.readList(), new Uint8Array([9]), "a list in the profile wins");

    files.clear();
    tried.length = 0;
    assert.equal(await made.deps.readList(), null);
    assert.deepEqual(tried, ["/profile/veil-geo/geosite.dat", "/VEIL.app/Contents/Resources/veil-geo/geosite.dat",
      "/VEIL.app/Contents/MacOS/veil-geo/geosite.dat"]);
  } finally {
    VeilGeoNavigation.uninit();
    delete globalThis.PathUtils;
    delete globalThis.IOUtils;
  }
});

// ---------------------------------------------------------------- urlbar

const REGISTRY = {
  apps: [
    { id: "scalvs", name: "SCALVS.ai™", url: "https://scalvs.example/", panel: true },
    { id: "cndctr", name: "/CNDCTR/™", url: "https://cndctr.example/", panel: true },
  ],
};
const prompts = [];
stubs.set("VeilBrowser", {
  registry: REGISTRY,
  appPanelFor: win => ({ openWithPrompt: (id, prompt) => prompts.push([win, id, prompt]) }),
});
stubs.set("UrlbarResult", class { constructor(o) { Object.assign(this, o); } });

const { VeilUrlbarProvider } = await import("moz-src:///browser/components/veil/VeilUrlbarProvider.sys.mjs");
const ctx = (searchString, sapName = "urlbar") => ({ searchString, sapName });

test("a command outranks every other provider; anything else leaves the address bar alone", async () => {
  const p = new VeilUrlbarProvider();
  assert.equal(p.getPriority(ctx("@scalvs what is tor")), 100);
  assert.equal(await p.isActive(ctx("@conductor every day at 9")), true);
  for (const s of ["scalvs", "what is @scalvs", "@unknown hi", "https://example.com", ""]) {
    assert.equal(p.getPriority(ctx(s)), 0, s);
    assert.equal(await p.isActive(ctx(s)), false, s);
  }
});

test("commands work only in the address bar, not the search bar or other inputs", async () => {
  const p = new VeilUrlbarProvider();
  assert.equal(await p.isActive(ctx("@scalvs hi", "searchbar")), false);
  assert.equal(await p.isActive(ctx("@scalvs hi", undefined)), true);
});

test("the row is a heuristic local result labelled with the app and request", async () => {
  const p = new VeilUrlbarProvider();
  const rows = [];
  await p.startQuery(ctx("@scalvs   what is tor"), (prov, r) => rows.push(r));
  assert.equal(rows.length, 1);
  const [r] = rows;
  assert.equal(r.heuristic, true);
  assert.deepEqual(r.payload, {
    dynamicType: "veilAppCommand", appId: "scalvs", label: "Ask SCALVS.ai™: what is tor", input: "@scalvs   what is tor",
  });
  const view = p.getViewUpdate(r);
  assert.equal(view.icon.attributes.src, "chrome://browser/content/veil/icons/scalvs.svg");
  assert.equal(view.label.textContent, "Ask SCALVS.ai™: what is tor");
});

test("Enter opens the side panel with the request, and the address bar is reverted", () => {
  const p = new VeilUrlbarProvider();
  const win = { id: "w" };
  const done = [];
  const controller = { browserWindow: win, view: { close: () => done.push("close") }, input: { handleRevert: () => done.push("revert") } };
  p.onEngagement(ctx("@cndctr x"), controller, { result: { providerName: "VeilAppCommands", payload: { input: "@cndctr every weekday at 9" } } });
  assert.deepEqual(prompts, [[win, "cndctr", "every weekday at 9"]]);
  assert.deepEqual(done, ["close", "revert"]);
  p.onEngagement(ctx("x"), controller, { result: { providerName: "HeuristicFallback", payload: {} } });
  assert.equal(prompts.length, 1, "other providers' rows are not ours to run");
});
