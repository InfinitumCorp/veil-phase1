// End-to-end tests for the Cumulus://ID server: real HTTP, real tokens, and
// VEIL's own sign-in module (VeilCumulusID) as the browser-side client.
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import net from "node:net";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import url from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const { createCumulusID, validateRegistration, hashPassword, checkPassword, hashPasswordAsync, checkPasswordAsync, checkClients } = await import(url.pathToFileURL(path.join(root, "cumulus-id/server.mjs")).href);
const { createConductor } = await import(url.pathToFileURL(path.join(root, "apps/cndctr/server.mjs")).href);
const { listen } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
const { CumulusID } = await import(url.pathToFileURL(path.join(root, "veil-browser/src/VeilCumulusID.sys.mjs")).href);
const { verifyJwt } = await import(url.pathToFileURL(path.join(root, "infinitum-common/jwt.mjs")).href);

const freePort = () => new Promise(r => { const s = net.createServer().listen(0, () => { const p = s.address().port; s.close(() => r(p)); }); });

const port = await freePort();
const issuer = `http://localhost:${port}`;
const VEIL_CB = "http://localhost:9999/veil/callback";
const ALLOWED_ORIGIN = "http://localhost:9999";
const APP_CB = "http://localhost:9998/auth/callback";
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-"));
// This server signs up far more people from 127.0.0.1 than the hourly limit
// allows; the limit has its own test below.
const { server, _internal } = createCumulusID({ issuer, dataDir, maxSignups: 1000, clients: [
  { client_id: "veil-browser", name: "VEIL", type: "public", redirect_uris: [VEIL_CB], allowed_origins: ["http://localhost:9999"] },
  { client_id: "scalvs", name: "SCALVS.ai", type: "confidential", secret: "s3cret-for-tests-only", redirect_uris: [APP_CB],
    post_logout_redirect_uris: ["http://localhost:9998/"] },
] });
await new Promise(r => server.listen(port, "127.0.0.1", r));
test.after(() => { server.close(); fs.rmSync(dataDir, { recursive: true, force: true }); });

// A tiny browser: cookie jar + manual redirects.
function browser() {
  const jar = new Map();
  const store = res => {
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const i = pair.indexOf("=");
      const v = pair.slice(i + 1);
      if (/Max-Age=0/.test(c)) jar.delete(pair.slice(0, i)); else jar.set(pair.slice(0, i), v);
    }
  };
  const go = async (url, init = {}) => {
    const res = await fetch(url, { ...init, redirect: "manual",
      headers: { ...(init.headers || {}), Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") } });
    store(res);
    return res;
  };
  const field = (html, name) => (new RegExp(`name="${name}" value="([^"]*)"`).exec(html) || [])[1]?.replace(/&amp;/g, "&").replace(/&quot;/g, '"');
  const post = (url, fields) => go(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(fields).toString() });
  return { go, post, field, jar };
}

async function register(b, { name = "Ada Lovelace", email = "ada@example.com", password = "correct horse battery", req = "" } = {}) {
  const page = await (await b.go(`${issuer}/register${req ? `?req=${encodeURIComponent(req)}` : ""}`)).text();
  return b.post(`${issuer}/register`, { csrf: b.field(page, "csrf"), req, name, email, password, confirm: password });
}

test("discovery and keys are published", async () => {
  const conf = await (await fetch(`${issuer}/.well-known/openid-configuration`)).json();
  assert.equal(conf.issuer, issuer);
  assert.deepEqual(conf.code_challenge_methods_supported, ["S256"]);
  const jwks = await (await fetch(`${issuer}/jwks.json`)).json();
  assert.equal(jwks.keys[0].kty, "RSA");
  assert.equal(jwks.keys[0].d, undefined, "private key must not be published");
});

test("VEIL signs in with Cumulus://ID end to end", async () => {
  const b = browser();
  await register(b, { email: "veil-user@example.com" });
  b.jar.clear();                                       // fresh browser: not signed in

  const opened = [];
  const registry = { signin: { url: issuer, cid: { issuer, authorize_url: `${issuer}/authorize`, token_url: `${issuer}/token`,
                                                   client_id: "veil-browser", redirect_uri: VEIL_CB } } };
  const veil = new CumulusID({ registry, openTab: u => opened.push(u), fetch, allowLoopbackHttp: true });
  await veil.start();

  const signInPage = await (await b.go(opened[0])).text();
  assert.match(signInPage, /to continue to <strong>VEIL<\/strong>/);
  const r = await b.post(`${issuer}/login`, { csrf: b.field(signInPage, "csrf"), req: b.field(signInPage, "req"),
                                              email: "veil-user@example.com", password: "correct horse battery" });
  assert.equal(r.status, 303);
  const back = r.headers.get("location");
  assert.ok(veil.isRedirect(back));
  const account = await veil.handleRedirect(back);
  assert.deepEqual(account, { signedIn: true, name: "Ada Lovelace" });

  // The ID token is properly signed by Cumulus://ID.
  const jwks = await (await fetch(`${issuer}/jwks.json`)).json();
  const claims = verifyJwt(veil.session.idToken, jwks, { issuer, audience: "veil-browser" });
  assert.equal(claims.name, "Ada Lovelace");
  // And the access token works at userinfo.
  const info = await (await fetch(`${issuer}/userinfo`, { headers: { Authorization: `Bearer ${veil.session.accessToken}` } })).json();
  assert.equal(info.sub, claims.sub);
});

test("a second app signs in without a password (single sign-on)", async () => {
  const b = browser();
  await register(b, { email: "sso@example.com" });
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: "scalvs", redirect_uri: APP_CB, scope: "openid profile email",
                                  state: "st", nonce: "nn", code_challenge: challenge, code_challenge_method: "S256" });
  const r = await b.go(`${issuer}/authorize?${q}`);
  assert.equal(r.status, 303);
  const loc = new URL(r.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, APP_CB);
  assert.equal(loc.searchParams.get("state"), "st");

  const tok = await fetch(`${issuer}/token`, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from("scalvs:s3cret-for-tests-only").toString("base64") },
    body: new URLSearchParams({ grant_type: "authorization_code", code: loc.searchParams.get("code"), redirect_uri: APP_CB, code_verifier: verifier }) });
  assert.equal(tok.status, 200);
  const { id_token, access_token } = await tok.json();
  const jwks = await (await fetch(`${issuer}/jwks.json`)).json();
  const claims = verifyJwt(id_token, jwks, { issuer, audience: "scalvs", nonce: "nn" });
  assert.equal(claims.email, "sso@example.com");

  const posted = await fetch(`${issuer}/userinfo`, { method: "POST", headers: { Authorization: `Bearer ${access_token}` } });
  assert.equal(posted.status, 200);
  assert.equal((await posted.json()).sub, claims.sub);

  // Codes are single use.
  const again = await fetch(`${issuer}/token`, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from("scalvs:s3cret-for-tests-only").toString("base64") },
    body: new URLSearchParams({ grant_type: "authorization_code", code: loc.searchParams.get("code"), redirect_uri: APP_CB, code_verifier: verifier }) });
  assert.equal(again.status, 400);
  // ...and the replay revokes the token the code already bought.
  const info = await fetch(`${issuer}/userinfo`, { headers: { Authorization: `Bearer ${access_token}` } });
  assert.equal(info.status, 401);
});

test("unregistered return addresses are never redirected to", async () => {
  const r = await fetch(`${issuer}/authorize?response_type=code&client_id=scalvs&scope=openid&redirect_uri=${encodeURIComponent("https://evil.example/cb")}`, { redirect: "manual" });
  assert.equal(r.status, 400);
  assert.equal(r.headers.get("location"), null);
});

