// Tests for infinitum-common/http.mjs, run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const root = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const { redirect, createApp, send, signer, readBody, json, jsonStore, persistentSecret, listen } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);

/** Send one raw request line (Node's client would refuse these) and return the response text. */
function rawRequest(port, target) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, "127.0.0.1", () => {
      sock.write(`GET ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let out = "";
    sock.on("data", d => { out += d; });
    sock.on("end", () => resolve(out));
    sock.on("error", reject);
  });
}

async function withApp(fn) {
  const server = createApp({ name: "t", log: false, routes: [
    { method: "GET", path: "/", handler: (req, res) => send(res, 200, "home") },
  ] });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try { await fn(server.address().port); } finally { await new Promise(r => server.close(r)); }
}

test("odd request targets get a 4xx and the server keeps serving", async () => {
  const rejections = [];
  const onRejection = e => rejections.push(e);
  process.on("unhandledRejection", onRejection);
  try {
    await withApp(async port => {
      for (const target of ["//[", "//%", "//a:b@[x"]) {
        const res = await rawRequest(port, target);
        assert.match(res, /^HTTP\/1\.1 4\d\d /, target);
        assert.match(res, /X-Content-Type-Options: nosniff/i);
      }
      // "//host/path" is a path on this server, never a different host.
      assert.match(await rawRequest(port, "//evil/"), /^HTTP\/1\.1 404 /);
      assert.match(await rawRequest(port, "/"), /^HTTP\/1\.1 200 [\s\S]*\r\nhome\r\n/);
    });
  } finally {
    process.off("unhandledRejection", onRejection);
  }
  assert.deepEqual(rejections, []);
});

test("signed values with extra dot-separated parts are rejected", () => {
  const s = signer("k");
  const token = s.sign({ a: 1 });
  assert.deepEqual(s.verify(token), { a: 1 });
  assert.equal(s.verify(`${token}.extra`), null);
  assert.equal(s.verify("nodot"), null);
});

test("signer.verify only returns signed objects and refuses oversized tokens", () => {
  const s = signer("k");
  assert.equal(s.verify(s.sign(5)), null);
  assert.equal(s.verify(s.sign([1])), null);
  assert.equal(s.verify(s.sign(null)), null);
  assert.deepEqual(s.verify(s.sign({ ok: true })), { ok: true });
  assert.equal(s.verify(s.sign({ pad: "x".repeat(9000) })), null);
});

test("a JSON body must be an object: null, numbers and arrays are a 400, not a handler crash", async () => {
  const server = createApp({ name: "t", log: false, routes: [
    { method: "POST", path: "/echo", handler: async (req, res) => {
      const body = await readBody(req);
      json(res, 200, { name: body.name ?? null });
    } },
  ] });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const post = body => fetch(`http://127.0.0.1:${port}/echo`, { method: "POST", headers: { "Content-Type": "application/json" }, body });
    for (const body of ["null", "5", "\"x\"", "[1]", "true"]) {
      assert.equal((await post(body)).status, 400, body);
    }
    assert.equal((await post("{oops")).status, 400);
    const ok = await post('{"name":"a"}');
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { name: "a" });
    assert.equal((await post("")).status, 200);       // empty body reads as {}
  } finally { await new Promise(r => server.close(r)); }
});

