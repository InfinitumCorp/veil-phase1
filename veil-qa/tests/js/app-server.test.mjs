// The common side-panel app server (infinitum-common/app-server.mjs): page
// serving, shared /static/common/ assets, /api/me and the "Sign in with
// Cumulus://ID" routes, exercised over real HTTP on an ephemeral port.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const here = path.dirname(url.fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const load = rel => import(url.pathToFileURL(path.join(root, rel)).href);
const { createInfinitumApp } = await load("infinitum-common/app-server.mjs");
const { signer, persistentSecret } = await load("infinitum-common/http.mjs");

const issuer = "https://id.example.test";

async function startApp(t, extra = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "app-server-test-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const staticDir = path.join(tmp, "static");
  const dataDir = path.join(tmp, "data");
  fs.mkdirSync(staticDir);
  fs.writeFileSync(path.join(staticDir, "index.html"), "<!doctype html><title>Test app</title>");
  fs.writeFileSync(path.join(staticDir, "page.js"), "console.log(1)");
  const { server, auth } = createInfinitumApp({
    name: "test-app", publicUrl: "http://127.0.0.1:1", issuer, clientId: "testapp", clientSecret: "s3cret",
    dataDir, staticDir, fetchImpl: async () => { throw new Error("no network in tests"); }, ...extra,
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const get = (p, init = {}) => fetch(base + p, { redirect: "manual", ...init });
  // Sign a session cookie the way the callback does, with the app's own secret.
  const box = signer(persistentSecret(dataDir, "cookie-secret"));
  const session = (claims, exp = Date.now() + 60_000) =>
    `app_session_testapp=${box.sign({ typ: "app_session", exp, ...claims })}`;
  return { base, get, auth, session, dataDir };
}

test("GET / serves the app's index.html with the security headers", async t => {
  const { get } = await startApp(t);
  const r = await get("/");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /^text\/html/);
  assert.match(await r.text(), /<title>Test app<\/title>/);
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
});

test("frameAncestors is passed through to the Content-Security-Policy", async t => {
  const { get } = await startApp(t, { frameAncestors: "'self' chrome-extension:" });
  const r = await get("/api/me");
  assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'self' chrome-extension:/);
});

test("/api/me is null when signed out and gives the user for a valid session", async t => {
  const { get, session } = await startApp(t);
  let r = await get("/api/me");
  assert.equal(r.status, 200);
  assert.match(r.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await r.json(), { user: null });

  r = await get("/api/me", { headers: { cookie: session({ sub: "u1", name: "Ada", email: "ada@example.test" }) } });
  assert.deepEqual(await r.json(), { user: { sub: "u1", name: "Ada", email: "ada@example.test" } });
});

test("/api/me ignores tampered, expired, foreign-typed and other apps' sessions", async t => {
  const { get, session } = await startApp(t);
  const me = async cookie => (await (await get("/api/me", { headers: { cookie } })).json()).user;

  const good = session({ sub: "u1" });
  const [value, mac] = good.split("=")[1].split(".");
  const forged = Buffer.from(JSON.stringify({ typ: "app_session", sub: "admin", exp: Date.now() + 60_000 })).toString("base64url");
  assert.equal(await me(`app_session_testapp=${forged}.${mac}`), null, "payload swapped under an old MAC");
  assert.equal(await me(`app_session_testapp=${value}.${mac.slice(0, -2)}xx`), null, "bad MAC");
  assert.equal(await me(session({ sub: "u1" }, Date.now() - 1000)), null, "expired");
  assert.equal(await me(session({ sub: "u1", typ: "cid_tx" })), null, "a sign-in transaction is not a session");
  assert.equal(await me(session({ sub: "" })), null, "empty subject");
  assert.equal(await me(good.replace("app_session_testapp", "app_session_otherapp")), null, "another app's cookie name");
});

test("the session cookie secret persists across restarts and is private", async t => {
  const { dataDir } = await startApp(t);
  const file = path.join(dataDir, "cookie-secret");
  assert.ok(fs.existsSync(file));
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o077, 0, "cookie secret must not be group/world readable");
    assert.equal(fs.statSync(dataDir).mode & 0o077, 0, "new data dir must be 0700");
  }
  const before = fs.readFileSync(file, "utf8");
  persistentSecret(dataDir, "cookie-secret");
  assert.equal(fs.readFileSync(file, "utf8"), before);
});

test("/static/common/ serves the shared assets and nothing else", async t => {
  const { get } = await startApp(t);
  const css = await get("/static/common/app.css");
  assert.equal(css.status, 200);
  assert.equal(css.headers.get("content-type"), "text/css");
  const js = await get("/static/common/panel.js");
  assert.equal(js.status, 200);
  assert.equal(js.headers.get("content-type"), "text/javascript");

  for (const p of ["/static/common/missing.css", "/static/common/.env", "/static/common/..",
                   "/static/common/%2e%2e%2fapp-server.mjs", "/static/common/..%2fhttp.mjs",
                   "/static/common/sub/app.css"]) {
    const r = await get(p);
    assert.equal(r.status, 404, p);
    await r.arrayBuffer();
  }
});