test("the public VEIL client must use PKCE", async () => {
  const r = await fetch(`${issuer}/authorize?response_type=code&client_id=veil-browser&scope=openid&state=x&redirect_uri=${encodeURIComponent(VEIL_CB)}`, { redirect: "manual" });
  assert.equal(r.status, 303);
  assert.equal(new URL(r.headers.get("location")).searchParams.get("error"), "invalid_request");
});

test("a wrong PKCE verifier or client secret is refused", async () => {
  const b = browser();
  await register(b, { email: "pkce@example.com" });
  const challenge = crypto.createHash("sha256").update("a".repeat(43)).digest("base64url");
  const q = new URLSearchParams({ response_type: "code", client_id: "scalvs", redirect_uri: APP_CB, scope: "openid", code_challenge: challenge, code_challenge_method: "S256" });
  const code = new URL((await b.go(`${issuer}/authorize?${q}`)).headers.get("location")).searchParams.get("code");
  const bad = await fetch(`${issuer}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded",
    Authorization: "Basic " + Buffer.from("scalvs:s3cret-for-tests-only").toString("base64") },
    body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: APP_CB, code_verifier: "b".repeat(43) }) });
  assert.equal(bad.status, 400);
  const wrongSecret = await fetch(`${issuer}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded",
    Authorization: "Basic " + Buffer.from("scalvs:wrong").toString("base64") }, body: "grant_type=authorization_code&code=x" });
  assert.equal(wrongSecret.status, 401);
});

test("forms need the CSRF token", async () => {
  const b = browser();
  const r = await b.post(`${issuer}/register`, { name: "X", email: "x@example.com", password: "long enough pw", confirm: "long enough pw" });
  assert.equal(r.status, 400);
});

test("repeated wrong passwords are rate limited", async () => {
  const b = browser();
  await register(b, { email: "limit@example.com" });
  b.jar.delete("cid_sid");
  let status;
  for (let i = 0; i < 6; i++) {
    const page = await (await b.go(`${issuer}/login`)).text();
    status = (await b.post(`${issuer}/login`, { csrf: b.field(page, "csrf"), email: "limit@example.com", password: "wrong password!" })).status;
  }
  assert.equal(status, 429);
});

test("wrong passwords sent all at once are still limited to five", async () => {
  const b = browser();
  await register(b, { email: "burst@example.com" });
  b.jar.delete("cid_sid");
  const page = await (await b.go(`${issuer}/login`)).text();
  const csrf = b.field(page, "csrf");
  const statuses = await Promise.all(Array.from({ length: 12 }, () =>
    b.post(`${issuer}/login`, { csrf, email: "burst@example.com", password: "wrong password!" }).then(r => r.status)));
  assert.equal(statuses.filter(s => s === 401).length, 5, String(statuses));
  assert.equal(statuses.filter(s => s === 429).length, 7, String(statuses));
});

test("a sign-in does not hold up other requests while the password is checked", async () => {
  const b = browser();
  const page = await (await b.go(`${issuer}/login`)).text();
  const csrf = b.field(page, "csrf");
  const logins = Array.from({ length: 8 }, (_, i) =>
    b.post(`${issuer}/login`, { csrf, email: `stall-${i}@example.com`, password: "wrong password!" }));
  const t0 = Date.now();
  const ticks = [];
  const timer = setInterval(() => ticks.push(Date.now()), 5);
  await Promise.all(logins);
  clearInterval(timer);
  // With scryptSync the loop froze for each check in turn; on the thread
  // pool the timer keeps firing.
  const gaps = ticks.map((t, i) => t - (i ? ticks[i - 1] : t0));
  assert.ok(Math.max(...gaps) < 250, `event loop stalled ${Math.max(...gaps)} ms`);
});

test("two sign-ups for one email sent together make one account", async () => {
  const b1 = browser(), b2 = browser();
  const before = Object.keys(_internal.users()).length;       // emails are sealed at rest, so count accounts
  const rs = await Promise.all([register(b1, { email: "twice@example.com" }), register(b2, { email: "twice@example.com" })]);
  assert.deepEqual(rs.map(r => r.status).sort(), [303, 400]);
  assert.equal(Object.keys(_internal.users()).length - before, 1);
});

test("an over-long email at sign-in is refused and not kept in the failure record", async () => {
  const b = browser();
  const before = _internal.failures.size;
  const long = `${"a".repeat(60 * 1024)}@example.com`;
  const page = await (await b.go(`${issuer}/login`)).text();
  const r = await b.post(`${issuer}/login`, { csrf: b.field(page, "csrf"), email: long, password: "wrong password!" });
  assert.equal(r.status, 401);
  assert.equal(_internal.failures.size, before);
  assert.ok(![..._internal.failures.keys()].some(k => k.length > 254));
  // A normal unknown address is still counted.
  const page2 = await (await b.go(`${issuer}/login`)).text();
  await b.post(`${issuer}/login`, { csrf: b.field(page2, "csrf"), email: "nobody-here@example.com", password: "wrong password!" });
  assert.ok(_internal.failures.has("nobody-here@example.com"));
});

test("an over-long email is refused at once, at sign-up and sign-in", async () => {
  // The address pattern backtracked for seconds on this, stalling every request.
  const email = `a@${".".repeat(60000)}@`;
  const started = Date.now();
  assert.ok(validateRegistration({ name: "A", email, password: "0123456789" }).errors.length);
  assert.ok(Date.now() - started < 1000);
  const b = browser();
  for (let i = 0; i < 6; i++) {
    const page = await (await b.go(`${issuer}/login`)).text();
    const r = await b.post(`${issuer}/login`, { csrf: b.field(page, "csrf"), email: `${"x".repeat(300)}@example.com`, password: "wrong password!" });
    assert.equal(r.status, 401);          // never 429: nothing is remembered about it
  }
});

test("passwords are stored as scrypt hashes, never in the clear", () => {
  const users = JSON.parse(fs.readFileSync(path.join(dataDir, "users.json"), "utf8")).users;
  for (const u of Object.values(users)) {
    assert.match(u.password, /^scrypt\$/);
    assert.ok(!JSON.stringify(u).includes("correct horse battery"));
  }
  const h = hashPassword("another long password");
  assert.ok(checkPassword("another long password", h));
  assert.ok(!checkPassword("wrong", h));
});

test("the async password helpers agree with the sync ones", async () => {
  const h = await hashPasswordAsync("another long password");
  assert.match(h, /^scrypt\$16384\$8\$1\$/);
  assert.ok(checkPassword("another long password", h));
  assert.ok(await checkPasswordAsync("another long password", hashPassword("another long password")));
  assert.equal(await checkPasswordAsync("wrong", h), false);
  const [, N, r, p, salt] = h.split("$");
  for (const stored of [`scrypt$${N}$${r}$${p}$${salt}$`, `scrypt$3$${r}$${p}$${salt}$${"A".repeat(43)}`, "", undefined, null]) {
    assert.equal(await checkPasswordAsync("anything at all", stored), false, String(stored));
  }
});

test("a damaged password record never verifies and never throws", () => {
  const [, N, r, p, salt] = hashPassword("another long password").split("$");
  for (const stored of [
    `scrypt$${N}$${r}$${p}$${salt}$`,              // empty hash: would compare equal to an empty result
    `scrypt$${N}$${r}$${p}$$`,
    `scrypt$${N}$${r}$${p}`,
    `scrypt$3$${r}$${p}$${salt}$${"A".repeat(43)}`, // N not a power of two
    "", "plain-text-password", undefined, null,
  ]) {
    assert.equal(checkPassword("anything at all", stored), false, String(stored));
  }
});

test("registration rules", () => {
  assert.equal(validateRegistration({ name: "A", email: "a@b.co", password: "0123456789", confirm: "0123456789" }).errors.length, 0);
  assert.ok(validateRegistration({ name: "", email: "nope", password: "short", confirm: "x" }).errors.length >= 4);
  assert.ok(validateRegistration({ name: "A", email: "abcdefghij@b.co", password: "abcdefghij@b.co", confirm: "abcdefghij@b.co" }).errors.length >= 1);
});