test("a damaged JSON store stops the service instead of being replaced by an empty one", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-store-"));
  try {
    const file = path.join(dir, "users.json");
    const fresh = jsonStore(file, { users: {} });          // missing file: start empty
    fresh.get().users.a = { name: "A" };
    fresh.save();
    assert.deepEqual(jsonStore(file, { users: {} }).get(), { users: { a: { name: "A" } } });
    for (const damaged of ['{"users": {"a":', "", "null", "[]"]) {
      fs.writeFileSync(file, damaged);
      assert.throws(() => jsonStore(file, { users: {} }), /not a valid JSON store/, JSON.stringify(damaged));
      assert.equal(fs.readFileSync(file, "utf8"), damaged);  // left as it was for the operator
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("an empty or truncated secret file is replaced, never used as the key", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-secret-"));
  try {
    const first = persistentSecret(dir, "cookie.key");
    assert.ok(first.length >= 32);
    assert.equal(persistentSecret(dir, "cookie.key"), first);   // survives restarts
    for (const cut of ["", " \n", "abc"]) {
      fs.writeFileSync(path.join(dir, "cookie.key"), cut);
      const next = persistentSecret(dir, "cookie.key");
      assert.ok(next.length >= 32, JSON.stringify(cut));
      assert.equal(fs.readFileSync(path.join(dir, "cookie.key"), "utf8"), next);
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a secret file that can't be read stops start-up instead of being replaced", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-secret-"));
  const file = path.join(dir, "cookie.key");
  const realRead = fs.readFileSync;
  try {
    const first = persistentSecret(dir, "cookie.key");
    fs.readFileSync = (f, ...rest) => {
      if (path.resolve(String(f)) === path.resolve(file)) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
      return realRead(f, ...rest);
    };
    assert.throws(() => persistentSecret(dir, "cookie.key"), /cannot be read \(EACCES\)/);
    fs.readFileSync = realRead;
    assert.equal(fs.readFileSync(file, "utf8"), first, "the secret must not be overwritten");
  } finally {
    fs.readFileSync = realRead;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("listen rejects when the port is taken, instead of crashing the process", async () => {
  const first = createApp({ name: "t1", routes: [], log: false });
  const port = await listen(first, 0);
  const second = createApp({ name: "t2", routes: [], log: false });
  try {
    await assert.rejects(listen(second, port), err => err.code === "EADDRINUSE" && err.message.includes(String(port)));
    assert.equal(second.listenerCount("error"), 0);
  } finally {
    first.close();
  }
});

test("a handler that fails after starting its response ends the connection instead of leaving it hanging", async () => {
  const server = createApp({ name: "t", log: false, routes: [
    { method: "GET", path: "/half", handler: async (req, res) => {
      res.writeHead(200, { "Content-Type": "text/plain" });
      res.write("partial");
      throw new Error("late failure");
    } },
  ] });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  try {
    const port = server.address().port;
    const outcome = await Promise.race([
      rawRequest(port, "/half").then(() => "closed", () => "closed"),
      new Promise(r => setTimeout(() => r("hung"), 2000)),
    ]);
    assert.equal(outcome, "closed");
  } finally {
    server.closeAllConnections?.();
    await new Promise(r => server.close(r));
  }
});

test("/static/ serves files from the static folder only, whatever the path spelling", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "static-"));
  const dir = path.join(base, "static");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, "app.js"), "ok();");
  fs.writeFileSync(path.join(base, "secret.txt"), "SECRET");
  const server = createApp({ name: "t", routes: [], staticDir: dir, log: false });
  const port = await listen(server, 0);
  try {
    const ok = await rawRequest(port, "/static/app.js");
    assert.match(ok, /^HTTP\/1\.1 200/);
    assert.match(ok, /Content-Type: text\/javascript/i);
    assert.match(ok, /ok\(\);/);
    for (const target of ["/static/../secret.txt", "/static/..%2fsecret.txt", "/static/..%5csecret.txt",
                          "/static/..\\secret.txt", "/static/%2e%2e/secret.txt", "/static/", "/static/nope.js",
                          `/static/${encodeURIComponent(path.join(base, "secret.txt"))}`]) {
      const out = await rawRequest(port, target);
      assert.doesNotMatch(out, /SECRET/, target);
      assert.match(out, /^HTTP\/1\.1 (400|404)/, target);
    }
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("parseCookies keeps the first value of a repeated name and treats __proto__ as a name", async () => {
  const { parseCookies } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
  // A browser lists this site's own (more specific / older) cookie first; a
  // parent-domain cookie planted by a sibling subdomain comes after it.
  const c = parseCookies("sid=mine; theme=dark; sid=planted; __proto__=x; =empty; bad=%E0%A4%A");
  assert.equal(c.sid, "mine");
  assert.equal(c.theme, "dark");
  assert.equal(c.__proto__, "x");
  assert.equal(Object.getPrototypeOf(c), null);
  assert.equal("bad" in c, false);
  assert.deepEqual(Object.keys(c), ["sid", "theme", "__proto__"]);
  assert.deepEqual(Object.keys(parseCookies(undefined)), []);
});

test("a page another site navigated to is marked and cut off from its opener; frames and sign-in aren't", async () => {
  const server = createApp({ name: "t", log: false, routes: [
    { method: "GET", path: "/", handler: (req, res) => send(res, 200, "ok") },
    { method: "GET", path: "/auth/callback", handler: (req, res) => send(res, 200, "ok") },
  ] });
  const port = await listen(server, 0);
  const get = (path, site, dest) => new Promise((resolve, reject) => {
    http.get({ port, host: "127.0.0.1", path, headers: { "sec-fetch-site": site, "sec-fetch-dest": dest } },
      res => { res.resume(); resolve(res.headers); }).on("error", reject);
  });
  try {
    const marked = await get("/", "cross-site", "document");
    assert.equal(marked["server-timing"], "cross-site");
    assert.equal(marked["cross-origin-opener-policy"], "same-origin");
    for (const [path, site, dest] of [["/", "none", "document"], ["/", "same-origin", "document"],
      ["/", "cross-site", "iframe"], ["/auth/callback", "cross-site", "document"]]) {
      const h = await get(path, site, dest);
      assert.equal(h["server-timing"], undefined, `${path} ${site} ${dest}`);
      assert.equal(h["cross-origin-opener-policy"], undefined, `${path} ${site} ${dest}`);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("/static/ never serves dotfiles or dot-folders left in the static folder", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "static-dot-"));
  const dir = path.join(base, "static");
  fs.mkdirSync(path.join(dir, ".git"), { recursive: true });
  fs.mkdirSync(path.join(dir, "css"));
  fs.writeFileSync(path.join(dir, ".env"), "SECRET_ENV");
  fs.writeFileSync(path.join(dir, ".git", "config"), "SECRET_GIT");
  fs.writeFileSync(path.join(dir, "css", ".app.css.swp"), "SECRET_SWP");
  fs.writeFileSync(path.join(dir, "css", "app.css"), "body{}");
  fs.writeFileSync(path.join(dir, "v1.2.js"), "dotted();");
  const server = createApp({ name: "t", routes: [], staticDir: dir, log: false });
  const port = await listen(server, 0);
  try {
    assert.match(await rawRequest(port, "/static/css/app.css"), /^HTTP\/1\.1 200[\s\S]*body\{\}/);
    assert.match(await rawRequest(port, "/static/v1.2.js"), /^HTTP\/1\.1 200[\s\S]*dotted\(\);/);
    for (const target of ["/static/.env", "/static/.git/config", "/static/css/.app.css.swp",
                          "/static/css/../.env", "/static/./.env", "/static//.env", "/static/css\\.app.css.swp"]) {
      const out = await rawRequest(port, target);
      assert.doesNotMatch(out, /SECRET/, target);
      assert.match(out, /^HTTP\/1\.1 (400|404)/, target);
    }
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("serveStatic answers 404 for a name with a NUL byte instead of throwing", async () => {
  const { serveStatic } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "static-nul-"));
  const server = http.createServer((req, res) => serveStatic(res, dir, "a\0b.js"));
  const port = await listen(server, 0);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(r.status, 404);
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readBody treats the content type case-insensitively", async () => {
  const server = createApp({ name: "t", log: false, routes: [
    { method: "POST", path: "/echo", handler: async (req, res) => json(res, 200, await readBody(req)) },
  ] });
  const port = await listen(server, 0);
  try {
    const post = (type, body) => fetch(`http://127.0.0.1:${port}/echo`, { method: "POST", headers: { "Content-Type": type }, body });
    assert.deepEqual(await (await post("Application/JSON; charset=UTF-8", '{"a":1}')).json(), { a: 1 });
    assert.equal((await post("APPLICATION/JSON", "[1]")).status, 400);
    assert.deepEqual(await (await post("Application/X-WWW-Form-URLEncoded", "b=2")).json(), { b: "2" });
  } finally { await new Promise(r => server.close(r)); }
});

test("data folders, secrets and stores are private to the service user", { skip: process.platform === "win32" }, () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "veil-private-"));
  const oldMask = process.umask(0o022);
  try {
    const dir = path.join(base, "data");
    persistentSecret(dir, "cookie.key");
    assert.equal(fs.statSync(dir).mode & 0o777, 0o700, "new data folder is 0700");
    assert.equal(fs.statSync(path.join(dir, "cookie.key")).mode & 0o777, 0o600);

    // A stale 0644 tmp from a crashed process with our pid is not reused.
    const store = path.join(base, "store", "users.json");
    fs.mkdirSync(path.dirname(store));
    const tmp = `${store}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, "stale", { mode: 0o644 });
    fs.chmodSync(tmp, 0o644);
    const s = jsonStore(store, { users: {} });
    s.get().users.a = 1;
    s.save();
    assert.equal(fs.statSync(store).mode & 0o777, 0o600, "store saved as 0600 despite stale tmp");
    assert.equal(fs.existsSync(tmp), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(store, "utf8")), { users: { a: 1 } });

    // A secret restored world-readable is tightened, and its value kept.
    const key = path.join(dir, "restored.key");
    const value = "x".repeat(40);
    fs.writeFileSync(key, value);
    fs.chmodSync(key, 0o644);
    assert.equal(persistentSecret(dir, "restored.key"), value);
    assert.equal(fs.statSync(key).mode & 0o777, 0o600);
  } finally {
    process.umask(oldMask);
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("a failed save leaves the old store intact and no tmp file behind", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-store-"));
  const file = path.join(dir, "users.json");
  const realRename = fs.renameSync;
  try {
    const s = jsonStore(file, { users: {} });
    s.save();
    s.get().users.b = 2;
    fs.renameSync = () => { throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC" }); };
    assert.throws(() => s.save(), /ENOSPC/);
    fs.renameSync = realRename;
    assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { users: {} });
    assert.deepEqual(fs.readdirSync(dir), ["users.json"]);
  } finally {
    fs.renameSync = realRename;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an https service tells browsers to keep using https; an http one does not", async () => {
  const { createCumulusID } = await import(url.pathToFileURL(path.join(root, "cumulus-id/server.mjs")).href);
  const { createInfinitumApp } = await import(url.pathToFileURL(path.join(root, "infinitum-common/app-server.mjs")).href);
  const header = async (server, target = "/no-such-page") => {
    const port = await listen(server, 0, "127.0.0.1");
    try {
      return (await fetch(`http://127.0.0.1:${port}${target}`)).headers.get("strict-transport-security");
    } finally {
      server.closeAllConnections();
      await new Promise(r => server.close(r));
    }
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "hsts-"));
  try {
    for (const [scheme, expected] of [["https", "max-age=31536000"], ["http", null]]) {
      const cid = createCumulusID({ issuer: `${scheme}://id.example`, dataDir: path.join(dir, `id-${scheme}`), clients: [] });
      assert.equal(await header(cid.server, "/"), expected, `Cumulus://ID over ${scheme}`);
      const app = createInfinitumApp({ name: "t", publicUrl: `${scheme}://app.example`, issuer: "https://id.example",
        clientId: "t", clientSecret: "s", dataDir: path.join(dir, `app-${scheme}`), staticDir: dir });
      assert.equal(await header(app.server), expected, `app over ${scheme}`);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a saved store is on disk before it takes the old one's place", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inf-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "users.json");
  const store = jsonStore(file, { n: 1 });
  const steps = [];
  const { fsyncSync, renameSync } = fs;
  t.mock.method(fs, "fsyncSync", fd => { steps.push(fs.fstatSync(fd).isDirectory() ? "sync folder" : "sync file"); fsyncSync(fd); });
  t.mock.method(fs, "renameSync", (from, to) => { steps.push("rename"); renameSync(from, to); });
  store.save();
  assert.deepEqual(steps, process.platform === "win32" ? ["sync file", "rename"] : ["sync file", "rename", "sync folder"]);
});

test("a save that can't reach the disk fails and keeps the old store", t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "inf-sync-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "users.json");
  const store = jsonStore(file, { n: 1 });
  store.save();
  store.get().n = 2;
  t.mock.method(fs, "fsyncSync", () => { throw Object.assign(new Error("I/O error"), { code: "EIO" }); });
  assert.throws(() => store.save(), { code: "EIO" });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).n, 1);
  assert.deepEqual(fs.readdirSync(dir), ["users.json"]);
});

test("/static/ never follows a symlink out of the static folder", async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "static-link-"));
  const dir = path.join(base, "static");
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(base, "outside.txt"), "SECRET_OUTSIDE");
  fs.writeFileSync(path.join(dir, "ok.css"), "body{}");
  fs.symlinkSync(path.join(base, "outside.txt"), path.join(dir, "leak.txt"));
  fs.symlinkSync(base, path.join(dir, "up"));
  const server = createApp({ name: "t", routes: [], staticDir: dir, log: false });
  const port = await listen(server, 0);
  try {
    assert.match(await rawRequest(port, "/static/ok.css"), /^HTTP\/1\.1 200[\s\S]*body\{\}/);
    for (const target of ["/static/leak.txt", "/static/up/outside.txt"]) {
      const out = await rawRequest(port, target);
      assert.doesNotMatch(out, /SECRET/, target);
      assert.match(out, /^HTTP\/1\.1 404/, target);
    }
  } finally {
    server.close();
    fs.rmSync(base, { recursive: true, force: true });
  }
});

