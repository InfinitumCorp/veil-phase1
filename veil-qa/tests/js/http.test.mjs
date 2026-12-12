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
const { createApp, send, signer, readBody, json, jsonStore, persistentSecret, listen } = await import(url.pathToFileURL(path.join(root, "infinitum-common/http.mjs")).href);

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

test("media types are read case-insensitively: \"Application/JSON\" and an upper-case form type are bodies too", async () => {
  const server = createApp({ name: "t", log: false, routes: [
    { method: "POST", path: "/echo", handler: async (req, res) => {
      const body = await readBody(req);
      json(res, 200, { name: body.name ?? null });
    } },
  ] });
  await new Promise(r => server.listen(0, "127.0.0.1", r));
  const port = server.address().port;
  try {
    const post = (type, body) => fetch(`http://127.0.0.1:${port}/echo`, { method: "POST", headers: { "Content-Type": type }, body });
    for (const type of ["Application/JSON", "APPLICATION/JSON; charset=UTF-8", " application/json ;charset=utf-8"]) {
      assert.deepEqual(await (await post(type, '{"name":"a"}')).json(), { name: "a" }, type);
    }
    assert.deepEqual(await (await post("Application/X-WWW-Form-Urlencoded", "name=b")).json(), { name: "b" });
    assert.deepEqual(await (await post("text/plain", '{"name":"c"}')).json(), { name: null });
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

test("a page or frame another site navigated here is marked and cut off from its opener; sign-in isn't", async () => {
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
    assert.equal((await get("/", "cross-site", "iframe"))["server-timing"], "cross-site");
    for (const [path, site, dest] of [["/", "none", "document"], ["/", "same-origin", "document"],
      ["/", "same-site", "iframe"], ["/", "cross-site", "empty"], ["/auth/callback", "cross-site", "document"]]) {
      const h = await get(path, site, dest);
      assert.equal(h["server-timing"], undefined, `${path} ${site} ${dest}`);
      assert.equal(h["cross-origin-opener-policy"], undefined, `${path} ${site} ${dest}`);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
});

test("a page another site navigated to is marked in its markup; the same page opened directly is not", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-mark-"));
  fs.writeFileSync(path.join(dir, "index.html"), '<!doctype html>\n<html lang="en"><body>app</body></html>');
  const server = createApp({ name: "t", log: false, staticDir: dir, routes: [] });
  const port = await listen(server, 0);
  const get = site => new Promise((resolve, reject) => {
    http.get({ port, host: "127.0.0.1", path: "/static/index.html", headers: { "sec-fetch-site": site, "sec-fetch-dest": "document" } },
      res => { let body = ""; res.on("data", d => { body += d; }); res.on("end", () => resolve(body)); }).on("error", reject);
  });
  try {
    assert.match(await get("cross-site"), /<html data-cross-site lang="en">/);
    assert.doesNotMatch(await get("none"), /data-cross-site/);
  } finally {
    server.closeAllConnections();
    server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