test("pages cannot be framed by other sites", async () => {
  const r = await fetch(`${issuer}/login`);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("a malformed Basic client header is refused, not a server error", async () => {
  const r = await fetch(`${issuer}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded",
    Authorization: "Basic " + Buffer.from("scalvs:%E0%A4%A").toString("base64") }, body: "grant_type=authorization_code&code=x" });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "invalid_client");
});

test("a client secret may contain a colon", async () => {
  // Only the first colon separates id and secret (RFC 7617).
  const r = await fetch(`${issuer}/token`, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded",
    Authorization: "Basic " + Buffer.from("scalvs:s3cret-for-tests-only:extra").toString("base64") }, body: "grant_type=authorization_code&code=x" });
  assert.equal(r.status, 401);                         // wrong secret, so still refused
});

test("userinfo for a token whose account is gone is invalid_token, not a crash", async () => {
  _internal.accessTokens.set("orphan-token", { sub: "no-such-user", clientId: "scalvs", scope: "openid", exp: Date.now() + 60000 });
  const r = await fetch(`${issuer}/userinfo`, { headers: { Authorization: "Bearer orphan-token" } });
  assert.equal(r.status, 401);
  assert.equal((await r.json()).error, "invalid_token");
});

test("userinfo takes GET and POST, and answers the browser preflight of an allowed origin only", async () => {
  _internal.accessTokens.set("gone-soon", { sub: "no-such-user", clientId: "scalvs", scope: "openid", exp: Date.now() + 60000 });
  // POST is required by OIDC Core 5.3; without a valid token it is a 401, not a 404.
  const post = await fetch(`${issuer}/userinfo`, { method: "POST" });
  assert.equal(post.status, 401);
  assert.equal(post.headers.get("www-authenticate"), "Bearer");

  // Sending Authorization cross-origin makes the browser ask first.
  const preflight = origin => fetch(`${issuer}/userinfo`, { method: "OPTIONS",
    headers: { Origin: origin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization" } });
  const ok = await preflight(ALLOWED_ORIGIN);
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN);
  assert.equal(ok.headers.get("access-control-allow-methods"), "GET, POST");
  assert.match(ok.headers.get("access-control-allow-headers"), /\bAuthorization\b/);
  const no = await preflight("https://evil.example");
  assert.equal(no.headers.get("access-control-allow-origin"), null);
  assert.equal(no.headers.get("access-control-allow-headers"), null);
});

test("expired sessions, codes, tokens and old failures are swept", () => {
  const past = Date.now() - 1000;
  _internal.sessions.set("old-sid", { sub: "x", exp: past });
  _internal.codes.set("old-code", { exp: past });
  _internal.accessTokens.set("old-token", { exp: past });
  _internal.sessions.set("live-sid", { sub: "x", exp: Date.now() + 60 * 60 * 1000 });
  _internal.failures.set("old@example.com", [Date.now() - 16 * 60 * 1000]);
  _internal.sweep(Date.now() + 2 * 60 * 1000);          // past the once-a-minute throttle
  assert.ok(!_internal.sessions.has("old-sid"));
  assert.ok(!_internal.codes.has("old-code"));
  assert.ok(!_internal.accessTokens.has("old-token"));
  assert.ok(!_internal.failures.has("old@example.com"));
  assert.ok(_internal.sessions.has("live-sid"));
  _internal.sessions.delete("live-sid");
});

test("a client list that would fail open or fail later stops the server from starting", () => {
  const good = { client_id: "app", type: "confidential", secret: "x", redirect_uris: ["https://app.example/cb"] };
  checkClients([good, { client_id: "veil", type: "public", redirect_uris: ["http://localhost:1/cb"], allowed_origins: ["http://localhost:1"] }]);
  const bad = [
    ["not a list", { clients: "x" }, /must be a list/],
    ["typo'd type", [{ ...good, type: "Public" }], /type must be/],
    ["missing type", [{ ...good, type: undefined }], /type must be/],
    ["confidential, no secret", [{ ...good, secret: "" }], /needs a secret/],
    ["secret not a string", [{ ...good, secret: 42 }], /needs a secret/],
    ["no client_id", [{ ...good, client_id: "" }], /needs a client_id/],
    ["listed twice", [good, good], /listed twice/],
    ["no redirect_uris", [{ ...good, redirect_uris: undefined }], /redirect_uris/],
    ["empty redirect_uris", [{ ...good, redirect_uris: [] }], /redirect_uris/],
    ["relative redirect", [{ ...good, redirect_uris: ["/cb"] }], /bad address/],
    ["javascript: redirect", [{ ...good, redirect_uris: ["javascript:alert(1)"] }], /bad address/],
    ["credentials in a redirect", [{ ...good, redirect_uris: ["https://u:p@app.example/cb"] }], /bad address/],
    ["bad logout address", [{ ...good, post_logout_redirect_uris: [7] }], /bad address/],
    ["origins not a list", [{ ...good, allowed_origins: "https://app.example" }], /allowed_origins/],
    ["null entry", [null], /must be an object/],
  ];
  for (const [what, clients, message] of bad) {
    assert.throws(() => checkClients(Array.isArray(clients) ? clients : clients.clients), message, what);
  }
  const badDir = path.join(os.tmpdir(), `cid-bad-${process.pid}-${Date.now()}`);
  assert.throws(() => createCumulusID({ issuer: "http://localhost:1", dataDir: badDir, clients: [{ ...good, type: "Public" }] }),
                /type must be/);
  assert.equal(fs.existsSync(badDir), false);                  // refused before writing keys or secrets
});

test("prompt=none never shows a page, and prompt is a space-separated list", async () => {
  const auth = extra => `${issuer}/authorize?${new URLSearchParams({ response_type: "code", client_id: "scalvs",
    redirect_uri: APP_CB, scope: "openid", state: "st", ...extra })}`;
  const b = browser();

  // Not signed in: an app checking silently gets login_required, not a sign-in page.
  let r = await b.go(auth({ prompt: "none" }));
  assert.equal(r.status, 303);
  let loc = new URL(r.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, APP_CB);
  assert.equal(loc.searchParams.get("error"), "login_required");
  assert.equal(loc.searchParams.get("state"), "st");

  // Signed in: prompt=none issues a code straight away.
  await register(b, { email: "silent@example.com" });
  r = await b.go(auth({ prompt: "none" }));
  loc = new URL(r.headers.get("location"));
  assert.ok(loc.searchParams.get("code"));

  // "login consent" still asks for the password again.
  r = await b.go(auth({ prompt: "login consent" }));
  assert.equal(r.status, 200);
  assert.match(await r.text(), /name="password"/);

  // none together with anything else is invalid.
  r = await b.go(auth({ prompt: "none login" }));
  assert.equal(new URL(r.headers.get("location")).searchParams.get("error"), "invalid_request");
});

test("a token request whose body can't be read is invalid_request as JSON, readable by the browser client", async () => {
  // RFC 6749 5.2: token errors are JSON. Plain text (and no CORS header) left
  // VEIL's sign-in with a parse error instead of the reason.
  const post = (body, type = "application/json") => fetch(`${issuer}/token`, { method: "POST",
    headers: { "Content-Type": type, Origin: "http://localhost:9999" }, body });
  for (const r of [await post("{not json"), await post("[]"),
                   await post("code=" + "x".repeat(70 * 1024), "application/x-www-form-urlencoded")]) {
    assert.ok(r.status === 400 || r.status === 413, `status ${r.status}`);
    assert.equal((await r.json()).error, "invalid_request");
    assert.equal(r.headers.get("access-control-allow-origin"), "http://localhost:9999");
  }
  const other = await fetch(`${issuer}/token`, { method: "POST",
    headers: { "Content-Type": "application/json", Origin: "https://evil.example" }, body: "{not json" });
  assert.equal(other.headers.get("access-control-allow-origin"), null);
});

test("form and token fields that aren't text are client errors, never a 500 or a passing secret", async () => {
  const post = (p, body, headers = {}) => fetch(`${issuer}${p}`, { method: "POST", redirect: "manual",
    headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
  const odd = { toString: 1 };
  assert.equal((await post("/login", { csrf: odd, email: odd, password: odd })).status, 400);
  assert.equal((await post("/register", { csrf: odd, name: odd, email: odd, password: odd })).status, 400);
  const token = await post("/token", { grant_type: "authorization_code", client_id: "scalvs", client_secret: odd, code_verifier: odd });
  assert.equal(token.status, 401);
  assert.equal((await token.json()).error, "invalid_client");
  // An array holding the secret is not the secret.
  const array = await post("/token", { grant_type: "x", client_id: "scalvs", client_secret: ["s3cret-for-tests-only"] });
  assert.equal(array.status, 401);
});

test("a hand-edited users store: a missing table is created, a broken one stops start-up, a null entry doesn't break sign-in", async () => {
  const clients = [{ client_id: "veil-browser", name: "VEIL", type: "public", redirect_uris: [VEIL_CB] }];
  const make = users => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-store-"));
    fs.writeFileSync(path.join(dir, "users.json"), JSON.stringify(users === undefined ? {} : { users }));
    return () => createCumulusID({ issuer: "http://localhost:1", dataDir: dir, clients });
  };
  assert.throws(make(null), /"users" is not an object/);
  assert.throws(make("x"), /"users" is not an object/);
  make(undefined)();
  const p2 = await freePort();
  const { server: s2 } = createCumulusID({ issuer: `http://localhost:${p2}`, clients,
    dataDir: (() => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "cid-store-")); fs.writeFileSync(path.join(d, "users.json"), '{"users":{"broken":null}}'); return d; })() });
  await new Promise(r => s2.listen(p2, "127.0.0.1", r));
  try {
    const page = await fetch(`http://localhost:${p2}/login`);
    const cookie = page.headers.get("set-cookie").split(";")[0];
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())[1];
    const r = await fetch(`http://localhost:${p2}/login`, { method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ csrf, email: "nobody@example.com", password: "wrong password!" }).toString() });
    assert.equal(r.status, 401);
  } finally {
    s2.close();
    s2.closeAllConnections?.();
  }
});

