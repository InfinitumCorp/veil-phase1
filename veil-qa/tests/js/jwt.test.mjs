// Unit tests for infinitum-common/jwt.mjs (RS256 sign/verify used by Cumulus://ID and its apps).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import url from "node:url";

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "../../..");
const { loadSigningKey, signJwt, verifyJwt, decodeJwt } =
  await import(url.pathToFileURL(path.join(root, "infinitum-common/jwt.mjs")).href);

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "jwt-test-"));
test.after(() => fs.rmSync(dir, { recursive: true, force: true }));
const key = loadSigningKey(dir);
const jwks = { keys: [key.jwk] };
const now = 1_800_000_000;
const opts = { issuer: "https://id.example", audience: "app", nowS: now };
const claims = (extra = {}) => ({ iss: "https://id.example", aud: "app", sub: "u1", exp: now + 300, iat: now, ...extra });

test("the signing key is kept and reused", () => {
  assert.equal(loadSigningKey(dir).kid, key.kid);
  assert.equal(key.jwk.kty, "RSA");
  assert.equal(key.jwk.d, undefined, "published key must not contain the private part");
});

test("a key that can't be read stops start-up instead of being replaced", () => {
  const d = fs.mkdtempSync(path.join(dir, "unreadable-"));
  const file = path.join(d, "signing-key.pem");
  const first = loadSigningKey(d);
  const before = fs.readFileSync(file, "utf8");
  const realRead = fs.readFileSync;
  fs.readFileSync = (f, ...rest) => {
    if (path.resolve(String(f)) === path.resolve(file)) throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" });
    return realRead(f, ...rest);
  };
  try {
    assert.throws(() => loadSigningKey(d), { code: "EACCES" });
  } finally {
    fs.readFileSync = realRead;
  }
  assert.equal(fs.readFileSync(file, "utf8"), before, "the signing key must not be overwritten");
  assert.equal(loadSigningKey(d).kid, first.kid);
  assert.deepEqual(fs.readdirSync(d), ["signing-key.pem"], "no temporary file is left behind");
});

test("a signed token verifies and returns its claims", () => {
  const p = verifyJwt(signJwt(claims({ nonce: "n" }), key), jwks, { ...opts, nonce: "n" });
  assert.equal(p.sub, "u1");
});

test("an audience list containing the client is accepted when azp names the client", () => {
  assert.equal(verifyJwt(signJwt(claims({ aud: ["other", "app"], azp: "app" }), key), jwks, opts).sub, "u1");
  assert.equal(verifyJwt(signJwt(claims({ azp: "app" }), key), jwks, opts).sub, "u1");
  for (const extra of [{ aud: ["other", "app"] }, { aud: ["other", "app"], azp: "other" }, { azp: "other" }]) {
    assert.throws(() => verifyJwt(signJwt(claims(extra), key), jwks, opts), { message: "wrong authorized party" });
  }
});

test("claim checks", () => {
  const bad = [
    [claims({ iss: "https://evil.example" }), "wrong issuer"],
    [claims({ aud: "other" }), "wrong audience"],
    [claims({ exp: now - 1000 }), "expired"],
    [claims({ exp: undefined }), "expired"],
    [claims({ nbf: now + 1000 }), "not yet valid"],
    [claims({ nbf: "soon" }), "not yet valid"],
  ];
  for (const [payload, msg] of bad) {
    assert.throws(() => verifyJwt(signJwt(payload, key), jwks, opts), { message: msg });
  }
  assert.throws(() => verifyJwt(signJwt(claims({ nonce: "a" }), key), jwks, { ...opts, nonce: "b" }), { message: "nonce mismatch" });
  // Clock skew within the allowance is tolerated.
  assert.equal(verifyJwt(signJwt(claims({ exp: now - 60, nbf: now + 60 }), key), jwks, opts).sub, "u1");
});

