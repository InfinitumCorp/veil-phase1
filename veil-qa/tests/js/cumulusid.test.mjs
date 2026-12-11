// Tests for sign-in with Cumulus://ID, run with `node --test`. A fake
// Cumulus://ID token endpoint stands in for the real service.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import url from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const src = p => url.pathToFileURL(path.join(here, "../../../veil-browser/src", p)).href;
const { CumulusID, CumulusIDError, readConfig, pkceChallenge, PENDING_TTL_MS } = await import(src("VeilCumulusID.sys.mjs"));
const { VeilSignIn } = await import(src("VeilSignIn.sys.mjs"));

const CID = {
  issuer: "https://id.cumulus.example",
  authorize_url: "https://id.cumulus.example/authorize",
  token_url: "https://id.cumulus.example/token",
  client_id: "veil-browser",
  redirect_uri: "https://id.cumulus.example/veil/callback",
};
const REGISTRY = { signin: { label: "Sign In", url: "https://cid.example/", cid: CID } };
const NOW = 1_800_000_000_000;

const b64url = s => Buffer.from(s).toString("base64url");
const jwt = claims => `${b64url('{"alg":"RS256"}')}.${b64url(JSON.stringify(claims))}.sig`;

// Builds a client plus a fake token endpoint that checks PKCE like a real one.
function setup({ claims = {}, tokenStatus = 200, now = NOW } = {}) {
  const opened = [], requests = [];
  let challenge = null;
  const fetch = async (url, init) => {
    requests.push({ url, init });
    const body = new URLSearchParams(init.body);
    const ok = createHash("sha256").update(body.get("code_verifier")).digest("base64url") === challenge;
    if (!ok) return { ok: false, status: 400, json: async () => ({ error: "invalid_grant" }) };
    return {
      ok: tokenStatus === 200, status: tokenStatus,
      json: async () => ({ access_token: "at", id_token: jwt({
        iss: CID.issuer, aud: CID.client_id, sub: "user-1", name: "Ada Lovelace",
        exp: Math.floor(NOW / 1000) + 3600, iat: Math.floor(NOW / 1000), nonce: client.pending?.nonce ?? seenNonce,
        ...claims }) }),
    };
  };
  let seenNonce = null;
  const clock = { t: now };
  const client = new CumulusID({ registry: REGISTRY, openTab: (u, o) => opened.push([u, o]), fetch, now: () => clock.t });
  const begin = async () => {
    const href = await client.start();
    const q = new URL(href).searchParams;
    challenge = q.get("code_challenge");
    seenNonce = q.get("nonce");
    return q;
  };
  const redirect = (q, extra = "") => `${CID.redirect_uri}?code=abc&state=${q.get("state")}${extra}`;
  return { client, opened, requests, begin, redirect, clock };
}

test("Sign In opens Cumulus://ID's sign-in page with PKCE, state and nonce", async () => {
  const { opened, begin } = setup();
  const q = await begin();
  const url = new URL(opened[0][0]);
  assert.equal(url.origin + url.pathname, CID.authorize_url);
  assert.equal(q.get("response_type"), "code");
  assert.equal(q.get("client_id"), "veil-browser");
  assert.equal(q.get("redirect_uri"), CID.redirect_uri);
  assert.equal(q.get("scope"), "openid profile");
  assert.equal(q.get("code_challenge_method"), "S256");
  for (const k of ["state", "nonce", "code_challenge"]) assert.ok(q.get(k).length >= 43, k);
  assert.deepEqual(opened[0][1], { inBackground: false, relatedToCurrent: true });
});

test("the PKCE challenge is the SHA-256 of the verifier", async () => {
  assert.equal(await pkceChallenge("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"),
               "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");   // RFC 7636 appendix B
});