test("with the at-rest key lost, a sealed account's email can't be taken by a second sign-up", async () => {
  const clients = [{ client_id: "veil-browser", name: "VEIL", type: "public", redirect_uris: [VEIL_CB] }];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-key-"));
  const key = crypto.randomBytes(64).toString("hex");
  const serve = async env => {
    const p = await freePort();
    const { server: s } = createCumulusID({ issuer: `http://localhost:${p}`, dataDir: dir, clients, env, log: { warn() {} } });
    await new Promise(r => s.listen(p, "127.0.0.1", r));
    return { s, base: `http://localhost:${p}` };
  };
  const signUp = async base => {
    const page = await fetch(`${base}/register`);
    const cookie = page.headers.get("set-cookie").split(";")[0];
    const csrf = /name="csrf" value="([^"]+)"/.exec(await page.text())[1];
    return fetch(`${base}/register`, { method: "POST", redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ csrf, name: "Ada", email: "lost-key@example.com", password: "correct horse battery", confirm: "correct horse battery" }).toString() });
  };
  const count = () => Object.keys(JSON.parse(fs.readFileSync(path.join(dir, "users.json"), "utf8")).users).length;
  const close = s => { s.close(); s.closeAllConnections?.(); };
  const a = await serve(k => (k === "INF512_MASTER_KEY" ? key : undefined));
  try { assert.equal((await signUp(a.base)).status, 303); } finally { close(a.s); }
  assert.equal(count(), 1);
  const b = await serve(() => undefined);
  const quiet = console.error;
  console.error = () => {};
  try {
    const r = await signUp(b.base);
    assert.ok(r.status >= 500, `status ${r.status}`);
  } finally { console.error = quiet; close(b.s); }
  assert.equal(count(), 1);
  // With the key back, the original account still owns the email: a second
  // sign-up is refused as a duplicate, and nothing new was written.
  const c = await serve(k => (k === "INF512_MASTER_KEY" ? key : undefined));
  try { assert.equal((await signUp(c.base)).status, 400); } finally { close(c.s); }
  assert.equal(count(), 1);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("signing in again replaces the browser's session; the old session id stops working", async () => {
  const b = browser();
  await register(b, { email: "rotate-a@example.com" });
  const old = b.jar.get("cid_sid");
  const page = await (await b.go(`${issuer}/login`)).text();
  const r = await b.post(`${issuer}/login`, { csrf: b.field(page, "csrf"), email: "rotate-a@example.com", password: "correct horse battery" });
  assert.equal(r.status, 303);
  assert.notEqual(b.jar.get("cid_sid"), old);
  assert.match(await (await b.go(`${issuer}/`)).text(), /rotate-a@example\.com/);
  const replay = browser();
  replay.jar.set("cid_sid", old);
  assert.doesNotMatch(await (await replay.go(`${issuer}/`)).text(), /rotate-a@example\.com/);
  // Registering a second account in the same browser also ends the first session.
  const first = b.jar.get("cid_sid");
  await register(b, { email: "rotate-b@example.com" });
  replay.jar.set("cid_sid", first);
  assert.doesNotMatch(await (await replay.go(`${issuer}/`)).text(), /rotate-a@example\.com/);
});

test("sign-out ends the session and returns only to a registered address", async () => {
  const b = browser();
  const r = await register(b, { email: "signout@example.com" });
  assert.equal(r.status, 303);
  const signedIn = await (await b.go(`${issuer}/`)).text();
  assert.match(signedIn, /signout@example\.com/);

  // An address the client didn't register (or another client's) is never used: back to the account page.
  const sid = b.jar.get("cid_sid");
  for (const q of ["post_logout_redirect_uri=https%3A%2F%2Fevil.example%2F&client_id=scalvs",
                   "post_logout_redirect_uri=http%3A%2F%2Flocalhost%3A9998%2F&client_id=veil-browser",
                   "post_logout_redirect_uri=http%3A%2F%2Flocalhost%3A9998%2F"]) {
    b.jar.set("cid_sid", sid);
    const out = await b.go(`${issuer}/logout?${q}`);
    assert.equal(out.status, 303);
    assert.equal(out.headers.get("location"), "/", q);
  }
  // The session is gone on the server, not just the cookie: replaying it shows the signed-out page.
  b.jar.set("cid_sid", sid);
  assert.doesNotMatch(await (await b.go(`${issuer}/`)).text(), /signout@example\.com/);

  const b2 = browser();
  await register(b2, { email: "signout2@example.com" });
  const back = await b2.go(`${issuer}/logout?post_logout_redirect_uri=${encodeURIComponent("http://localhost:9998/")}&client_id=scalvs`);
  assert.equal(back.headers.get("location"), "http://localhost:9998/");
  assert.equal(b2.jar.has("cid_sid"), false);
});

