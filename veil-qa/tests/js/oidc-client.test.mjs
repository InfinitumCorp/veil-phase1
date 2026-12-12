// "Sign in with Cumulus://ID" (app side): when Cumulus://ID misbehaves or is
// unreachable, the callback shows the sign-in-failed page and starts no
// session, instead of failing with a server error.
import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import url from "node:url";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const { cidClient } = await import(url.pathToFileURL(path.join(root, "infinitum-common/oidc-client.mjs")).href);
const { parseCookies } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);

const issuer = "https://id.example.test";

// A response stand-in that records what the handler wrote.
function fakeRes() {
  const res = { status: 0, headers: {}, body: "" };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.writeHead = (status, h = {}) => { res.status = status; for (const [k, v] of Object.entries(h)) res.setHeader(k, v); };
  res.end = b => { res.body = String(b ?? ""); };
  return res;
}
const setCookies = res => [].concat(res.headers["set-cookie"] || []);

// Start a sign-in with `fetchImpl`, then come back with a code.
async function callbackWith(fetchImpl, extra = {}) {
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl, ...extra });
  const start = fakeRes();
  auth.login({}, start, { query: new URLSearchParams() });
  const state = new URL(start.headers.location).searchParams.get("state");
  const cookies = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; "));
  const res = fakeRes();
  await auth.callback({}, res, { query: new URLSearchParams({ code: "c", state }), cookies });
  return res;
}

const noSession = res => assert.ok(!setCookies(res).some(c => /^app_session_app=[^;]+/.test(c) && !/Max-Age=0/.test(c)));

test("an unreachable Cumulus://ID gives the sign-in-failed page", async () => {
  const res = await callbackWith(async () => { throw new TypeError("fetch failed"); });
  assert.equal(res.status, 400);
  assert.match(res.body, /could not be reached/);
  noSession(res);
});

test("an unreadable token response gives the sign-in-failed page", async () => {
  const res = await callbackWith(async () => new Response("<html>gateway error</html>", { status: 200 }));
  assert.equal(res.status, 400);
  assert.match(res.body, /unreadable token response/);
  noSession(res);
});

test("a missing ID token is rejected", async () => {
  const res = await callbackWith(async u => String(u).endsWith("/jwks.json")
    ? Response.json({ keys: [] }) : Response.json({ access_token: "x" }));
  assert.equal(res.status, 400);
  assert.match(res.body, /ID token rejected/);
  noSession(res);
});

test("keys that cannot be fetched again give the sign-in-failed page", async () => {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", kid: "rotated" })).toString("base64url");
  const token = `${header}.${Buffer.from("{}").toString("base64url")}.sig`;
  let jwksCalls = 0;
  const res = await callbackWith(async u => {
    if (String(u).endsWith("/jwks.json")) {
      jwksCalls += 1;
      return jwksCalls === 1 ? Response.json({ keys: [] }) : new Response("down", { status: 503 });
    }
    return Response.json({ id_token: token });
  });
  assert.equal(jwksCalls, 2, "refetches keys once when the kid is unknown");
  assert.equal(res.status, 400);
  assert.match(res.body, /keys unavailable \(503\)/);
  noSession(res);
});

test("a sign-in transaction cookie is never accepted as a session", () => {
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl: async () => { throw new Error("no network"); } });
  const start = fakeRes();
  auth.login({}, start, { query: new URLSearchParams() });
  const tx = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; ")).cid_tx_app;
  assert.ok(tx);
  // Same signing key: an attacker can copy their own cid_tx_app value into app_session_app.
  assert.equal(auth.user({ cookies: { app_session_app: tx } }), null);
});

test("a session cookie is never accepted as a sign-in transaction", async () => {
  const { signer } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl: async () => { throw new Error("must not be called"); } });
  // An old-format session object carrying a state field must not start a token exchange.
  const forged = signer("test-secret").sign({ sub: "u", state: "s1", nonce: "n", verifier: "v", exp: Date.now() + 60000 });
  const res = fakeRes();
  await auth.callback({}, res, { query: new URLSearchParams({ code: "c", state: "s1" }), cookies: { cid_tx_app: forged } });
  assert.equal(res.status, 400);
  assert.match(res.body, /expired or was not started here/);
});

