// Tests for the local demo launcher (veil-prototype/run-demo.mjs), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { startDemo } from "../../../veil-prototype/run-demo.mjs";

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
