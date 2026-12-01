/* Optional ad and tracker blocking for top-level navigations (patch 0008).
 *
 * Off unless the user sets veil.geosite.extraBlocking to true in
 * about:config. While it is off, no list is read and check() never blocks.
 *
 * When it is on, the geosite list (v2fly dlc.dat) is read from the local
 * disk, its SHA-256 must equal the hash pinned in geo-lock.json, and only the
 * extra ad and tracker categories are kept in memory. check() then blocks a
 * top-level http(s) navigation whose host is in one of those categories.
 *
 * What this module does not do:
 *  - it does not resolve names or open a connection; it only looks at the
 *    host already in the address;
 *  - it does not touch subresources, so pages load exactly as they do in
 *    stock Tor Browser and web content cannot tell the setting apart;
 *  - it does not read or write the preferences VeilAnonymityGuard watches,
 *    and it never chooses how traffic leaves the browser;
 *  - a missing, oversized or wrong-hash list blocks nothing. It fails open
 *    for ad blocking only; Tor is never involved in that decision.
 *
 * Everything that touches Firefox is passed in, so the logic runs under
 * Node in veil-qa/tests/js/geoblock.test.mjs.
 */
import {
  EXTRA_BLOCK_CATEGORIES,
  EXTRA_BLOCKING_DEFAULT,
  SETTING_KEY,
  decide,
  extraBlockingEnabled,
  parseGeoSite,
} from "./VeilGeoData.sys.mjs";

export const PREF = SETTING_KEY;
export const GEOSITE_FILENAME = "geosite.dat";
const HEX64 = /^[0-9a-f]{64}$/;

export const STATUS = Object.freeze({
  OFF: "off",               // the setting is off (the default)
  LOADING: "loading",       // on, list being read and checked
  ON: "on",                 // on, list loaded, navigations are checked
  UNAVAILABLE: "unavailable", // on, but no list that matches the pinned hash
});

/** The pinned geosite SHA-256 from geo-lock.json, or null if the lock is unusable. */
export function pinnedGeositeHash(lock) {
  if (!lock || lock.version !== 1 || !Array.isArray(lock.datasets)) return null;
  const ds = lock.datasets.find(d => d && d.id === "geosite");
  const hash = ds && typeof ds.sha256 === "string" ? ds.sha256.toLowerCase() : "";
  return HEX64.test(hash) ? hash : null;
}

/** Host of an http(s) URL, or "" for anything else. Never resolves it. */
export function navigationHost(spec) {
  let url;
  try {
    url = new URL(String(spec));
  } catch {
    return "";
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return "";
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

export class GeoBlocker {
  /**
   * @param {object} deps
   * @param {() => unknown} deps.readPref       current value of veil.geosite.extraBlocking
   * @param {() => Promise<Uint8Array|null>} deps.readList  local geosite.dat bytes, or null if absent
   * @param {(bytes: Uint8Array) => Promise<string>} deps.sha256  lowercase hex digest
   * @param {string|null} deps.expectedSha256   pinned hash from geo-lock.json
   * @param {(status: string, detail?: string) => void} [deps.onStatus]
   */
  constructor({ readPref, readList, sha256, expectedSha256, onStatus } = {}) {
    if (typeof readPref !== "function" || typeof readList !== "function" || typeof sha256 !== "function") {
      throw new TypeError("GeoBlocker needs readPref, readList and sha256");
    }
    this._readPref = readPref;
    this._readList = readList;
    this._sha256 = sha256;
    this._expected = typeof expectedSha256 === "string" && HEX64.test(expectedSha256.toLowerCase())
      ? expectedSha256.toLowerCase() : null;
    this._onStatus = typeof onStatus === "function" ? onStatus : () => {};
    this._geosite = null;
    this._status = STATUS.OFF;
    this._generation = 0;
  }

  get status() {
    return this._status;
  }

  get enabled() {
    try {
      return extraBlockingEnabled(this._readPref());
    } catch {
      return EXTRA_BLOCKING_DEFAULT;
    }
  }

  _set(status, detail) {
    this._status = status;
    try {
      this._onStatus(status, detail);
    } catch {
      // A status listener must not break navigation checks.
    }
  }

  /**
   * Bring the loaded list in line with the setting. Call at startup and
   * whenever the preference changes. Turning the setting off drops the list
   * at once, before any await, so no navigation is blocked after that.
   */
  async refresh() {
    const generation = ++this._generation;
    if (!this.enabled) {
      this._geosite = null;
      this._set(STATUS.OFF);
      return this._status;
    }
    if (this._geosite) {
      this._set(STATUS.ON);
      return this._status;
    }
    this._set(STATUS.LOADING);
    let geosite = null;
    let detail = "";
    try {
      if (!this._expected) throw new Error("no pinned geosite hash");
      const bytes = await this._readList();
      if (!bytes || !bytes.length) throw new Error("geosite list not found");
      const digest = String(await this._sha256(bytes)).toLowerCase();
      if (digest !== this._expected) throw new Error("geosite list does not match the pinned hash");
      geosite = parseGeoSite(bytes, { keep: EXTRA_BLOCK_CATEGORIES });
    } catch (err) {
      detail = err && err.message ? err.message : String(err);
      geosite = null;
    }
    // A newer refresh (for example the user turned it off meanwhile) wins.
    if (generation !== this._generation) return this._status;
    if (!this.enabled) {
      this._geosite = null;
      this._set(STATUS.OFF);
    } else if (geosite) {
      this._geosite = geosite;
      this._set(STATUS.ON);
    } else {
      this._geosite = null;
      this._set(STATUS.UNAVAILABLE, detail);
    }
    return this._status;
  }

  /**
   * Should this navigation be skipped?
   * Only top-level http(s) documents are considered; everything else, and
   * everything while the setting is off or the list is not loaded, passes.
   * @returns {{block: boolean, category: string|null, host: string}}
   */
  check(spec, { topLevel = false } = {}) {
    const pass = { block: false, category: null, host: "" };
    if (!topLevel || !this._geosite || !this.enabled) return pass;
    const host = navigationHost(spec);
    if (!host) return pass;
    const verdict = decide({ hostname: host, geosite: this._geosite, extraBlocking: true });
    return { block: verdict.block, category: verdict.category, host };
  }

  /** Forget the loaded list (used on shutdown). The setting is untouched. */
  reset() {
    this._generation++;
    this._geosite = null;
    this._set(STATUS.OFF);
  }
}