test("tampered, unsigned or foreign-key tokens are refused", () => {
  const t = signJwt(claims(), key);
  const [h, , s] = t.split(".");
  const forged = `${h}.${Buffer.from(JSON.stringify(claims({ sub: "admin" }))).toString("base64url")}.${s}`;
  assert.throws(() => verifyJwt(forged, jwks, opts), { message: "bad signature" });

  const none = `${Buffer.from(JSON.stringify({ alg: "none", kid: key.kid })).toString("base64url")}.${t.split(".")[1]}.`;
  assert.throws(() => verifyJwt(none, jwks, opts), { message: "unexpected algorithm" });

  const other = loadSigningKey(fs.mkdtempSync(path.join(dir, "other-")));
  assert.throws(() => verifyJwt(signJwt(claims(), other), jwks, opts), { message: "unknown signing key" });
  assert.throws(() => verifyJwt("a.b", jwks, opts), { message: "malformed token" });
});

test("an RS256 header never verifies with a non-RSA key published under its kid", () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
  const ecJwk = { ...publicKey.export({ format: "jwk" }), kid: "ec1" };
  const head = Buffer.from(JSON.stringify({ alg: "RS256", kid: "ec1" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(claims())).toString("base64url");
  const sig = crypto.sign("sha256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  assert.throws(() => verifyJwt(`${head}.${body}.${sig}`, { keys: [ecJwk] }, opts), { message: "unusable signing key" });
  const wrongAlg = { keys: [{ ...key.jwk, alg: "RS512" }] };
  assert.throws(() => verifyJwt(signJwt(claims(), key), wrongAlg, opts), { message: "unusable signing key" });
});

test("decodeJwt exposes header and payload", () => {
  const d = decodeJwt(signJwt(claims(), key));
  assert.equal(d.header.alg, "RS256");
  assert.equal(d.header.kid, key.kid);
  assert.equal(d.payload.sub, "u1");
});

test("a header or claims part that is not a JSON object, or a damaged key set, is a clear refusal", () => {
  const enc = v => Buffer.from(typeof v === "string" ? v : JSON.stringify(v)).toString("base64url");
  const [h, b, s] = signJwt(claims(), key).split(".");
  for (const bad of [null, 7, [1], "not json"]) {
    assert.throws(() => verifyJwt(`${enc(bad)}.${b}.${s}`, jwks, opts), { message: "malformed token" });
    assert.throws(() => verifyJwt(`${h}.${enc(bad)}.${s}`, jwks, opts), { message: "malformed token" });
  }
  const t = signJwt(claims(), key);
  for (const set of [null, {}, { keys: null }, { keys: [null, 3] }]) {
    assert.throws(() => verifyJwt(t, set, opts), { message: "unknown signing key" });
  }
  assert.throws(() => verifyJwt(t, { keys: [{ ...key.jwk, use: "enc" }] }, opts), { message: "unusable signing key" });
  assert.equal(verifyJwt(t, { keys: [null, key.jwk] }, opts).sub, "u1");
});

test("an existing signing key readable by others is tightened to 0600 and kept", { skip: process.platform === "win32" }, () => {
  const keyDir = fs.mkdtempSync(path.join(os.tmpdir(), "jwt-mode-"));
  try {
    const first = loadSigningKey(keyDir);
    const file = path.join(keyDir, "signing-key.pem");
    fs.chmodSync(file, 0o644);
    const again = loadSigningKey(keyDir);
    assert.equal(again.kid, first.kid);
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(keyDir, { recursive: true, force: true });
  }
});

test("a new signing key is on disk before it gets its name", t => {
  const fresh = fs.mkdtempSync(path.join(os.tmpdir(), "inf-jwt-sync-"));
  t.after(() => fs.rmSync(fresh, { recursive: true, force: true }));
  const steps = [];
  const { fsyncSync, linkSync } = fs;
  t.mock.method(fs, "fsyncSync", fd => { steps.push(fs.fstatSync(fd).isDirectory() ? "sync folder" : "sync file"); fsyncSync(fd); });
  t.mock.method(fs, "linkSync", (from, to) => { steps.push("link"); linkSync(from, to); });
  loadSigningKey(fresh);
  assert.deepEqual(steps, process.platform === "win32" ? ["sync file", "link"] : ["sync file", "link", "sync folder"]);
});