test("the token endpoint's CORS preflight answers only the clients' allowed origins", async () => {
  const pre = origin => fetch(`${issuer}/token`, { method: "OPTIONS", headers: { Origin: origin,
    "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
  const ok = await pre("http://localhost:9999");
  assert.equal(ok.status, 204);
  assert.equal(ok.headers.get("access-control-allow-origin"), "http://localhost:9999");
  assert.equal(ok.headers.get("access-control-allow-methods"), "POST");
  for (const origin of ["https://evil.example", "http://localhost:9998", "null"]) {
    const no = await pre(origin);
    assert.equal(no.status, 204);
    assert.equal(no.headers.get("access-control-allow-origin"), null, origin);
  }
});

test("password work past the cap is refused with 503 and not counted; it frees up once the queue drains", async () => {
  const p = await freePort();
  const iss = `http://localhost:${p}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-busy-"));
  const small = createCumulusID({ issuer: iss, dataDir: dir, maxPasswordWork: 2, clients: [
    { client_id: "veil-browser", name: "VEIL", type: "public", redirect_uris: [VEIL_CB] },
  ] });
  await new Promise(r => small.server.listen(p, "127.0.0.1", r));
  try {
    const b = browser();
    const csrf = b.field(await (await b.go(`${iss}/login`)).text(), "csrf");
    const logins = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      b.post(`${iss}/login`, { csrf, email: `busy-${i}@example.com`, password: "wrong password!" })));
    const statuses = logins.map(r => r.status);
    assert.ok(statuses.includes(503), String(statuses));
    assert.ok(statuses.filter(s => s === 401).length >= 2, String(statuses));
    assert.deepEqual([...new Set(statuses)].sort(), [401, 503]);
    const busyPage = await logins[statuses.indexOf(503)].text();
    assert.match(busyPage, /busy right now/);
    // A refused attempt never reached the password check and is not a failure.
    const failed = [...small._internal.failures.values()].reduce((n, list) => n + list.length, 0);
    assert.equal(failed, statuses.filter(s => s === 401).length);

    const regPage = await (await b.go(`${iss}/register`)).text();
    const rcsrf = b.field(regPage, "csrf");
    const regs = await Promise.all(Array.from({ length: 10 }, (_, i) => b.post(`${iss}/register`, {
      csrf: rcsrf, req: "", name: "Busy", email: `reg-${i}@example.com`, password: "correct horse battery", confirm: "correct horse battery" })));
    const rs = regs.map(r => r.status);
    assert.ok(rs.includes(503), String(rs));
    assert.equal(Object.keys(small._internal.users()).length, rs.filter(s => s === 303).length);

    // Everything has drained: the next attempt is checked as usual.
    const again = await b.post(`${iss}/login`, { csrf, email: "reg-0@example.com", password: "wrong password!" });
    assert.equal(again.status, 401);
  } finally {
    small.server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("max_age: a sign-in older than the app allows is asked again", async () => {
  const b = browser();
  const email = "max-age@example.com";
  await register(b, { email });
  const auth = extra => `${issuer}/authorize?${new URLSearchParams({ response_type: "code", client_id: "scalvs", redirect_uri: APP_CB,
    scope: "openid", state: "st", ...extra })}`;
  const back = r => new URL(r.headers.get("location")).searchParams;

  // Fresh enough: single sign-on still works. An empty value counts as absent.
  for (const max_age of ["3600", ""]) {
    const r = await b.go(auth({ max_age }));
    assert.equal(r.status, 303, `max_age=${max_age}`);
    assert.ok(back(r).get("code"));
  }
  // max_age=0 always means "sign in again".
  assert.equal((await b.go(auth({ max_age: "0" }))).status, 200);

  _internal.sessions.get(b.jar.get("cid_sid")).authTime -= 600;
  assert.equal(back(await b.go(auth({ max_age: "300", prompt: "none" }))).get("error"), "login_required");
  const page = await b.go(auth({ max_age: "300" }));
  assert.equal(page.status, 200);
  const html = await page.text();

  // Signing in on that page finishes the request with a new authentication time.
  const r = await b.post(`${issuer}/login`, { csrf: b.field(html, "csrf"), req: b.field(html, "req"), email, password: "correct horse battery" });
  assert.equal(r.status, 303);
  const code = back(r).get("code");
  assert.ok(code);
  assert.ok(Math.floor(Date.now() / 1000) - _internal.codes.get(code).authTime < 60);

  for (const max_age of ["-1", "1.5", "soon", "99999999999"]) {
    assert.equal(back(await b.go(auth({ max_age }))).get("error"), "invalid_request", max_age);
  }
});

test("Authorization scheme names are matched case-insensitively (RFC 9110)", async () => {
  _internal.accessTokens.set("scheme-case", { sub: "no-such-user", clientId: "veil-browser", scope: "openid", exp: Date.now() + 60000 });
  // A recognised token gets past the lookup, so the CORS header for its client is set.
  for (const scheme of ["Bearer", "bearer", "BEARER"]) {
    const r = await fetch(`${issuer}/userinfo`, { headers: { Authorization: `${scheme} scheme-case`, Origin: ALLOWED_ORIGIN } });
    assert.equal(r.headers.get("access-control-allow-origin"), ALLOWED_ORIGIN, scheme);
  }
  // Right client credentials pass authentication; the bogus code is then what is refused.
  for (const scheme of ["basic", "BASIC"]) {
    const r = await fetch(`${issuer}/token`, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded",
        Authorization: `${scheme} ` + Buffer.from("scalvs:s3cret-for-tests-only").toString("base64") },
      body: "grant_type=authorization_code&code=x" });
    assert.equal((await r.json()).error, "invalid_grant", scheme);
  }
});

test("a code_verifier for a code issued without a challenge is refused (PKCE downgrade)", async () => {
  const b = browser();
  await register(b, { email: "downgrade@example.com" });
  const q = new URLSearchParams({ response_type: "code", client_id: "scalvs", redirect_uri: APP_CB, scope: "openid" });
  const exchange = async extra => {
    const code = new URL((await b.go(`${issuer}/authorize?${q}`)).headers.get("location")).searchParams.get("code");
    return fetch(`${issuer}/token`, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Authorization: "Basic " + Buffer.from("scalvs:s3cret-for-tests-only").toString("base64") },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: APP_CB, ...extra }) });
  };
  const downgraded = await exchange({ code_verifier: "a".repeat(43) });
  assert.equal(downgraded.status, 400);
  assert.equal((await downgraded.json()).error, "invalid_grant");
  // A confidential client that never used PKCE still gets its tokens.
  assert.equal((await exchange({})).status, 200);
});

const changePassword = async (b, fields) => {
  const page = await (await b.go(`${issuer}/password`)).text();
  return b.post(`${issuer}/password`, { csrf: b.field(page, "csrf"), confirm: fields.password, ...fields });
};
const signIn = async (email, password) => {
  const b = browser();
  const page = await (await b.go(`${issuer}/login`)).text();
  const r = await b.post(`${issuer}/login`, { csrf: b.field(page, "csrf"), email, password });
  return { b, status: r.status };
};

test("changing the password replaces it and ends every other session and token", async () => {
  const email = "rotate@example.com";
  const mine = browser();
  await register(mine, { email });
  const other = (await signIn(email, "correct horse battery")).b;
  const sub = _internal.sessions.get(mine.jar.get("cid_sid")).sub;
  _internal.accessTokens.set("tok-rotate", { sub, clientId: "scalvs", scope: "openid", exp: Date.now() + 60000 });
  _internal.codes.set("code-rotate", { sub, exp: Date.now() + 60000 });
  const before = mine.jar.get("cid_sid");

  const r = await changePassword(mine, { current: "correct horse battery", password: "a brand new passphrase" });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Password changed/);
  assert.notEqual(mine.jar.get("cid_sid"), before);
  assert.equal(_internal.sessions.has(before), false);
  assert.match(await (await mine.go(`${issuer}/`)).text(), /rotate@example\.com/);
  assert.doesNotMatch(await (await other.go(`${issuer}/`)).text(), /rotate@example\.com/);
  assert.equal(_internal.accessTokens.has("tok-rotate"), false);
  assert.equal(_internal.codes.has("code-rotate"), false);
  assert.equal((await signIn(email, "correct horse battery")).status, 401);
  assert.equal((await signIn(email, "a brand new passphrase")).status, 303);
});

test("changing the password needs a session, a CSRF token, the current password and a valid new one", async () => {
  const email = "guarded@example.com";
  const anon = browser();
  const gate = await anon.go(`${issuer}/password`);
  assert.equal(gate.status, 303);
  assert.equal(gate.headers.get("location"), "/login");

  const b = browser();
  await register(b, { email });
  const good = { current: "correct horse battery", password: "a brand new passphrase", confirm: "a brand new passphrase" };
  assert.equal((await b.post(`${issuer}/password`, { ...good, csrf: "x".repeat(32) })).status, 400);
  for (const bad of [{ password: "short" }, { confirm: "something else entirely" }, { password: good.current }, { password: email }]) {
    assert.equal((await changePassword(b, { ...good, confirm: bad.password ?? good.password, ...bad })).status, 400, JSON.stringify(bad));
  }
  // Wrong guesses at the current password share the sign-in limit.
  for (let i = 0; i < 5; i++) assert.equal((await changePassword(b, { ...good, current: "wrong password here" })).status, 401);
  assert.equal((await changePassword(b, good)).status, 429);
  assert.equal((await signIn(email, good.current)).status, 429);
  _internal.failures.delete(email);
  assert.equal((await signIn(email, good.current)).status, 303, "nothing was changed");
});

test("sign-out sent by another site asks first, and the confirmation needs the CSRF token", async () => {
  const b = browser();
  await register(b, { email: "logout-csrf@example.com" });
  const sid = b.jar.get("cid_sid");
  const target = "http://localhost:9998/";
  const link = `${issuer}/logout?post_logout_redirect_uri=${encodeURIComponent(target)}&client_id=scalvs`;
  const cross = { headers: { "sec-fetch-site": "cross-site" } };

  const asked = await b.go(link, cross);
  assert.equal(asked.status, 200);
  assert.ok(_internal.sessions.has(sid), "another site must not end the session");
  assert.equal(b.jar.get("cid_sid"), sid);
  const page = await asked.text();
  assert.match(page, /<form method="post" action="\/logout">/);
  // The redirect after the form is subject to form-action.
  assert.match(asked.headers.get("content-security-policy"), /form-action [^;]*http:\/\/localhost:9998/);

  const fields = { csrf: b.field(page, "csrf"), client_id: b.field(page, "client_id"),
                   post_logout_redirect_uri: b.field(page, "post_logout_redirect_uri") };
  const forged = await b.post(`${issuer}/logout`, { ...fields, csrf: "x".repeat(32) });
  assert.equal(forged.status, 400);
  assert.ok(_internal.sessions.has(sid));

  const done = await b.post(`${issuer}/logout`, fields);
  assert.equal(done.status, 303);
  assert.equal(done.headers.get("location"), target);
  assert.ok(!_internal.sessions.has(sid));
  assert.equal(b.jar.get("cid_sid"), undefined);

  // With nothing to sign out, the app gets its visitor straight back.
  const none = await b.go(link, cross);
  assert.equal(none.status, 303);
  assert.equal(none.headers.get("location"), target);
});

test("a confirmed sign-out still returns only to a registered address", async () => {
  const b = browser();
  await register(b, { email: "logout-evil@example.com" });
  const asked = await b.go(`${issuer}/logout?post_logout_redirect_uri=https%3A%2F%2Fevil.example%2F&client_id=scalvs`,
    { headers: { "sec-fetch-site": "cross-site" } });
  const page = await asked.text();
  assert.doesNotMatch(page, /evil\.example/);
  const done = await b.post(`${issuer}/logout`, { csrf: b.field(page, "csrf"), client_id: "scalvs",
                                                  post_logout_redirect_uri: "https://evil.example/" });
  assert.equal(done.headers.get("location"), "/");
});

// A sibling subdomain can plant a CSRF cookie for the parent domain, so it can
// know both halves of the double-submit token. The browser still says where the
// form was sent from.
test("a form sent from another site is refused even with a matching CSRF token", async () => {
  const b = browser();
  const email = "planted@example.com", password = "correct horse battery";
  await register(b, { email });
  b.jar.clear();
  const token = "planted-token-planted-token";
  b.jar.set("cid_csrf", token);
  const send = (where, fields, site) => b.go(`${issuer}${where}`, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...(site ? { "sec-fetch-site": site } : {}) },
    body: new URLSearchParams({ csrf: token, ...fields }).toString() });

  const before = Object.keys(_internal.users()).length;
  for (const site of ["same-site", "cross-site"]) {
    const signIn = await send("/login", { email, password }, site);
    assert.equal(signIn.status, 400, `/login from ${site}`);
    assert.equal(b.jar.get("cid_sid"), undefined, "no session may be opened");
    const signUp = await send("/register", { name: "Mallory", email: `mallory-${site}@example.com`, password, confirm: password }, site);
    assert.equal(signUp.status, 400, `/register from ${site}`);
  }
  assert.equal(Object.keys(_internal.users()).length, before, "no account may be created");

  // The form's own page, and browsers that send no header, still work.
  for (const site of ["same-origin", "none", undefined]) {
    b.jar.delete("cid_sid");
    assert.equal((await send("/login", { email, password }, site)).status, 303, `/login from ${site}`);
  }
  const sid = b.jar.get("cid_sid");
  for (const site of ["same-site", "cross-site"]) {
    const change = await send("/password", { current: password, password: "another long password", confirm: "another long password" }, site);
    assert.equal(change.status, 400, `/password from ${site}`);
    assert.equal((await send("/logout", {}, site)).status, 400, `/logout from ${site}`);
    assert.ok(_internal.sessions.has(sid), "the session must stay");
  }
});

// A server of its own on a free port, for tests that need other settings.
async function ownServer(options = {}) {
  const p = await freePort();
  const base = `http://localhost:${p}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-own-"));
  const own = createCumulusID({ issuer: base, dataDir: dir, clients: [], ...options });
  await new Promise(r => own.server.listen(p, "127.0.0.1", r));
  const signUp = async (email, headers = {}, password = "long enough password") => {
    const b = browser();
    const page = await (await b.go(`${base}/register`)).text();
    return b.go(`${base}/register`, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams({ csrf: b.field(page, "csrf"), name: "N", email, password, confirm: password }).toString() });
  };
  const close = () => { own.server.close(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { ...own, signUp, close };
}

test("sign-ups from one address are limited, without saying which emails exist", async (t) => {
  const s = await ownServer();
  t.after(s.close);
  // A form with mistakes is not counted.
  assert.equal((await s.signUp("short@example.com", {}, "short")).status, 400);
  assert.equal((await s.signUp("first@example.com")).status, 303);
  // Asking about a taken address counts, like any other sign-up.
  assert.equal((await s.signUp("first@example.com")).status, 400);
  for (let i = 0; i < 18; i++) assert.equal((await s.signUp(`n${i}@example.com`)).status, 303);
  for (const email of ["one-more@example.com", "first@example.com"]) {
    // Without trustProxy a made-up X-Forwarded-For earns no fresh limit.
    const r = await s.signUp(email, { "X-Forwarded-For": "203.0.113.9" });
    assert.equal(r.status, 429);
    const page = await r.text();
    assert.match(page, /Too many sign-ups/);
    assert.doesNotMatch(page, /already a Cumulus/);
  }
  assert.equal(Object.keys(s._internal.users()).length, 19);
  s._internal.sweep(Date.now() + 61 * 60 * 1000);
  assert.equal(s._internal.signups.size, 0);
});

test("behind a trusted proxy each forwarded address has its own sign-up limit", async (t) => {
  const s = await ownServer({ trustProxy: true, maxSignups: 1 });
  t.after(s.close);
  const from = a => ({ "X-Forwarded-For": a });
  assert.equal((await s.signUp("a@example.com", from("198.51.100.1"))).status, 303);
  assert.equal((await s.signUp("b@example.com", from("198.51.100.1"))).status, 429);
  // Only the last entry, the one the proxy added, counts.
  assert.equal((await s.signUp("c@example.com", from("9.9.9.9, 198.51.100.1"))).status, 429);
  assert.equal((await s.signUp("d@example.com", from("198.51.100.2"))).status, 303);
});

test("sign-ups sent all at once cannot pass the limit", async (t) => {
  const s = await ownServer({ maxSignups: 3 });
  t.after(s.close);
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => s.signUp(`burst${i}@example.com`)));
  assert.deepEqual(rs.map(r => r.status).sort(), [303, 303, 303, 429, 429, 429, 429, 429]);
});

async function signInAs(s, email, password, headers = {}) {
  const b = browser();
  const page = await (await b.go(`${s.issuer}/login`)).text();
  return b.go(`${s.issuer}/login`, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams({ csrf: b.field(page, "csrf"), req: "", email, password }).toString() });
}

test("failed sign-ins from one address are limited across emails", async (t) => {
  const s = await ownServer({ maxAddressFailures: 3 });
  t.after(s.close);
  await s.signUp("own@example.com");
  assert.equal((await signInAs(s, "v1@example.com", "password123")).status, 401);
  assert.equal((await signInAs(s, "v2@example.com", "password123")).status, 401);
  // A correct sign-in is not counted, and does not wipe the earlier guesses.
  assert.equal((await signInAs(s, "own@example.com", "long enough password")).status, 303);
  assert.equal((await signInAs(s, "v3@example.com", "password123")).status, 401);
  for (const [email, password] of [["v4@example.com", "password123"], ["own@example.com", "long enough password"]]) {
    // Without trustProxy a made-up X-Forwarded-For earns no fresh limit.
    const r = await signInAs(s, email, password, { "X-Forwarded-For": "203.0.113.9" });
    assert.equal(r.status, 429);
    assert.match(await r.text(), /Too many failed sign-ins/);
  }
  assert.equal(s._internal.failures.has("v4@example.com"), false);
  s._internal.sweep(Date.now() + 16 * 60 * 1000);
  assert.equal(s._internal.addressFailures.size, 0);
});

test("failed sign-ins sent all at once cannot pass the address limit", async (t) => {
  const s = await ownServer({ maxAddressFailures: 3 });
  t.after(s.close);
  const rs = await Promise.all(Array.from({ length: 8 }, (_, i) => signInAs(s, `g${i}@example.com`, "password123")));
  assert.deepEqual(rs.map(r => r.status).sort(), [401, 401, 401, 429, 429, 429, 429, 429]);
});

// A sibling subdomain can set cookies for the parent domain, but never one
// whose name starts with "__Host-". So an https Cumulus://ID reads only those.
test("on an https issuer the cookies are host-only and plain-named ones are ignored", async t => {
  const own = createCumulusID({ issuer: "https://id.example.test", dataDir: fs.mkdtempSync(path.join(os.tmpdir(), "cid-host-")), clients: [] });
  await new Promise(r => own.server.listen(0, "127.0.0.1", r));
  t.after(() => own.server.close());
  const base = `http://localhost:${own.server.address().port}`;
  const b = browser();

  const first = await b.go(`${base}/register`);
  const [csrfCookie] = first.headers.getSetCookie();
  assert.match(csrfCookie, /^__Host-cid_csrf=[^;]+; Path=\/;/);
  assert.match(csrfCookie, /; Secure/);
  assert.doesNotMatch(csrfCookie, /Domain=/i);
  const csrf = b.field(await first.text(), "csrf");
  const password = "correct horse battery";
  const fields = { csrf, name: "Ada", email: "host@example.com", password, confirm: password };

  // A token planted under the plain name is not the form's other half.
  const planted = browser();
  planted.jar.set("cid_csrf", csrf);
  assert.equal((await planted.post(`${base}/register`, fields)).status, 400);

  const done = await b.post(`${base}/register`, fields);
  assert.equal(done.status, 303);
  assert.ok(done.headers.getSetCookie().some(c => /^__Host-cid_sid=[^;]+; Path=\/;.*; Secure/.test(c)));
  const sid = b.jar.get("__Host-cid_sid");
  assert.match(await (await b.go(`${base}/`)).text(), /Your account/);

  // Someone else's session planted under the plain name signs nobody in.
  const victim = browser();
  victim.jar.set("cid_sid", sid);
  assert.doesNotMatch(await (await victim.go(`${base}/`)).text(), /Your account/);

  const out = await b.go(`${base}/logout`);
  assert.ok(out.headers.getSetCookie().some(c => /^__Host-cid_sid=;.*Max-Age=0.*; Secure/.test(c)));
  assert.equal(own._internal.sessions.has(sid), false);
});

const deleteAccount = async (b, current) => {
  const page = await (await b.go(`${issuer}/delete-account`)).text();
  return b.post(`${issuer}/delete-account`, { csrf: b.field(page, "csrf"), current });
};

test("deleting the account removes it from disk and ends its sessions, codes and tokens", async () => {
  const email = "leaving@example.com", password = "correct horse battery";
  const mine = browser();
  await register(mine, { email });
  const other = (await signIn(email, password)).b;
  const sid = mine.jar.get("cid_sid");
  const sub = _internal.sessions.get(sid).sub;
  _internal.accessTokens.set("tok-leave", { sub, clientId: "scalvs", scope: "openid", exp: Date.now() + 60000 });
  _internal.codes.set("code-leave", { sub, exp: Date.now() + 60000 });
  assert.match(await (await mine.go(`${issuer}/`)).text(), /href="\/delete-account"/);

  const r = await deleteAccount(mine, password);
  assert.equal(r.status, 200);
  assert.match(await r.text(), /Account deleted/);
  assert.equal(mine.jar.get("cid_sid"), undefined);
  assert.equal(Object.hasOwn(_internal.users(), sub), false);
  assert.equal(Object.hasOwn(JSON.parse(fs.readFileSync(path.join(dataDir, "users.json"), "utf8")).users, sub), false);
  assert.equal(_internal.sessions.has(sid), false);
  assert.equal(_internal.sessions.has(other.jar.get("cid_sid")), false);
  assert.equal(_internal.accessTokens.has("tok-leave"), false);
  assert.equal(_internal.codes.has("code-leave"), false);
  assert.equal((await signIn(email, password)).status, 401);
  // The address is free again, for a new account with a new subject.
  const again = browser();
  assert.equal((await register(again, { email })).status, 303);
  assert.notEqual(_internal.sessions.get(again.jar.get("cid_sid")).sub, sub);
});

test("deleting the account needs a session, a CSRF token, the password and this site's form", async () => {
  const anon = browser();
  const gate = await anon.go(`${issuer}/delete-account`);
  assert.equal(gate.status, 303);
  assert.equal(gate.headers.get("location"), "/login");

  const email = "staying@example.com", password = "correct horse battery";
  const b = browser();
  await register(b, { email });
  const sub = _internal.sessions.get(b.jar.get("cid_sid")).sub;
  assert.equal((await b.post(`${issuer}/delete-account`, { current: password, csrf: "x".repeat(32) })).status, 400);
  const csrf = b.jar.get("cid_csrf");
  const sibling = await b.go(`${issuer}/delete-account`, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "sec-fetch-site": "same-site" },
    body: new URLSearchParams({ csrf, current: password }).toString() });
  assert.equal(sibling.status, 400);
  for (let i = 0; i < 5; i++) assert.equal((await deleteAccount(b, "wrong password here")).status, 401);
  assert.equal((await deleteAccount(b, password)).status, 429);
  assert.ok(Object.hasOwn(_internal.users(), sub), "nothing was deleted");
  _internal.failures.delete(email);
});

