// HRVST usage in the side-panel apps (SCALVS.ai, /CNDCTR/): config checks,
// CSP, the token handed to the signed-in page, and the official collector.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const imp = p => import(pathToFileURL(path.join(root, p)).href);
const { hrvstEndpoint, hrvstConfig, cspWithHrvst } = await imp("infinitum-common/hrvst.mjs");
const { createCumulusID } = await imp("cumulus-id/server.mjs");
const { createScalvs } = await imp("apps/scalvs/server.mjs");
const { createConductor } = await imp("apps/cndctr/server.mjs");
const { listen, DEFAULT_CSP } = await imp("infinitum-common/http.mjs");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "hrvst-panel-"));
const COLLECTOR = path.join(root, "infinitum-common/static/hrvst-usage.js");
// sha256 (LF line endings) of InfinitumCorp/hrvst src/collector/hrvst-usage.js,
// git blob 2077f57c5493c64eb44ba88ddc80c1242334ff93. Update both together.
const COLLECTOR_SHA256 = "b33b23a5da5a8315b29f88b9ef92060c34914ecb89c7f8566a0e22f91f94aee8";
const lf = file => Buffer.from(fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n"), "utf8");

test("the collector is HRVST's official file, unchanged", () => {
  const bytes = lf(COLLECTOR);          // a checkout with core.autocrlf may hold CRLF
  assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), COLLECTOR_SHA256);
  const other = process.env.VEIL_HRVST_REPO && path.join(process.env.VEIL_HRVST_REPO, "src/collector/hrvst-usage.js");
  if (other && fs.existsSync(other)) assert.ok(lf(other).equals(bytes), "copy differs from the HRVST repo");
});

test("HRVST_USAGE_ENDPOINT is checked", () => {
  assert.equal(hrvstEndpoint(undefined), null);
  assert.equal(hrvstEndpoint(""), null);
  assert.deepEqual(hrvstEndpoint("https://hrvst.example/v1/usage/"), { endpoint: "https://hrvst.example/v1/usage", origin: "https://hrvst.example" });
  assert.equal(hrvstEndpoint("http://localhost:9/v1/usage").origin, "http://localhost:9");
  assert.throws(() => hrvstEndpoint("http://hrvst.example/v1/usage"), /https/);
  assert.throws(() => hrvstEndpoint("https://hrvst.example/v1/other"), /v1\/usage/);
  assert.throws(() => hrvstEndpoint("https://u:p@hrvst.example/v1/usage"), /plain/);
  assert.throws(() => hrvstEndpoint("not a url"), /URL/);
  assert.throws(() => hrvstConfig("Bad App", "https://h.example/v1/usage"), /app id/);
});

test("only connect-src gains the HRVST origin", () => {
  assert.equal(cspWithHrvst(DEFAULT_CSP, null), DEFAULT_CSP);
  const csp = cspWithHrvst(DEFAULT_CSP, { origin: "https://hrvst.example" });
  assert.match(csp, /connect-src 'self' https:\/\/hrvst\.example;/);
  assert.equal(csp.replace(" https://hrvst.example", ""), DEFAULT_CSP);
});

// ---- End to end: real Cumulus://ID sign-in into SCALVS.ai ----

import net from "node:net";
const freePort = () => new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