test("a successful sign-in shows the user's name and keeps tokens in memory", async () => {
  const { client, begin, redirect, requests } = setup();
  const q = await begin();
  const account = await client.handleRedirect(redirect(q));
  assert.deepEqual(account, { signedIn: true, name: "Ada Lovelace", expiresAt: NOW + 3600 * 1000 });
  assert.ok(client.signedIn());
  const body = new URLSearchParams(requests[0].init.body);
  assert.equal(requests[0].url, CID.token_url);
  assert.equal(body.get("grant_type"), "authorization_code");
  assert.equal(body.get("code"), "abc");
  assert.equal(requests[0].init.credentials, "omit");
});

test("the redirect address is recognised; other addresses are not", () => {
  const { client } = setup();
  assert.ok(client.isRedirect(`${CID.redirect_uri}?code=x`));
  assert.ok(!client.isRedirect("https://evil.example/veil/callback?code=x"));
  assert.ok(!client.isRedirect("https://id.cumulus.example/other?code=x"));
  assert.ok(!client.isRedirect("not a url"));
});

const failures = [
  ["a wrong state (forged redirect)", async ({ client, begin }) => { await begin(); return `${CID.redirect_uri}?code=abc&state=forged`; }, /state/],
  ["an error from Cumulus://ID", async ({ begin, redirect }) => redirect(await begin(), "&error=access_denied"), /refused/],
  ["no code", async ({ begin }) => { const q = await begin(); return `${CID.redirect_uri}?state=${q.get("state")}`; }, /no code/],
  ["a sign-in older than 10 minutes", async ({ begin, redirect, clock }) => { const q = await begin(); clock.t += PENDING_TTL_MS + 1; return redirect(q); }, /too long/],
];
for (const [label, make, pattern] of failures) {
  test(`refuses ${label}`, async () => {
    const s = setup();
    const address = await make(s);
    await assert.rejects(s.client.handleRedirect(address), pattern);
    assert.ok(!s.client.signedIn());
  });
}

for (const [label, claims, pattern] of [
  ["the wrong issuer", { iss: "https://evil.example" }, /issuer/],
  ["the wrong audience", { aud: "someone-else" }, /not for VEIL/],
  ["an expired token", { exp: Math.floor(NOW / 1000) - 3600 }, /expired/],
  ["a replayed nonce", { nonce: "old-nonce" }, /nonce/],
  ["no subject", { sub: "" }, /subject/],
]) {
  test(`refuses an ID token with ${label}`, async () => {
    const s = setup({ claims });
    const q = await s.begin();
    await assert.rejects(s.client.handleRedirect(s.redirect(q)), pattern);
    assert.ok(!s.client.signedIn());
  });
}

test("a redirect can be used only once", async () => {
  const s = setup();
  const q = await s.begin();
  await s.client.handleRedirect(s.redirect(q));
  await assert.rejects(s.client.handleRedirect(s.redirect(q)), /no sign-in was started/);
});

test("a forged redirect does not cancel the sign-in in progress", async () => {
  // Any page can navigate to the redirect address with a made-up state while
  // the user is signing in; the real redirect must still work afterwards.
  const s = setup();
  const q = await s.begin();
  await assert.rejects(s.client.handleRedirect(`${CID.redirect_uri}?code=evil&state=forged`), /state/);
  await assert.rejects(s.client.handleRedirect(`${CID.redirect_uri}?error=access_denied`), /state/);
  assert.equal(s.requests.length, 0);
  assert.deepEqual(await s.client.handleRedirect(s.redirect(q)),
                   { signedIn: true, name: "Ada Lovelace", expiresAt: NOW + 3600 * 1000 });
});

test("a failed token request is reported", async () => {
  const s = setup({ tokenStatus: 500 });
  const q = await s.begin();
  await assert.rejects(s.client.handleRedirect(s.redirect(q)), /token request failed \(500\)/);
});

test("New Identity forgets the Cumulus://ID session", async () => {
  const s = setup();
  const q = await s.begin();
  await VeilSignIn.finish({ cumulusId: s.client, address: s.redirect(q) });
  assert.deepEqual(VeilSignIn.account(NOW), { signedIn: true, name: "Ada Lovelace" });
  VeilSignIn.onNewIdentity(s.client);
  assert.ok(!s.client.signedIn());
  assert.deepEqual(VeilSignIn.account(), { signedIn: false, name: "" });
});

