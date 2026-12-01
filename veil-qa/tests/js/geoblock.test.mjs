// Optional top-level ad blocking (VeilGeoBlock), run with `node --test`.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const { GeoBlocker, STATUS, PREF, pinnedGeositeHash, navigationHost } =
  await import(pathToFileURL(path.join(root, "veil-browser/src/VeilGeoBlock.sys.mjs")).href);

// A tiny dlc.dat: category-ads blocks ads.example (root domain), and a
// non-ad list google holds google.com, which must never be blocked.
function varint(n) {
  const out = [];
  for (;;) {
    const b = n & 0x7f;
    n >>>= 7;
    if (n) out.push(b | 0x80);
    else { out.push(b); return Buffer.from(out); }
  }
}
const ld = (num, payload) => Buffer.concat([varint((num << 3) | 2), varint(payload.length), payload]);
const vi = (num, v) => Buffer.concat([varint(num << 3), varint(v)]);
const domain = (type, value) => Buffer.concat([vi(1, type), ld(2, Buffer.from(value))]);
const site = (name, ...domains) => ld(1, Buffer.concat([ld(1, Buffer.from(name)), ...domains.map(d => ld(2, d))]));
const LIST = new Uint8Array(Buffer.concat([
  site("CATEGORY-ADS", domain(2, "ads.example"), domain(3, "track.example.net")),
  site("GOOGLE", domain(2, "google.com")),
]));
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const HASH = sha(LIST);

function blocker(opts = {}) {
  const { list = LIST, expected = HASH, statuses = [] } = opts;
  const state = { pref: "pref" in opts ? opts.pref : true, reads: 0 };
  const b = new GeoBlocker({
    readPref: () => state.pref,
    readList: async () => { state.reads++; return list; },
    sha256: async bytes => sha(bytes),
    expectedSha256: expected,
    onStatus: (s, d) => statuses.push([s, d]),
  });
  return { b, state, statuses };
}

test("uses the same preference as the geo data module, and it is off by default", async () => {
  assert.equal(PREF, "veil.geosite.extraBlocking");
  const { b, state } = blocker({ pref: undefined });
  assert.equal(await b.refresh(), STATUS.OFF);
  assert.equal(state.reads, 0, "the list is not read while the setting is off");
  assert.equal(b.check("https://ads.example/", { topLevel: true }).block, false);
});

test("only an explicit true turns it on", async () => {
  for (const pref of [false, "true", 1, "0", null, "yes"]) {
    const { b, state } = blocker({ pref });
    assert.equal(await b.refresh(), STATUS.OFF, String(pref));
    assert.equal(state.reads, 0);
  }
});

test("blocks a top-level navigation to an ad host when on", async () => {
  const { b } = blocker();
  assert.equal(await b.refresh(), STATUS.ON);
  for (const url of ["https://ads.example/", "http://x.ads.example/path?q=1", "https://ADS.example.:443/",
                     "https://track.example.net/"]) {
    const v = b.check(url, { topLevel: true });
    assert.equal(v.block, true, url);
    assert.equal(v.category, "category-ads");
  }
});

test("never blocks other lists, subresources or non-http schemes", async () => {
  const { b } = blocker();
  await b.refresh();
  assert.equal(b.check("https://google.com/", { topLevel: true }).block, false);
  assert.equal(b.check("https://notads.example/", { topLevel: true }).block, false);
  assert.equal(b.check("https://sub.track.example.net/", { topLevel: true }).block, false, "full match only");
  assert.equal(b.check("https://ads.example/", { topLevel: false }).block, false, "subresources pass");
  assert.equal(b.check("https://ads.example/").block, false, "topLevel must be explicit");
  for (const url of ["about:veil-home", "file:///ads.example", "ftp://ads.example/", "not a url", ""]) {
    assert.equal(b.check(url, { topLevel: true }).block, false, url);
  }
});

test("only the ad categories are kept in memory", async () => {
  const { b } = blocker();
  await b.refresh();
  assert.deepEqual([...b._geosite.lists.keys()], ["category-ads"]);
});

