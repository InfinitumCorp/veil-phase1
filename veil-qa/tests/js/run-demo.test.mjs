// Tests for the local demo launcher (veil-prototype/run-demo.mjs), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { checkPublicUrls, startDemo } from "../../../veil-prototype/run-demo.mjs";

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer().listen(0, "127.0.0.1", () => { const { port } = s.address(); s.close(() => resolve(port)); });
  s.on("error", reject);
});
const canListen = port => new Promise(resolve => {
  const s = net.createServer().once("error", () => resolve(false)).listen(port, "127.0.0.1", () => s.close(() => resolve(true)));
});

test("a port that is taken stops the demo cleanly: nothing it already started keeps running", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-demo-"));
  const busy = net.createServer();
  await new Promise(r => busy.listen(0, "127.0.0.1", r));
  const ports = { cid: await freePort(), scalvs: await freePort(), cndctr: await freePort(), veil: busy.address().port };
  try {
    await assert.rejects(startDemo({ dataDir, ports, host: "127.0.0.1", quiet: true }), /EADDRINUSE/);
    for (const k of ["cid", "scalvs", "cndctr"]) assert.equal(await canListen(ports[k]), true, `${k} port released`);
  } finally {
    busy.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("the demo starts and closes", async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-demo-"));
  const ports = { cid: await freePort(), scalvs: await freePort(), cndctr: await freePort(), veil: await freePort() };
  const demo = await startDemo({ dataDir, ports, host: "127.0.0.1", quiet: true });
  try {
    const r = await fetch(`${demo.urls.cid}/.well-known/openid-configuration`);
    assert.equal(r.status, 200);
  } finally {
    demo.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test("public addresses are checked before anything starts", () => {
  const good = { cid: "https://id.example.com/", scalvs: "https://scalvs.example.com",
                 cndctr: "https://cndctr.example.com", veil: "http://localhost:9000" };
  assert.deepEqual(checkPublicUrls(good), { cid: "https://id.example.com", scalvs: "https://scalvs.example.com",
                                            cndctr: "https://cndctr.example.com", veil: "http://localhost:9000" });
  const bad = [
    null, [], "https://x.example.com",
    { ...good, veil: undefined },                          // missing key: was a TypeError inside startDemo
    { ...good, cid: 7 },
    { ...good, cid: "ftp://id.example.com" },
    { ...good, cid: "https://id.example.com/app" },        // a path would be glued into every redirect
    { ...good, cid: "https://id.example.com/?x=1" },
    { ...good, cid: "https://user:pw@id.example.com" },
    { ...good, cid: "not a url" },
    { ...good, extra: "https://x.example.com" },
  ];
  for (const v of bad) assert.throws(() => checkPublicUrls(v), /DEMO_PUBLIC_URLS/, JSON.stringify(v));
});

test("run-demo.mjs reports a bad DEMO_PUBLIC_URLS in one line, not a stack trace", () => {
  const script = fileURLToPath(new URL("../../../veil-prototype/run-demo.mjs", import.meta.url));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-demo-"));
  try {
    for (const [value, msg] of [["{not json", /not valid JSON/], ['{"cid":"https://id.example.com"}', /DEMO_PUBLIC_URLS/]]) {
      const r = spawnSync(process.execPath, [script], { env: { ...process.env, DEMO_PUBLIC_URLS: value, DEMO_DATA: dataDir },
                                                         encoding: "utf8", timeout: 20000 });
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, /^run-demo: /);
      assert.match(r.stderr, msg);
      assert.doesNotMatch(r.stderr, /\n\s+at /);
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