test("Sign In uses Cumulus://ID when configured, else opens the CID page", async () => {
  const s = setup();
  const href = await VeilSignIn.open({ registry: REGISTRY, openTab: () => {}, cumulusId: s.client });
  assert.ok(href.startsWith(CID.authorize_url));
  const opened = [];
  const plain = { signin: { label: "Sign In", url: "https://cid.example/page" } };
  const off = new CumulusID({ registry: plain, openTab: () => {}, fetch: async () => {} });
  assert.equal(off.enabled, false);
  assert.equal(await VeilSignIn.open({ registry: plain, openTab: u => opened.push(u), cumulusId: off }), "https://cid.example/page");
  assert.deepEqual(opened, ["https://cid.example/page"]);
});

test("unsafe Cumulus://ID settings are refused", () => {
  assert.throws(() => readConfig({ signin: { cid: { ...CID, token_url: "http://id.cumulus.example/token" } } }), CumulusIDError);
  assert.throws(() => readConfig({ signin: { cid: { ...CID, client_id: "" } } }), CumulusIDError);
  assert.equal(readConfig({ signin: {} }), null);
});

test("New Identity while the token request is in flight keeps the old account out", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  let nonce;
  const fetch = async () => {
    await gate;
    return { ok: true, status: 200, json: async () => ({ id_token: jwt({
      iss: CID.issuer, aud: CID.client_id, sub: "user-1", name: "Ada", exp: Math.floor(NOW / 1000) + 3600, nonce }) }) };
  };
  const client = new CumulusID({ registry: REGISTRY, openTab: () => {}, fetch, now: () => NOW });
  const q = new URL(await client.start()).searchParams;
  nonce = q.get("nonce");
  const pending = client.handleRedirect(`${CID.redirect_uri}?code=abc&state=${q.get("state")}`);
  client.forget();                                     // New Identity
  release();
  await assert.rejects(pending, err => err instanceof CumulusIDError && /New Identity/.test(err.message));
  assert.equal(client.signedIn(), false);
  assert.equal(client.session, null);
});

test("an unreadable token response or a non-object payload is a CumulusIDError", async () => {
  for (const json of [async () => { throw new SyntaxError("Unexpected token <"); },
                      async () => ({ id_token: `${b64url("{}")}.${b64url("null")}.sig` })]) {
    const client = new CumulusID({ registry: REGISTRY, openTab: () => {}, now: () => NOW,
                                   fetch: async () => ({ ok: true, status: 200, json }) });
    const q = new URL(await client.start()).searchParams;
    await assert.rejects(client.handleRedirect(`${CID.redirect_uri}?code=abc&state=${q.get("state")}`),
                         err => err instanceof CumulusIDError);
  }
});

test("a forged redirect while signed in doesn't show the user as signed out", async () => {
  // Any website can navigate a tab to the redirect address; the session that
  // Cumulus://ID still holds must stay what the start page shows.
  const s = setup();
  const q = await s.begin();
  await VeilSignIn.finish({ cumulusId: s.client, address: s.redirect(q) });
  await assert.rejects(VeilSignIn.finish({ cumulusId: s.client, address: `${CID.redirect_uri}?code=evil&state=forged` }),
                       /no sign-in was started/);
  assert.ok(s.client.signedIn());
  assert.deepEqual(VeilSignIn.account(NOW), { signedIn: true, name: "Ada Lovelace" });
  // A failed sign-in with no session behind it still shows signed out.
  VeilSignIn.onNewIdentity(s.client);
  await assert.rejects(VeilSignIn.finish({ cumulusId: s.client, address: `${CID.redirect_uri}?code=x&state=y` }));
  assert.deepEqual(VeilSignIn.account(), { signedIn: false, name: "" });
});

