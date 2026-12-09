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
async function callbackWith(fetchImpl) {
  const auth = cidClient({ issuer, clientId: "app", clientSecret: "s", redirectUri: "https://app.example.test/cb",
                           secret: "test-secret", fetchImpl });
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