test("a sign-in being checked while the account is deleted opens no session", async () => {
  const email = "racing@example.com", password = "correct horse battery";
  const b = browser();
  await register(b, { email });
  const sub = _internal.sessions.get(b.jar.get("cid_sid")).sub;
  const late = browser();
  const page = await (await late.go(`${issuer}/login`)).text();
  const pending = late.post(`${issuer}/login`, { csrf: late.field(page, "csrf"), email, password });
  // The attempt is recorded just before the password check starts.
  while (!_internal.failures.get(email)?.length) await new Promise(r => setImmediate(r));
  delete _internal.users()[sub];
  assert.equal((await pending).status, 401);
  assert.equal(late.jar.get("cid_sid"), undefined);
});

test("deleting an account tells each app that asked, and retries one that can't be reached", async () => {
  const p = await freePort(), own = `http://localhost:${p}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-notice-"));
  const sent = [];
  let up = false;
  const service = createCumulusID({ issuer: own, dataDir: dir, log: { warn() {}, error() {} },
    fetchImpl: async (uri, init) => {
      sent.push({ uri, token: new URLSearchParams(init.body).get("logout_token"), redirect: init.redirect });
      return new Response(null, { status: up ? 200 : 503 });
    },
    clients: [
      { client_id: "cndctr", name: "/CNDCTR/", type: "confidential", secret: "s3cret-for-tests-only", redirect_uris: [APP_CB],
        backchannel_logout_uri: "http://localhost:9998/auth/backchannel-logout" },
      { client_id: "veil-browser", name: "VEIL", type: "public", redirect_uris: [VEIL_CB] },
    ] });
  await new Promise(r => service.server.listen(p, "127.0.0.1", r));
  try {
    const b = browser();
    const form = await (await b.go(`${own}/register`)).text();
    const password = "correct horse battery";
    await b.post(`${own}/register`, { csrf: b.field(form, "csrf"), name: "Ada", email: "gone@example.com", password, confirm: password });
    const sub = service._internal.sessions.get(b.jar.get("cid_sid")).sub;
    const page = await (await b.go(`${own}/delete-account`)).text();
    assert.match(page, /cancels your scheduled tasks/);
    assert.equal((await b.post(`${own}/delete-account`, { csrf: b.field(page, "csrf"), current: password })).status, 200);
    await service._internal.deliverNotices();
    const stored = () => Object.values(JSON.parse(fs.readFileSync(path.join(dir, "users.json"), "utf8")).notices);
    assert.deepEqual(stored().map(n => [n.sub, n.clientId]), [[sub, "cndctr"]]);
    assert.ok(sent.length >= 1);
    assert.equal(sent[0].uri, "http://localhost:9998/auth/backchannel-logout");
    assert.equal(sent[0].redirect, "error");
    const jwks = await (await fetch(`${own}/jwks.json`)).json();
    const claims = verifyJwt(sent[0].token, jwks, { issuer: own, audience: "cndctr" });
    assert.equal(claims.sub, sub);
    assert.equal(claims.nonce, undefined);
    assert.ok(Object.hasOwn(claims.events, "urn:infinitum:event:account-deleted"));
    up = true;
    await service._internal.deliverNotices();
    assert.deepEqual(stored(), []);
  } finally { service.server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a client's back-channel logout address is checked at start-up", () => {
  const client = { client_id: "a", type: "public", redirect_uris: [VEIL_CB] };
  assert.doesNotThrow(() => checkClients([{ ...client, backchannel_logout_uri: "https://a.example/auth/backchannel-logout" }]));
  for (const bad of ["ftp://a.example/", "not an address", "", ["https://a.example/"]]) {
    assert.throws(() => checkClients([{ ...client, backchannel_logout_uri: bad }]), /backchannel_logout_uri/);
  }
});

test("changing the password signs the account out of the apps, keeps their tasks, and a new sign-in works", async () => {
  const p = await freePort(), appPort = await freePort();
  const own = `http://localhost:${p}`, appUrl = `http://localhost:${appPort}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-epoch-")), appData = fs.mkdtempSync(path.join(os.tmpdir(), "cid-epoch-app-"));
  const service = createCumulusID({ issuer: own, dataDir: dir, clients: [
    { client_id: "cndctr", name: "/CNDCTR/", type: "confidential", secret: "s3cret-for-tests-only", redirect_uris: [`${appUrl}/auth/callback`],
      backchannel_logout_uri: `${appUrl}/auth/backchannel-logout` },
  ] });
  await new Promise(r => service.server.listen(p, "127.0.0.1", r));
  const app = createConductor({ publicUrl: appUrl, issuer: own, clientSecret: "s3cret-for-tests-only", dataDir: appData, tickMs: 0 });
  await listen(app.server, appPort);
  const stored = () => JSON.parse(fs.readFileSync(path.join(dir, "users.json"), "utf8"));
  try {
    const b = browser();
    const form = await (await b.go(`${own}/register`)).text();
    const password = "correct horse battery";
    await b.post(`${own}/register`, { csrf: b.field(form, "csrf"), name: "Ada", email: "epoch@example.com", password, confirm: password });
    const appSignIn = async () => {
      const toCid = await b.go(`${appUrl}/auth/login`);
      const back = await b.go(toCid.headers.get("location"));
      assert.equal((await b.go(back.headers.get("location"))).status, 303);
      return b.jar.get("app_session_cndctr");
    };
    const me = async session => (await (await fetch(`${appUrl}/api/me`, { headers: { Cookie: `app_session_cndctr=${session}` } })).json()).user;
    const before = await appSignIn();
    const { sub } = await me(before);
    await app.run(app.account(sub), "every day at 9 remind me to stretch");

    const page = await (await b.go(`${own}/password`)).text();
    assert.match(page, /apps are told to sign you out/);
    const next = "a brand new passphrase";
    assert.equal((await b.post(`${own}/password`, { csrf: b.field(page, "csrf"), current: password, password: next, confirm: next })).status, 200);
    await service._internal.deliverNotices();
    assert.deepEqual(Object.values(stored().notices), []);
    assert.equal(await me(before), null);
    assert.equal(app.account(sub).tasks.length, 1);

    const after = await appSignIn();
    assert.equal((await me(after)).sub, sub);
    assert.equal(await me(before), null);
  } finally {
    service.server.close(); app.server.close(); app.stop();
    fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(appData, { recursive: true, force: true });
  }
});