test("the app's own /static/ files are served, but not its dotfiles", async t => {
  const { get } = await startApp(t);
  const r = await get("/static/page.js");
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "console.log(1)");
  const dot = await get("/static/.env");
  assert.equal(dot.status, 404);
});

test("/auth/login redirects to Cumulus://ID with PKCE and the app's callback URL", async t => {
  const { get } = await startApp(t);
  const r = await get("/auth/login");
  assert.equal(r.status, 303);
  const loc = new URL(r.headers.get("location"));
  assert.equal(loc.origin + loc.pathname, `${issuer}/authorize`);
  assert.equal(loc.searchParams.get("client_id"), "testapp");
  assert.equal(loc.searchParams.get("redirect_uri"), "http://127.0.0.1:1/auth/callback");
  assert.equal(loc.searchParams.get("code_challenge_method"), "S256");
  assert.ok(loc.searchParams.get("state"));
  const setCookie = r.headers.get("set-cookie");
  assert.match(setCookie, /^cid_tx_testapp=/);
  assert.match(setCookie, /HttpOnly/i);
  assert.doesNotMatch(setCookie, /Secure/, "plain-http publicUrl must not set Secure");
});

test("an https publicUrl marks the sign-in cookies Secure", async t => {
  const { get } = await startApp(t, { publicUrl: "https://app.example.test" });
  const r = await get("/auth/login");
  assert.equal(new URL(r.headers.get("location")).searchParams.get("redirect_uri"), "https://app.example.test/auth/callback");
  assert.match(r.headers.get("set-cookie"), /Secure/);
});

test("/auth/callback without a sign-in in progress fails cleanly and starts no session", async t => {
  const { get } = await startApp(t);
  const r = await get("/auth/callback?code=c&state=made-up");
  assert.equal(r.status, 400);
  assert.match(await r.text(), /Sign-in failed/);
  assert.equal(r.headers.get("set-cookie"), null);
});

test("/auth/logout clears the session, but not when another site triggers it", async t => {
  const { get } = await startApp(t);
  let r = await get("/auth/logout", { headers: { "sec-fetch-site": "same-origin" } });
  assert.equal(r.status, 303);
  assert.match(r.headers.get("set-cookie"), /^app_session_testapp=;.*Max-Age=0/);
  r = await get("/auth/logout", { headers: { "sec-fetch-site": "cross-site" } });
  assert.equal(r.status, 303);
  assert.equal(r.headers.get("set-cookie"), null);
});

test("extra routes get the auth helper and can see the signed-in user", async t => {
  const { get, session } = await startApp(t, {
    routes: ({ auth }) => [{
      method: "GET", path: "/api/whoami",
      handler: (req, res, ctx) => { res.writeHead(200, { "Content-Type": "text/plain" }); res.end(auth.user(ctx)?.sub ?? "nobody"); },
    }],
  });
  assert.equal(await (await get("/api/whoami")).text(), "nobody");
  assert.equal(await (await get("/api/whoami", { headers: { cookie: session({ sub: "u7" }) } })).text(), "u7");
  const r = await get("/api/nope");
  assert.equal(r.status, 404);
});

test("HEAD is answered for GET routes, and unknown methods are 404", async t => {
  const { get } = await startApp(t);
  const head = await get("/api/me", { method: "HEAD" });
  assert.equal(head.status, 200);
  const post = await get("/api/me", { method: "POST" });
  assert.equal(post.status, 404);
});

test("a missing client secret is refused at startup", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "app-server-test-"));
  try {
    assert.throws(() => createInfinitumApp({
      name: "x", publicUrl: "http://127.0.0.1:1", issuer, clientId: "x", clientSecret: undefined,
      dataDir: path.join(tmp, "d"), staticDir: tmp,
    }), /no client secret/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("an https app reads and writes only host-only cookies", async t => {
  const { get, session } = await startApp(t, { publicUrl: "https://app.example.test" });
  const login = await get("/auth/login");
  assert.match(login.headers.get("set-cookie"), /^__Host-cid_tx_testapp=[^;]+; Path=\/;.*; Secure/);

  const signed = session({ sub: "u1", name: "Ada", email: "ada@example.com" });
  const me = async cookie => (await (await get("/api/me", { headers: { Cookie: cookie } })).json()).user;
  // A sibling subdomain can plant the plain name (with a session of its own).
  assert.equal(await me(signed), null);
  assert.equal((await me(`__Host-${signed}`)).sub, "u1");

  const out = await get("/auth/logout", { headers: { "sec-fetch-site": "same-origin" } });
  assert.match(out.headers.get("set-cookie"), /^__Host-app_session_testapp=;.*Max-Age=0.*; Secure/);
});
