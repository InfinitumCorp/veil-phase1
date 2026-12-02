// Runs VEIL's Tor Browser glue (veil-browser/src/glue) under Node with
// stand-ins for the Firefox globals (see _firefox.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { stubs, chromeFiles, resetServices, channel, fakeWindow, Ci, Cr } from "./_firefox.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const REGISTRY = fs.readFileSync(path.join(here, "../../../veil-chrome/registry/registry.json"), "utf-8");
chromeFiles.set("chrome://browser/content/veil/generated/registry.json", REGISTRY);

const { VeilSignIn } = await import("moz-src:///browser/components/veil/VeilSignIn.sys.mjs");
const { VeilBrowser } = await import("moz-src:///browser/components/veil/VeilBrowser.sys.mjs");

/** Stubs for the modules VeilBrowser starts, recording what it asked. */
function startStubs() {
  const calls = [];
  stubs.set("VeilAnonymityGuard", { init: () => calls.push("guard") });
  stubs.set("VeilVpn", { init: () => calls.push("vpn"), onNewIdentity: () => calls.push("vpn-new-identity") });
  stubs.set("VeilGeoNavigation", { init: () => calls.push("geo") });
  const panels = [];
  stubs.set("createSidePanel", (win, handlers) => {
    const panel = { handlers, shown: [], show(a) { this.shown.push(a); }, hide() {}, setWidth() {} };
    panels.push(panel);
    return panel;
  });
  return { calls, panels };
}

function bootBrowser() {
  const win = fakeWindow();
  const services = resetServices({ windows: [win] });
  const started = startStubs();
  VeilSignIn.setAccount({ signedIn: false });
  VeilBrowser.init();
  VeilBrowser.onWindowLoaded(win);
  return { win, services, ...started };
}

test("init starts the anonymity guard first, then the VPN and geo blocking", () => {
  const { calls, services } = bootBrowser();
  assert.deepEqual(calls, ["guard", "vpn", "geo"]);
  assert.equal(services.obs.count("http-on-modify-request"), 1);
  assert.equal(services.obs.count("new-identity-requested"), 1);
  assert.ok(VeilBrowser.registry.apps.some(a => a.id === "scalvs"));
});

test("the address bar chip follows sign-in, sign-out and New Identity", () => {
  const { win } = bootBrowser();
  assert.equal(win.chip.textContent, "Anonymous");
  VeilSignIn.setAccount({ signedIn: true, name: "Ada" });
  assert.equal(win.chip.textContent, "Signed in");
  assert.ok(win.chip.attrs.has("signed-in"));
  VeilSignIn.setAccount({ signedIn: false });
  assert.equal(win.chip.textContent, "Anonymous");
  assert.ok(!win.chip.attrs.has("signed-in"));
  VeilSignIn.setAccount({ signedIn: true, name: "Ada" });
  VeilBrowser.onNewIdentity();
  assert.equal(win.chip.textContent, "Anonymous");
});

test("a closed window stops following sign-in", () => {
  const { win } = bootBrowser();
  win.fire("unload");
  VeilSignIn.setAccount({ signedIn: true, name: "Ada" });
  assert.equal(win.chip.textContent, "Anonymous");
  VeilSignIn.setAccount({ signedIn: false });
});

test("the Cumulus://ID redirect is cancelled before it is sent and its tab closed", async () => {
  const { win, services } = bootBrowser();
  const cid = VeilBrowser.cumulusId();
  assert.ok(cid.enabled, "the bundled registry configures Cumulus://ID");
  const seen = [];
  cid.handleRedirect = async address => { seen.push(address); return { signedIn: true, name: "Ada" }; };
  const browser = { id: "sign-in tab", ownerGlobal: win };
  const redirect = channel(`${JSON.parse(REGISTRY).signin.cid.redirect_uri}?code=c&state=s`, { browser });
  services.obs.notifyObservers(redirect, "http-on-modify-request");
  assert.equal(redirect.cancelled, Cr.NS_BINDING_ABORTED);
  assert.deepEqual(win.removed, [{ browser }]);
  await new Promise(r => setImmediate(r));
  assert.deepEqual(seen, [redirect.URI.spec]);
  assert.equal(win.chip.textContent, "Signed in");
  VeilBrowser.onNewIdentity();
});

test("other requests, including look-alike redirect addresses, pass untouched", () => {
  const { services, win } = bootBrowser();
  const redirectUri = JSON.parse(REGISTRY).signin.cid.redirect_uri;
  for (const spec of ["https://example.com/", `${redirectUri}.evil.example/`, redirectUri.replace("https:", "http:")]) {
    const ch = channel(spec, { browser: { ownerGlobal: win } });
    services.obs.notifyObservers(ch, "http-on-modify-request");
    assert.equal(ch.cancelled, null, spec);
  }
  assert.deepEqual(win.removed, []);
});

test("a failed sign-in is announced and leaves the user signed out", async () => {
  const { services } = bootBrowser();
  const cid = VeilBrowser.cumulusId();
  cid.handleRedirect = async () => { throw new Error("state does not match"); };
  const failures = [];
  services.obs.addObserver((s, t, data) => failures.push(data), "veil-sign-in-failed");
  services.obs.notifyObservers(channel(`${cid.config.redirect_uri}?code=c&state=x`), "http-on-modify-request");
  await new Promise(r => setImmediate(r));
  assert.deepEqual(failures, ["state does not match"]);
  assert.equal(VeilSignIn.account().signedIn, false);
});

test("New Identity reaches the panels, sign-in and the VPN", () => {
  const { calls, services, win } = bootBrowser();
  const panel = VeilBrowser.appPanelFor(win);
  panel.toggle("scalvs");
  assert.equal(panel.openId, "scalvs");
  services.obs.notifyObservers(null, "new-identity-requested");
  assert.equal(panel.openId, null);
  assert.ok(calls.includes("vpn-new-identity"));
});

test("Open in a new tab uses the registry's address for the app in the panel", () => {
  const { win, panels } = bootBrowser();
  VeilBrowser.appPanelFor(win).toggle("cndctr");
  panels.at(-1).handlers.onOpenInTab("https://attacker.example/");
  const app = JSON.parse(REGISTRY).apps.find(a => a.id === "cndctr");
  assert.deepEqual(win.opened.map(t => t.url), [app.url]);
  assert.equal(VeilBrowser.appPanelFor(win).openId, null);
});