test("a password-change notice is given up on once no app session from before can be left", async () => {
  const p = await freePort(), own = `http://localhost:${p}`, dir = fs.mkdtempSync(path.join(os.tmpdir(), "cid-old-notice-"));
  const hour = 60 * 60 * 1000;
  fs.writeFileSync(path.join(dir, "users.json"), JSON.stringify({ users: {}, notices: {
    stale: { sub: "a", clientId: "cndctr", at: Date.now() - 14 * hour, epoch: 1 },
    fresh: { sub: "b", clientId: "cndctr", at: Date.now() - hour, epoch: 1 },
    deletion: { sub: "c", clientId: "cndctr", at: Date.now() - 14 * hour },
  } }));
  const sent = [];
  const service = createCumulusID({ issuer: own, dataDir: dir, log: { warn() {}, error() {} },
    fetchImpl: async (uri, init) => {
      sent.push(new URLSearchParams(init.body).get("logout_token"));
      return new Response(null, { status: 503 });
    },
    clients: [{ client_id: "cndctr", name: "/CNDCTR/", type: "confidential", secret: "s3cret-for-tests-only", redirect_uris: [APP_CB],
      backchannel_logout_uri: "http://localhost:9998/auth/backchannel-logout" }] });
  try {
    await service._internal.deliverNotices();
    const left = JSON.parse(fs.readFileSync(path.join(dir, "users.json"), "utf8")).notices;
    assert.deepEqual(Object.keys(left).sort(), ["deletion", "fresh"]);
    assert.equal(sent.length, 2);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