function browser() {
  const jar = new Map();
  const go = async (url, init = {}) => {
    const res = await fetch(url, { ...init, redirect: "manual",
      headers: { ...(init.headers || {}), Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      if (/Max-Age=0/.test(c)) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), pair.slice(i + 1));
    }
    return res;
  };
  const field = (html, name) => (new RegExp(`name="${name}" value="([^"]*)"`).exec(html) || [])[1]?.replace(/&amp;/g, "&");
  const post = (url, fields) => go(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  return { go, post, field, jar };
}

async function stack(hrvstEndpointValue) {
  const [cidPort, appPort] = [await freePort(), await freePort()];
  const issuer = `http://localhost:${cidPort}`, appUrl = `http://localhost:${appPort}`;
  const cid = createCumulusID({ issuer, dataDir: tmp(), clients: [
    { client_id: "scalvs", name: "SCALVS.ai", type: "confidential", secret: "test-secret", redirect_uris: [`${appUrl}/auth/callback`] }] });
  const { server } = createScalvs({ publicUrl: appUrl, issuer, clientSecret: "test-secret", dataDir: tmp(), apiKey: "",
                                    hrvstEndpoint: hrvstEndpointValue });
  await new Promise(r => cid.server.listen(cidPort, "127.0.0.1", r));
  await listen(server, appPort);
  const close = () => { cid.server.close(); server.close(); };
  return { issuer, appUrl, close };
}

async function signIn({ issuer, appUrl }) {
  const b = browser();
  const page = await (await b.go(`${issuer}/register`)).text();
  await b.post(`${issuer}/register`, { csrf: b.field(page, "csrf"), req: "", name: "Ada", email: "ada@example.com",
                                       password: "correct horse battery", confirm: "correct horse battery" });
  const toCid = (await b.go(`${appUrl}/auth/login`)).headers.get("location");
  const back = (await b.go(toCid)).headers.get("location");
  assert.ok(back.startsWith(`${appUrl}/auth/callback`), back);
  assert.equal((await b.go(back)).status, 303);
  assert.ok(b.jar.has("app_session"));
  return b;
}

test("signed in, the page gets the person's own token; the cookie never holds it in the clear", async () => {
  const s = await stack("http://localhost:9/v1/usage");
  try {
    const anon = await (await fetch(`${s.appUrl}/api/usage`)).json();
    assert.deepEqual(anon, { app: null });
    const page = await fetch(`${s.appUrl}/`);
    assert.match(page.headers.get("content-security-policy"), /connect-src 'self' http:\/\/localhost:9;/);
    assert.match(await page.text(), /<script src="\/static\/common\/hrvst-usage\.js"><\/script>/);

    const b = await signIn(s);
    const cfg = await (await b.go(`${s.appUrl}/api/usage`)).json();
    assert.equal(cfg.app, "scalvs-ai");
    assert.equal(cfg.endpoint, "http://localhost:9/v1/usage");
    assert.ok(cfg.exp > Date.now() && cfg.exp <= Date.now() + 3600_000);
    const info = await fetch(`${s.issuer}/userinfo`, { headers: { Authorization: `Bearer ${cfg.token}` } });
    assert.equal(info.status, 200, "the token is a working Cumulus://ID access token");
    const cookie = Buffer.from(b.jar.get("app_session").split(".")[0], "base64url").toString();
    assert.ok(!cookie.includes(cfg.token), "access token is sealed in the session cookie");
  } finally { s.close(); }
});

test("with no HRVST endpoint the apps hand out nothing and keep the default CSP", async () => {
  const s = await stack(undefined);
  try {
    const b = await signIn(s);
    assert.deepEqual(await (await b.go(`${s.appUrl}/api/usage`)).json(), { app: null });
    assert.equal((await fetch(`${s.appUrl}/`)).headers.get("content-security-policy"), `${DEFAULT_CSP}; frame-ancestors 'none'`);
  } finally { s.close(); }
  const { server } = createConductor({ publicUrl: "http://localhost:1", issuer: "http://localhost:2", clientSecret: "x",
                                       dataDir: tmp(), tickMs: 0, hrvstEndpoint: "https://hrvst.example/v1/usage" });
  const port = await listen(server, 0);
  try {
    assert.match((await fetch(`http://127.0.0.1:${port}/`)).headers.get("content-security-policy"), /connect-src 'self' https:\/\/hrvst\.example;/);
  } finally { server.close(); }
  assert.throws(() => createConductor({ publicUrl: "http://localhost:1", issuer: "http://localhost:2", clientSecret: "x",
                                        dataDir: tmp(), tickMs: 0, hrvstEndpoint: "http://hrvst.example/v1/usage" }), /https/);
});

// ---- The page side: panel.js with the official collector, in a stand-in window ----

function panelWindow(usageReply) {
  const sent = [];
  const timers = [];
  const listeners = {};
  const fetch = async (url, init = {}) => {
    if (url === "/api/usage") return { ok: true, json: async () => usageReply };
    sent.push({ url, auth: init.headers?.authorization, body: JSON.parse(init.body), credentials: init.credentials });
    return { ok: true, json: async () => ({}) };
  };
  const ctx = {
    fetch, console, Date, JSON, Promise, URL, Error,
    setTimeout: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clearTimeout: () => {},
    location: { hash: "", pathname: "/", search: "", origin: "http://panel.test" },
    history: { replaceState() {} },
    document: { visibilityState: "visible", addEventListener: () => {}, createElement: () => ({}) },
    addEventListener: (t, f) => { (listeners[t] ||= []).push(f); },
    BroadcastChannel: class { },
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(COLLECTOR, "utf8"), ctx);
  vm.runInContext(fs.readFileSync(path.join(root, "infinitum-common/static/panel.js"), "utf8") + "\nwindow.Infinitum = Infinitum;", ctx);
  return { ctx, sent, timers };
}
const settle = () => new Promise(r => setTimeout(r, 20));

test("signed in, panel actions reach HRVST with the person's token and no text", async () => {
  const w = panelWindow({ app: "scalvs-ai", endpoint: "https://hrvst.example/v1/usage", token: "tok-1", exp: Date.now() + 60_000 });
  w.ctx.Infinitum.usage.track("ask", { ok: true, status: "answered", source: "bar", question: "x", email: "a@b.c" });
  await settle();
  assert.equal(w.sent[0].url, "https://hrvst.example/v1/usage/consents");
  assert.deepEqual(w.sent[0].body, { app: "scalvs-ai" });
  assert.equal(w.sent[0].auth, "Bearer tok-1");
  assert.equal(w.sent[0].credentials, "omit");
  const events = w.sent.filter(s => s.url.endsWith("/events")).flatMap(s => s.body.events);
  assert.deepEqual(events.map(e => e.name), ["app.open", "ask"]);
  assert.deepEqual(JSON.parse(JSON.stringify(events[0].props)), { platform: "veil-panel" });
  // The collector drops identity keys; the panel never passes text anyway.
  assert.equal(events[1].props.email, undefined);
  assert.deepEqual(Object.keys(events[1].props).sort(), ["ok", "question", "source", "status"]);
});

test("signed out or with no HRVST, the panel sends nothing", async () => {
  for (const reply of [{ app: null }, { app: "scalvs-ai", endpoint: "https://hrvst.example/v1/usage", token: "t", exp: Date.now() - 1 }]) {
    const w = panelWindow(reply);
    w.ctx.Infinitum.usage.track("ask", { ok: true });
    await settle();
    w.ctx.Infinitum.usage.track("ask", { ok: true });
    for (const t of w.timers) t.f();
    await settle();
    assert.deepEqual(w.sent, []);
  }
});
