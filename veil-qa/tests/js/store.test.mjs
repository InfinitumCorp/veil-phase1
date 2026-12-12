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

test("without a key nothing changes, and one warning says so", () => {
  const warnings = [];
  const r = createAtRest({ env: () => undefined, product: "test", log: { warn: m => warnings.push(m) } });
  assert.equal(r.masterConfigured, false);
  assert.equal(r.seal("p", "id", "hello"), "hello");
  assert.equal(r.open("p", "id", "hello"), "hello");
  assert.equal(warnings.length, 1);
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
  // "INF5" + 8 bytes in base64: what looksEnvelope takes for a sealed value.
  // Stored as plaintext, it could never be opened: the note, task or name
  // would break its owner's account.
  const r = withKey();
  const typed = Buffer.from("INF5\x01\x01\x01\x00hello world").toString("base64");
  assert.ok(looksEnvelope(typed));
  const sealed = r.seal("note-text", "n1", typed);
  assert.notEqual(sealed, typed);
  assert.equal(r.open("note-text", "n1", sealed), typed);
});

test("info parts with '|' are refused, so one record cannot claim another's info string", () => {
  assert.throws(() => withKey().seal("note-text", "a|b", "x"), /must not contain/);
});