test("cookie() refuses a name, path or Max-Age that would break the Set-Cookie header", async () => {
  const { cookie } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
  assert.match(cookie("sid", "a b", { maxAge: 60.7 }), /^sid=a%20b; Path=\/; SameSite=Lax; Max-Age=60; HttpOnly$/);
  assert.throws(() => cookie("sid; Domain=evil.example", "x"), TypeError);
  assert.throws(() => cookie("a\r\nSet-Cookie: b", "x"), TypeError);
  assert.throws(() => cookie("", "x"), TypeError);
  assert.throws(() => cookie("sid", "x", { path: "/; Domain=evil.example" }), TypeError);
  assert.throws(() => cookie("sid", "x", { path: "no-slash" }), TypeError);
  assert.throws(() => cookie("sid", "x", { maxAge: NaN }), TypeError);
  assert.throws(() => cookie("sid", "x", { maxAge: Infinity }), TypeError);
});

test("parseCookies stops at 100 cookies and ignores text past 16 KB", async () => {
  const { parseCookies, MAX_COOKIES, MAX_COOKIE_HEADER } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);
  const many = Array.from({ length: MAX_COOKIES + 50 }, (_, i) => `c${i}=v`).join("; ");
  const c = parseCookies(many);
  assert.equal(Object.keys(c).length, MAX_COOKIES);
  assert.equal(c.c0, "v");
  assert.equal(c[`c${MAX_COOKIES}`], undefined);
  const late = "a=1; " + "x".repeat(MAX_COOKIE_HEADER) + "; late=2";
  assert.equal(parseCookies(late).late, undefined);
  assert.equal(parseCookies(late).a, "1");
});