test("a list that does not match the pinned hash blocks nothing", async () => {
  const tampered = new Uint8Array(LIST);
  tampered[tampered.length - 1] ^= 1;
  const { b, statuses } = blocker({ list: tampered });
  assert.equal(await b.refresh(), STATUS.UNAVAILABLE);
  assert.match(statuses.at(-1)[1], /pinned hash/);
  assert.equal(b.check("https://ads.example/", { topLevel: true }).block, false);
});

test("a missing list, or no pin, blocks nothing", async () => {
  for (const opts of [{ list: null }, { list: new Uint8Array() }, { expected: null }, { expected: "abc" }]) {
    const { b } = blocker(opts);
    assert.equal(await b.refresh(), STATUS.UNAVAILABLE, JSON.stringify(Object.keys(opts)));
    assert.equal(b.check("https://ads.example/", { topLevel: true }).block, false);
  }
});

test("a read error blocks nothing and is reported", async () => {
  const statuses = [];
  const b = new GeoBlocker({
    readPref: () => true,
    readList: async () => { throw new Error("disk on fire"); },
    sha256: async () => HASH,
    expectedSha256: HASH,
    onStatus: (s, d) => statuses.push([s, d]),
  });
  assert.equal(await b.refresh(), STATUS.UNAVAILABLE);
  assert.deepEqual(statuses.at(-1), [STATUS.UNAVAILABLE, "disk on fire"]);
});

test("turning the setting off stops blocking at once and drops the list", async () => {
  const { b, state } = blocker();
  await b.refresh();
  state.pref = false;
  assert.equal(b.check("https://ads.example/", { topLevel: true }).block, false, "even before refresh");
  assert.equal(await b.refresh(), STATUS.OFF);
  assert.equal(b._geosite, null);
  state.pref = true;
  assert.equal(await b.refresh(), STATUS.ON);
  assert.equal(state.reads, 2, "turning it back on reads and checks the list again");
});

test("a refresh that finishes after the setting went off does not turn blocking on", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const state = { pref: true };
  const b = new GeoBlocker({
    readPref: () => state.pref,
    readList: async () => { await gate; return LIST; },
    sha256: async bytes => sha(bytes),
    expectedSha256: HASH,
  });
  const first = b.refresh();
  state.pref = false;
  const second = b.refresh();
  release();
  await Promise.all([first, second]);
  assert.equal(b.status, STATUS.OFF);
  assert.equal(b._geosite, null);
});

test("a throwing preference reader or status listener fails safe", async () => {
  const b = new GeoBlocker({
    readPref: () => { throw new Error("prefs gone"); },
    readList: async () => LIST, sha256: async () => HASH, expectedSha256: HASH,
    onStatus: () => { throw new Error("listener bug"); },
  });
  assert.equal(await b.refresh(), STATUS.OFF);
  assert.equal(b.check("https://ads.example/", { topLevel: true }).block, false);
});

test("reset forgets the list", async () => {
  const { b } = blocker();
  await b.refresh();
  b.reset();
  assert.equal(b.status, STATUS.OFF);
  assert.equal(b.check("https://ads.example/", { topLevel: true }).block, false);
});

test("needs its dependencies", () => {
  assert.throws(() => new GeoBlocker({}), TypeError);
});

test("the pin comes from the committed geo-lock.json", () => {
  const lock = JSON.parse(readFileSync(path.join(root, "veil-browser/data/geo/geo-lock.json"), "utf8"));
  const geosite = lock.datasets.find(d => d.id === "geosite");
  assert.equal(pinnedGeositeHash(lock), geosite.sha256);
  assert.equal(pinnedGeositeHash({ version: 2, datasets: lock.datasets }), null);
  assert.equal(pinnedGeositeHash({ version: 1, datasets: [{ id: "geosite", sha256: "nope" }] }), null);
  assert.equal(pinnedGeositeHash(null), null);
});

test("navigationHost reads the host without resolving it", () => {
  assert.equal(navigationHost("https://Ads.Example:8443/x"), "ads.example");
  assert.equal(navigationHost("http://[2001:db8::1]/"), "2001:db8::1");
  assert.equal(navigationHost("javascript:alert(1)"), "");
  assert.equal(navigationHost(undefined), "");
});
