// The services run directly (node cumulus-id/server.mjs, ...) report a bad
// setting or a busy port in one line and exit 1: no stack trace, no hang.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

function run(script, env) {
  return new Promise((resolve, reject) => {
    // A throwaway at-rest key, so the "no INF512_MASTER_KEY" warning is not
    // the first line and the error under test is the only one.
    const atRest = { INF512_MASTER_KEY: crypto.randomBytes(64).toString("hex") };
    const child = spawn(process.execPath, [path.join(ROOT, script)], { env: { ...process.env, ...atRest, ...env } });
    let stderr = "";
    child.stderr.on("data", d => { stderr += d; });
    const timer = setTimeout(() => { child.kill(); reject(new Error(`${script} still running after 20 s:\n${stderr}`)); }, 20000);
    child.on("exit", status => { clearTimeout(timer); resolve({ status, stderr }); });
  });
}

function assertOneLine(r, prefix, msg) {
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.stderr.startsWith(`${prefix}: `), r.stderr);
  assert.match(r.stderr, msg);
  assert.doesNotMatch(r.stderr, /\n\s+at /, "no stack trace");
}

test("Cumulus://ID: a client list that isn't JSON, or a bad client, is one line", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-entry-"));
  try {
    assertOneLine(await run("cumulus-id/server.mjs", { CID_DATA: dir, CID_PORT: "0", CID_CLIENTS: "[{bad" }),
                  "cumulus-id", /CID_CLIENTS is not valid JSON/);
    assertOneLine(await run("cumulus-id/server.mjs", { CID_DATA: dir, CID_PORT: "0",
                                                       CID_CLIENTS: '[{"client_id":"x","type":"Public","redirect_uris":["https://a.example/cb"]}]' }),
                  "cumulus-id", /type must be/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("a port in use is one line for every service, and /CNDCTR/'s scheduler doesn't keep it running", async () => {
  const busy = net.createServer();
  await new Promise(r => busy.listen(0, "127.0.0.1", r));
  const port = String(busy.address().port);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "veil-entry-"));
  try {
    assertOneLine(await run("cumulus-id/server.mjs", { CID_DATA: path.join(dir, "cid"), CID_PORT: port, INFINITUM_LISTEN_HOST: "127.0.0.1" }),
                  "cumulus-id", /EADDRINUSE/);
    assertOneLine(await run("apps/scalvs/server.mjs", { SCALVS_DATA: path.join(dir, "scalvs"), SCALVS_PORT: port,
                                                        SCALVS_CLIENT_SECRET: "test-secret", INFINITUM_LISTEN_HOST: "127.0.0.1" }),
                  "scalvs", /EADDRINUSE/);
    assertOneLine(await run("apps/cndctr/server.mjs", { CNDCTR_DATA: path.join(dir, "cndctr"), CNDCTR_PORT: port,
                                                        CNDCTR_CLIENT_SECRET: "test-secret", INFINITUM_LISTEN_HOST: "127.0.0.1" }),
                  "cndctr", /EADDRINUSE/);
  } finally {
    busy.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