test("clientAddress ignores a forwarded entry that isn't an IP address", async () => {
  const { clientAddress } = await import("../../../infinitum-common/http.mjs");
  const req = xff => ({ headers: { "x-forwarded-for": xff }, socket: { remoteAddress: "10.0.0.1" } });
  assert.equal(clientAddress(req("1.2.3.4, 203.0.113.9"), true), "203.0.113.9");
  assert.equal(clientAddress(req("1.2.3.4, evil<script>"), true), "10.0.0.1");
  assert.equal(clientAddress(req("2001:db8::1"), true), "2001:db8::1");
  assert.equal(clientAddress(req("203.0.113.9"), false), "10.0.0.1");
});

test("redirect refuses a location containing CR/LF (response splitting)", () => {
  const res = { writeHead() { throw new Error("must not write"); }, end() {} };
  assert.throws(() => redirect(res, "/ok\r\nSet-Cookie: x=1"), /invalid location/);
  let got;
  redirect({ writeHead(c, h) { got = [c, h.Location]; }, end() {} }, "/fine");
  assert.deepEqual(got, [303, "/fine"]);
});

test("createApp answers HEAD for a static file with its headers and no body", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "static-head-"));
  fs.writeFileSync(path.join(dir, "a.js"), "console.log(1);");
  const server = createApp({ name: "t", log: false, routes: [], staticDir: dir });
  const port = await listen(server, 0);
  try {
    const r = await fetch(`http://127.0.0.1:${port}/static/a.js`, { method: "HEAD" });
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /javascript/);
    assert.equal(await r.text(), "");
  } finally {
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("readBody refuses a declared Content-Length over the limit without reading the body", async () => {
  let touched = false;
  const req = { headers: { "content-length": String(10 * 1024 * 1024), "content-type": "application/json" },
    [Symbol.asyncIterator]() { touched = true; return { next: async () => ({ done: true }) }; } };
  await assert.rejects(readBody(req), e => e.status === 413);
  assert.equal(touched, false);
});
