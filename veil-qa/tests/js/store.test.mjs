// inf512-v1 encryption at rest for the app stores (infinitum-common/store.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { createAtRest, parseMasterKey, looksEnvelope } from "../../../infinitum-common/store.mjs";

const KEY = crypto.randomBytes(64);
const quiet = { warn() {} };
const withKey = (key = KEY.toString("hex")) => createAtRest({ env: () => key, product: "test", log: quiet });

test("a master key is 64 bytes as hex or base64; anything else is refused, unset is null", () => {
  assert.deepEqual(parseMasterKey(KEY.toString("hex")), new Uint8Array(KEY));
  assert.deepEqual(parseMasterKey(KEY.toString("base64")), new Uint8Array(KEY));
  assert.deepEqual(parseMasterKey(KEY.toString("base64url")), new Uint8Array(KEY));
  assert.equal(parseMasterKey(undefined), null);
  assert.equal(parseMasterKey(""), null);
  for (const bad of [crypto.randomBytes(32).toString("hex"), "not a key!", crypto.randomBytes(63).toString("base64")]) {
    assert.throws(() => parseMasterKey(bad), /64 bytes/);
  }
  assert.throws(() => withKey("short"), /\[inf512\]/);
});

test("a master key tolerates surrounding whitespace but not inner whitespace, loose base64, zeros or non-text", () => {
  const want = new Uint8Array(KEY);
  for (const spelled of [KEY.toString("hex"), KEY.toString("base64"), KEY.toString("base64url")]) {
    assert.deepEqual(parseMasterKey(`${spelled}\n`), want);
    assert.deepEqual(parseMasterKey(`  ${spelled}\r\n`), want);
    assert.deepEqual(parseMasterKey(`\t${spelled} `), want);
  }
  const hex = KEY.toString("hex");
  const b64 = KEY.toString("base64");
  // A base64 key whose last character carries stray low bits decodes to the
  // same bytes as the canonical one; it is refused, not silently aliased.
  const noPad = b64.replace(/=+$/, "");
  const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const last = ALPHA.indexOf(noPad.at(-1));
  const loose = noPad.slice(0, -1) + ALPHA[last | 0b01];
  assert.notEqual(loose, noPad);
  assert.deepEqual(new Uint8Array(Buffer.from(loose, "base64")), want);
  const refused = [
    "   ", "\n",
    `${hex.slice(0, 64)} ${hex.slice(64)}`,
    `${b64.slice(0, 40)}\n${b64.slice(40)}`,
    loose, `${loose}==`,
    `${b64}=`,
    "0".repeat(128),
    Buffer.alloc(64).toString("base64"),
    hex + "00",
  ];
  for (const bad of refused) {
    assert.throws(() => parseMasterKey(bad), err => /INF512_MASTER_KEY/.test(err.message)
      && !err.message.includes(hex) && !err.message.includes(b64.slice(0, 20)), JSON.stringify(bad).slice(0, 40));
  }
  assert.throws(() => parseMasterKey("0".repeat(128)), /all zero/);
  for (const notText of [KEY, 42, {}, [hex]]) assert.throws(() => parseMasterKey(notText), /64 bytes/);
  // createAtRest reads the same way: a key with a trailing newline seals and opens.
  const sealed = withKey(`${hex}\n`).seal("p", "id", "hello");
  assert.equal(withKey(hex).open("p", "id", sealed), "hello");
  assert.throws(() => withKey("0".repeat(128)), /\[inf512\].*all zero/);
});

test("without a key nothing changes, and one warning says so", () => {
  const warnings = [];
  const r = createAtRest({ env: () => undefined, product: "test", log: { warn: m => warnings.push(m) } });
  assert.equal(r.masterConfigured, false);
  assert.equal(r.seal("p", "id", "hello"), "hello");
  assert.equal(r.open("p", "id", "hello"), "hello");
  assert.equal(warnings.length, 1);
});

test("a value sealed under a key is refused, not passed through as ciphertext, once the key is unset", () => {
  const sealed = withKey().seal("account-email", "u1", "a@example.com");
  const r = createAtRest({ env: () => undefined, product: "test", log: quiet });
  assert.throws(() => r.open("account-email", "u1", sealed),
    err => err.code === "INF512_OPEN" && /not set/.test(err.message) && !err.message.includes(sealed));
  assert.equal(r.open("account-email", "u1", "a@example.com"), "a@example.com");
});

test("a sealed value opens only for its own record and purpose, and never under another key", () => {
  const r = withKey();
  const sealed = r.seal("note-text", "n1", "buy milk");
  assert.notEqual(sealed, "buy milk");
  assert.ok(looksEnvelope(sealed));
  assert.equal(r.open("note-text", "n1", sealed), "buy milk");
  assert.throws(() => r.open("note-text", "n2", sealed), /cannot open/);
  assert.throws(() => r.open("task-text", "n1", sealed), /cannot open/);
  assert.throws(() => withKey(crypto.randomBytes(64).toString("hex")).open("note-text", "n1", sealed), /cannot open/);
  assert.equal(r.open("note-text", "n1", "legacy plaintext"), "legacy plaintext");
  assert.equal(r.seal("p", "id", null), null);
});

test("text a person typed that looks like an envelope is sealed too, so it opens again", () => {
  // A GCM header plus room for salt, nonce and tag, in base64: what
  // looksEnvelope takes for a sealed value. Stored as plaintext, it could
  // never be opened: the note, task or name would break its owner's account.
  const r = withKey();
  const typed = Buffer.concat([Buffer.from("INF5\x01\x01\x01\x00", "latin1"), Buffer.alloc(60, 7)]).toString("base64");
  assert.ok(looksEnvelope(typed));
  const sealed = r.seal("note-text", "n1", typed);
  assert.notEqual(sealed, typed);
  assert.equal(r.open("note-text", "n1", sealed), typed);
});

test("plaintext stored before a key was set is read as it is, even if its bytes start with INF5", () => {
  const r = withKey();
  for (const legacy of [
    Buffer.from("INF5 hello world").toString("base64"),          // too short for an envelope
    Buffer.concat([Buffer.from("INF5\x02\x01\x01\x00", "latin1"), Buffer.alloc(60)]).toString("base64"), // not GCM
    "SU5GNQEBAQ any words after it",                               // lenient base64 would find the magic
  ]) {
    assert.equal(looksEnvelope(legacy), false, legacy);
    assert.equal(r.open("note-text", "n1", legacy), legacy);
  }
  const sealed = r.seal("note-text", "n1", "x");
  const url = sealed.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  assert.equal(r.open("note-text", "n1", url), "x");
});

test("info parts with '|' are refused, so one record cannot claim another's info string", () => {
  assert.throws(() => withKey().seal("note-text", "a|b", "x"), /must not contain/);
});