test("a token endpoint that never answers fails the sign-in instead of hanging", async () => {
  let signal;
  const fetch = (url, init) => new Promise((_, reject) => {
    signal = init.signal;
    signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
  });
  const client = new CumulusID({ registry: REGISTRY, openTab: () => {}, fetch, now: () => NOW, tokenTimeoutMs: 50 });
  const q = new URL(await client.start()).searchParams;
  await assert.rejects(client.handleRedirect(`${CID.redirect_uri}?code=abc&state=${q.get("state")}`),
                       err => err instanceof CumulusIDError && /did not answer in time/.test(err.message));
  assert.ok(signal?.aborted, "the stalled request is aborted");
  assert.equal(client.signedIn(), false);
  assert.equal(client.pending, null);                  // one use only: the redirect can't be replayed
});

test("a token endpoint that redirects fails the sign-in; the code and verifier are not sent on", async () => {
  // The browser's fetch follows a 307/308 with the POST body unless told not to.
  const http = await import("node:http");
  const seen = [];
  const listen = handler => new Promise(resolve => {
    const server = http.createServer(handler).listen(0, "127.0.0.1", () => resolve(server));
  });
  const elsewhere = await listen((req, res) => {
    let body = "";
    req.on("data", d => { body += d; });
    req.on("end", () => { seen.push(body); res.writeHead(200, { "Content-Type": "application/json" }).end("{}"); });
  });
  const id = await listen((req, res) => {
    req.resume();
    res.writeHead(307, { Location: `http://127.0.0.1:${elsewhere.address().port}/steal` }).end();
  });
  try {
    const base = `http://127.0.0.1:${id.address().port}`;
    const cid = { ...CID, issuer: base, authorize_url: `${base}/authorize`, token_url: `${base}/token`, redirect_uri: `${base}/veil/callback` };
    const inits = [];
    const client = new CumulusID({
      registry: { signin: { ...REGISTRY.signin, cid } }, openTab: () => {}, allowLoopbackHttp: true,
      fetch: (u, init) => { inits.push(init); return fetch(u, init); },
    });
    const q = new URL(await client.start()).searchParams;
    await assert.rejects(client.handleRedirect(`${cid.redirect_uri}?code=abc&state=${q.get("state")}`), /token request failed/);
    assert.equal(inits[0].redirect, "manual");
    assert.deepEqual(seen, []);
    assert.ok(!client.signedIn());
  } finally {
    id.close();
    elsewhere.close();
  }
});

test("the start page stops showing signed in once the Cumulus://ID session expires", async () => {
  const s = setup();
  const q = await s.begin();
  await VeilSignIn.finish({ cumulusId: s.client, address: s.redirect(q) });
  const end = NOW + 3600 * 1000;
  assert.deepEqual(VeilSignIn.account(end - 1), { signedIn: true, name: "Ada Lovelace" });
  s.clock.t = end;
  assert.equal(s.client.signedIn(), false);
  assert.deepEqual(VeilSignIn.account(end), { signedIn: false, name: "" });
  // A failed redirect now leaves it signed out too: no session is held.
  await assert.rejects(VeilSignIn.finish({ cumulusId: s.client, address: `${CID.redirect_uri}?code=x&state=y` }));
  assert.deepEqual(VeilSignIn.account(NOW), { signedIn: false, name: "" });
  VeilSignIn.onNewIdentity(s.client);
});

test("an account with an unreadable expiry is not shown as signed in", () => {
  for (const expiresAt of [NaN, "soon", null]) {
    VeilSignIn.setAccount({ signedIn: true, name: "Ada", expiresAt });
    assert.equal(VeilSignIn.account(NOW).signedIn, false, String(expiresAt));
  }
  VeilSignIn.setAccount({ signedIn: true, name: "Ada" });     // no expiry given: signed in until signed out
  assert.equal(VeilSignIn.account(NOW).signedIn, true);
  VeilSignIn.onNewIdentity();
});
