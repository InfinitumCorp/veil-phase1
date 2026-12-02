// about:veil-home's parent actor (patch 0002), run under Node (see _firefox.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { stubs, resetServices, fakeWindow } from "./_firefox.mjs";

const { VeilSignIn } = await import("moz-src:///browser/components/veil/VeilSignIn.sys.mjs");
const { AboutVeilHomeParent } = await import("moz-src:///browser/components/veil/AboutVeilHomeParent.sys.mjs");

function actor({ stage = "Bootstrapped", bookmarks = [] } = {}) {
  const win = fakeWindow();
  resetServices({ windows: [win] });
  const log = { panel: [], circuits: [], newIdentity: 0, signIn: [] };
  win.NewIdentityButton = { onCommand: () => log.newIdentity++ };
  stubs.set("TorConnect", { stageName: stage });
  stubs.set("TorDomainIsolator", { newCircuitForBrowser: b => log.circuits.push(b) });
  stubs.set("PlacesUtils", {
    bookmarks: { toolbarGuid: "toolbar_____" },
    promiseBookmarksTree: async guid => (guid === "toolbar_____" ? { children: bookmarks } : null),
  });
  stubs.set("VeilBrowser", {
    registry: { signin: { url: "https://id.example/account" } },
    cumulusId: () => null,
    appPanelFor: w => (w === win ? { handle: m => log.panel.push(m) } : null),
  });
  const a = new AboutVeilHomeParent();
  a.browsingContext = { topChromeWindow: win };
  a.sent = [];
  a.sendAsyncMessage = (name, data) => a.sent.push([name, data]);
  a.actorCreated();
  return { a, win, log };
}

for (const [stage, state] of [
  ["Bootstrapped", "connected"], ["Offline", "error"], ["FinalError", "error"],
  ["Bootstrapping", "connecting"], ["Start", "connecting"], ["SomethingNew", "connecting"],
]) {
  test(`Tor stage ${stage} shows as ${state}`, async () => {
    const { a } = actor({ stage });
    await a.receiveMessage({ name: "VEIL:GetTorStatus" });
    assert.deepEqual(a.sent, [["VEIL:TorStatus", { state }]]);
    a.didDestroy();
  });
}

test("bookmarks: only http(s) toolbar bookmarks, at most twelve, title and url only", async () => {
  const bookmarks = [
    { title: "Mail", uri: "https://mail.example/", guid: "x", dateAdded: 1 },
    { title: "Script", uri: "javascript:alert(1)" },
    { title: "Folder", children: [] },
    { uri: "http://plain.example/" },
    ...Array.from({ length: 20 }, (_, i) => ({ title: `b${i}`, uri: `https://b${i}.example/` })),
  ];
  const { a } = actor({ bookmarks });
  await a.receiveMessage({ name: "VEIL:GetBookmarks" });
  const [[name, { items }]] = a.sent;
  assert.equal(name, "VEIL:Bookmarks");
  assert.equal(items.length, 12);
  assert.deepEqual(items[0], { title: "Mail", url: "https://mail.example/" });
  assert.deepEqual(items[1], { title: "", url: "http://plain.example/" });
  assert.ok(items.every(i => /^https?:/.test(i.url) && Object.keys(i).length === 2));
  a.didDestroy();
});

test("the app panel gets only the id the page sent, nothing else", async () => {
  const { a, log } = actor();
  await a.receiveMessage({ name: "VEIL:OpenAppPanel", data: { id: "scalvs", url: "https://evil.example/" } });
  await a.receiveMessage({ name: "VEIL:OpenAppPanel", data: null });
  assert.deepEqual(log.panel, [
    { name: "VEIL:OpenAppPanel", data: { id: "scalvs" } },
    { name: "VEIL:OpenAppPanel", data: { id: undefined } },
  ]);
  a.didDestroy();
});

test("Sign In opens the registry's address, not one from the page", async () => {
  const { a, win } = actor();
  await a.receiveMessage({ name: "VEIL:OpenSignIn", data: { url: "https://phish.example/" } });
  assert.deepEqual(win.opened.map(t => t.url), ["https://id.example/account"]);
  a.didDestroy();
});

test("New Identity and New Circuit use Tor Browser's own commands", async () => {
  const { a, win, log } = actor();
  await a.receiveMessage({ name: "VEIL:NewIdentity" });
  await a.receiveMessage({ name: "VEIL:NewCircuit" });
  assert.equal(log.newIdentity, 1);
  assert.deepEqual(log.circuits, [win.gBrowser.selectedBrowser]);
  a.didDestroy();
});

test("the page hears account changes until the actor is destroyed", async () => {
  const { a } = actor();
  await a.receiveMessage({ name: "VEIL:GetAccount" });
  VeilSignIn.setAccount({ signedIn: true, name: "Ada" });
  a.didDestroy();
  VeilSignIn.setAccount({ signedIn: false });
  assert.deepEqual(a.sent, [
    ["VEIL:Account", { signedIn: false, name: "" }],
    ["VEIL:Account", { signedIn: true, name: "Ada" }],
  ]);
});

test("unknown messages do nothing", async () => {
  const { a, log } = actor();
  await a.receiveMessage({ name: "VEIL:RunShell", data: { cmd: "rm -rf /" } });
  assert.deepEqual(a.sent, []);
  assert.deepEqual(log.panel, []);
  a.didDestroy();
});