test("a Cumulus://ID that never answers the token request fails the sign-in instead of hanging", async () => {
  let signal;
  const res = await callbackWith((u, init) => new Promise((_, reject) => {
    signal = init?.signal;
    const open = setInterval(() => {}, 1000);                  // an open request keeps the loop alive, like a socket
    signal?.addEventListener("abort", () => { clearInterval(open); reject(signal.reason); }, { once: true });
  }), { timeoutMs: 50 });
  assert.ok(signal, "the token request carries a deadline");
  assert.equal(res.status, 400);
  assert.match(res.body, /could not be reached/);
  noSession(res);
});

test("an app without its client secret refuses to start instead of failing every sign-in later", () => {
  // SCALVS_CLIENT_SECRET / CNDCTR_CLIENT_SECRET unset: the secret was sent as
  // "undefined" and every sign-in ended in "Token request failed (401)".
  for (const clientSecret of [undefined, "", 42]) {
    assert.throws(() => cidClient({ issuer, clientId: "app", clientSecret, redirectUri: "https://app.example.test/cb",
                                    secret: "test-secret" }), /client secret/);
  }
});

test("a name or email claim that isn't text is left out of the session, which stays usable", async () => {
  // Kept as-is, {"toString": 1} went into the session cookie and String() of
  // it threw on every later request (a 500 until the cookie expired).
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { loadSigningKey, signJwt } = await import(url.pathToFileURL(path.join(root, "infinitum-common/jwt.mjs")).href);
  const key = loadSigningKey(fs.mkdtempSync(path.join(os.tmpdir(), "oidc-claims-")));
  let nonce;
  const fetchImpl = async (u, init) => {
    if (String(u).endsWith("/jwks.json")) return Response.json({ keys: [key.jwk] });
    const now = Math.floor(Date.now() / 1000);
    return Response.json({ id_token: signJwt({ iss: issuer, aud: "app", sub: "u1", iat: now, exp: now + 60, nonce,
                                               name: { toString: 1 }, email: ["a@b.example"] }, key) });
  };
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl });
  const start = fakeRes();
  auth.login({}, start, { query: new URLSearchParams() });
  const loc = new URL(start.headers.location);
  nonce = loc.searchParams.get("nonce");
  const cookies = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; "));
  const res = fakeRes();
  await auth.callback({}, res, { query: new URLSearchParams({ code: "c", state: loc.searchParams.get("state") }), cookies });
  assert.equal(res.status, 303, res.body);
  const session = parseCookies(setCookies(res).map(c => c.split(";")[0]).join("; ")).app_session_app;
  assert.deepEqual(auth.user({ cookies: { app_session_app: session } }), { sub: "u1", name: "", email: "" });
});

test("a popup sign-in ends on the page that tells the panel to reload, and sign-out clears the session", async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { loadSigningKey, signJwt } = await import(url.pathToFileURL(path.join(root, "infinitum-common/jwt.mjs")).href);
  const key = loadSigningKey(fs.mkdtempSync(path.join(os.tmpdir(), "oidc-popup-")));
  let nonce;
  const fetchImpl = async u => {
    if (String(u).endsWith("/jwks.json")) return Response.json({ keys: [key.jwk] });
    const now = Math.floor(Date.now() / 1000);
    return Response.json({ id_token: signJwt({ iss: issuer, aud: "app", sub: "u2", iat: now, exp: now + 60, nonce,
                                               name: "Ada", email: "ada@example.com" }, key) });
  };
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl });
  const start = fakeRes();
  auth.login({}, start, { query: new URLSearchParams({ popup: "1" }) });
  const loc = new URL(start.headers.location);
  nonce = loc.searchParams.get("nonce");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  const cookies = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; "));
  const res = fakeRes();
  await auth.callback({}, res, { query: new URLSearchParams({ code: "c", state: loc.searchParams.get("state") }), cookies });
  assert.equal(res.status, 200, res.body);
  assert.match(res.body, /<script src="\/static\/common\/popup-done\.js"><\/script>/);
  const set = setCookies(res);
  assert.ok(set.some(c => /^cid_tx_app=;.*Max-Age=0/.test(c)), "the sign-in transaction is cleared");
  const session = parseCookies(set.map(c => c.split(";")[0]).join("; ")).app_session_app;
  assert.deepEqual(auth.user({ cookies: { app_session_app: session } }), { sub: "u2", name: "Ada", email: "ada@example.com" });

  // Sign-out clears the session cookie.
  const out = fakeRes();
  auth.logout({}, out);
  assert.equal(out.status, 303);
  assert.ok(setCookies(out).some(c => /^app_session_app=;.*Max-Age=0/.test(c)));
});

