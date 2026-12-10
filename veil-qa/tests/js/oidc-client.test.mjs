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

const noSession = res => assert.ok(!setCookies(res).some(c => /^app_session=[^;]+/.test(c) && !/Max-Age=0/.test(c)));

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
  const tx = parseCookies(setCookies(start).map(c => c.split(";")[0]).join("; ")).cid_tx;
  assert.ok(tx);
  // Same signing key: an attacker can copy their own cid_tx value into app_session.
  assert.equal(auth.user({ cookies: { app_session: tx } }), null);
});

test("a session cookie is never accepted as a sign-in transaction", async () => {
  const { signer } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl: async () => { throw new Error("must not be called"); } });
  // An old-format session object carrying a state field must not start a token exchange.
  const forged = signer("test-secret").sign({ sub: "u", state: "s1", nonce: "n", verifier: "v", exp: Date.now() + 60000 });
  const res = fakeRes();
  await auth.callback({}, res, { query: new URLSearchParams({ code: "c", state: "s1" }), cookies: { cid_tx: forged } });
  assert.equal(res.status, 400);
  assert.match(res.body, /expired or was not started here/);
});

test("a Cumulus://ID that never answers the token request fails the sign-in instead of hanging", async () => {
  let signal;
  const res = await callbackWith((u, init) => new Promise((_, reject) => {
    signal = init?.signal;
    signal?.addEventListener("abort", () => reject(signal.reason), { once: true });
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