test("two apps on one host keep their own cookies", () => {
  const names = ["scalvs", "cndctr"].map(clientId => {
    const auth = cidClient({ issuer, clientId, clientSecret: "s", redirectUri: "https://app.example.test/cb", secret: clientId });
    const res = fakeRes();
    auth.login({}, res, { query: new URLSearchParams() });
    return setCookies(res)[0].split("=")[0];
  });
  assert.notEqual(names[0], names[1]);
});

test("sign-out works from the app's own pages and a typed address, not from another site", () => {
  // GET /auth/logout is a plain link: any other site could send a visitor's
  // browser there (a link, a redirect, an <img>) and sign them out.
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb", secret: "test-secret" });
  const signOut = headers => { const res = fakeRes(); auth.logout({ headers }, res); return res; };
  const cleared = res => setCookies(res).some(c => /^app_session_app=;.*Max-Age=0/.test(c));
  for (const headers of [{ "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, {}]) {
    const res = signOut(headers);
    assert.equal(res.status, 303);
    assert.ok(cleared(res), JSON.stringify(headers));
  }
  for (const site of ["cross-site", "same-site", "bogus"]) {
    const res = signOut({ "sec-fetch-site": site });
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, "/");
    assert.ok(!cleared(res), site);
  }
});

test("a signing key Cumulus://ID withdraws stops being trusted once the cached keys are old", async () => {
  // The keys were cached for the life of the process: a key rotated out
  // after a leak kept signing valid sessions until the app was restarted.
  const fs = await import("node:fs");
  const os = await import("node:os");
  const { loadSigningKey, signJwt } = await import(url.pathToFileURL(path.join(root, "infinitum-common/jwt.mjs")).href);
  const oldKey = loadSigningKey(fs.mkdtempSync(path.join(os.tmpdir(), "oidc-old-")));
  const newKey = loadSigningKey(fs.mkdtempSync(path.join(os.tmpdir(), "oidc-new-")));
  let published = oldKey;
  let nonce;
  let jwksCalls = 0;
  const fetchImpl = async u => {
    if (String(u).endsWith("/jwks.json")) { jwksCalls += 1; return Response.json({ keys: [published.jwk] }); }
    const now = Math.floor(Date.now() / 1000);
    return Response.json({ id_token: signJwt({ iss: issuer, aud: "app", sub: "u3", iat: now, exp: now + 60, nonce }, oldKey) });
  };
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl, jwksTtlMs: 50 });
  const signIn = async () => {
    const start = fakeRes();
    auth.login({}, start, { query: new URLSearchParams() });
    const loc = new URL(start.headers.location);
    nonce = loc.searchParams.get("nonce");
    const cookies = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; "));
    const res = fakeRes();
    await auth.callback({}, res, { query: new URLSearchParams({ code: "c", state: loc.searchParams.get("state") }), cookies });
    return res;
  };
  assert.equal((await signIn()).status, 303, "the published key is trusted");
  assert.equal((await signIn()).status, 303, "and served from the cache while fresh");
  assert.equal(jwksCalls, 1);

  published = newKey;                        // the old key is withdrawn
  await new Promise(r => setTimeout(r, 80));
  const res = await signIn();
  assert.equal(res.status, 400);
  assert.match(res.body, /ID token rejected: unknown signing key/);
  noSession(res);
});

test("a callback with a wrong state (sent by another site) leaves the real sign-in in progress", async () => {
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl: async () => { throw new Error("no token request expected"); } });
  const start = fakeRes();
  auth.login({}, start, { query: new URLSearchParams() });
  const cookies = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; "));
  const res = fakeRes();
  await auth.callback({}, res, { query: new URLSearchParams({ code: "evil", state: "made-up" }), cookies });
  assert.equal(res.status, 400);
  assert.match(res.body, /expired or was not started here/);
  assert.ok(!setCookies(res).some(c => /^cid_tx_app=/.test(c)), "the pending sign-in cookie is not cleared");
  noSession(res);
});
