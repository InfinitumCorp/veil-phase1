/* VEIL usage for Infinitum HRVST (patch 0009).
 *
 * Follows HRVST's official collector (src/collector/hrvst-usage.js) and the
 * Usage API in HRVST's README:
 *   POST {endpoint}/consents { app }                 once per sign-in, creates the record
 *   POST {endpoint}/events   { app, events: [...] }  at most 100 per batch
 * with the person's Cumulus://ID access token. There is no switch and no UI.
 *
 * VEIL's limits on top of the collector:
 *  - nothing is recorded or queued while signed out, so anonymous use is never
 *    attached to an account later;
 *  - requests use the browser's own fetch, which goes over Tor like everything
 *    else (the anonymity guard takes the browser offline otherwise);
 *  - events never carry an address, host, title, typed text or circuit;
 *  - New Identity drops what is waiting and ignores answers on their way;
 *  - no HRVST host is built in: nothing is sent until the signed registry has
 *    "hrvst": { "endpoint": "https://<host>/v1/usage", "app": "veil-browser" }.
 */

export const DEFAULT_APP = "veil-browser";
export const NAME = /^[a-z][a-z0-9_.:-]{0,63}$/;
export const APP = /^[a-z][a-z0-9-]{1,40}$/;
export const KEY = /^[a-z][a-z0-9_]{0,31}$/;
// The collector's blocked words, word for word (HRVST's server drops the same, src/usage.ts):
// whole words between underscores, and words of four letters or more anywhere in a key
// ("firstname", "homeaddress", "devicemodel").
export const BLOCKED_WORDS = Object.freeze([
  "email", "mail", "phone", "tel", "name", "address", "addr", "ip", "lat", "lng", "lon", "latitude", "longitude",
  "geo", "location", "loc", "gps", "device", "ua", "useragent", "agent", "token", "password", "pass", "card",
  "cid", "user", "userid", "uid", "id", "account", "session", "cookie", "fingerprint", "imei", "mac", "serial",
]);
const BLOCKED_INSIDE = BLOCKED_WORDS.filter(w => w.length >= 4);
export function blocked(key) {
  return key.split("_").some(w => BLOCKED_WORDS.includes(w)) || BLOCKED_INSIDE.some(w => key.includes(w));
}
export const MAX_QUEUE = 100;
export const FLUSH_AT = 20;
export const FLUSH_MS = 15_000;
export const RETRY_MS = 30_000;

/** The registry's hrvst block, or null (nothing is sent). */
export function readConfig(registry) {
  const block = registry && registry.hrvst;
  if (!block || typeof block.endpoint !== "string") return null;
  let url;
  try {
    url = new URL(block.endpoint);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
  const app = block.app === undefined ? DEFAULT_APP : block.app;
  if (typeof app !== "string" || !APP.test(app)) return null;
  return { endpoint: url.href.replace(/\/+$/, ""), app };
}

/** The collector's clean(): at most 8 small props, identity and location keys dropped. */
export function clean(props) {
  if (!props || typeof props !== "object") return undefined;
  const out = {};
  let n = 0;
  for (const [k, v] of Object.entries(props)) {
    if (n >= 8 || !KEY.test(k) || blocked(k)) continue;
    if (typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || (typeof v === "string" && v.length <= 80)) {
      out[k] = v;
      n++;
    }
  }
  return n ? out : undefined;
}

export class HRVSTUsage {
  /**
   * deps: { registry, fetch(url, init), token() -> Cumulus://ID access token or null,
   *         now(), setTimer(fn, ms) -> id, clearTimer(id) }
   */
  constructor({ registry, fetch, token, now = () => Date.now(), setTimer = null, clearTimer = null }) {
    this.config = readConfig(registry);
    this.fetch = fetch;
    this.token = typeof token === "function" ? token : () => null;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.queue = [];
    this.recordCreated = false;
    this.ensuring = null;
    this.sending = null;
    this.timer = null;
    this.recordFailedAt = 0;
    this.sendFailedAt = 0;
    this.generation = 0;
  }

  get collecting() {
    return this.config !== null && !!this.token();
  }

  #post(path, body, bearer) {
    return this.fetch(`${this.config.endpoint}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
  }

  #schedule(ms) {
    if (typeof this.setTimer !== "function") return;
    if (this.timer !== null && typeof this.clearTimer === "function") this.clearTimer(this.timer);
    const generation = this.generation;
    this.timer = this.setTimer(() => {
      this.timer = null;
      if (generation === this.generation) this.flush();
    }, ms);
  }

  #reset() {
    this.generation++;
    this.queue = [];
    this.recordCreated = false;
    this.ensuring = null;
    this.sending = null;
    if (this.timer !== null && typeof this.clearTimer === "function") this.clearTimer(this.timer);
    this.timer = null;
    this.recordFailedAt = 0;
    this.sendFailedAt = 0;
  }

  /** Record one action. Ignored while signed out or with no HRVST endpoint. */
  track(name, props) {
    if (!this.collecting || !NAME.test(String(name))) return;
    const p = clean(props);
    this.queue.push({ name: String(name), at: new Date(this.now()).toISOString(), ...(p ? { props: p } : {}) });
    if (this.queue.length > MAX_QUEUE) this.queue.splice(0, this.queue.length - MAX_QUEUE);
    this.enable();
    if (this.queue.length >= FLUSH_AT && this.now() - this.sendFailedAt >= RETRY_MS) this.flush();
    else if (this.timer === null) this.#schedule(FLUSH_MS);
  }

  /** A person signed in: start clean and create the collection record. */
  beginSession() {
    this.#reset();
    return this.enable();
  }

  /** Sign-out or New Identity. */
  forget() {
    this.#reset();
  }

  /** Create the collection record once per sign-in. Resolves true or false. */
  enable() {
    if (this.ensuring) return this.ensuring;
    const bearer = this.token();
    if (!this.config || !bearer || this.recordCreated) return Promise.resolve(this.recordCreated);
    if (this.now() - this.recordFailedAt < RETRY_MS) return Promise.resolve(false);
    const generation = this.generation;
    this.ensuring = this.#post("/consents", { app: this.config.app }, bearer)
      .then(res => !!res && res.ok, () => false)
      .then(ok => {
        if (generation !== this.generation) return ok;
        this.ensuring = null;
        if (ok) {
          this.recordCreated = true;
          this.flush();
        } else {
          this.recordFailedAt = this.now();
        }
        return ok;
      });
    return this.ensuring;
  }

  /** Send up to 100 waiting events. Resolves when the answer is handled. */
  flush() {
    if (this.timer !== null && typeof this.clearTimer === "function") this.clearTimer(this.timer);
    this.timer = null;
    if (this.sending) return this.sending;
    const bearer = this.token();
    if (!this.config || !bearer || !this.queue.length) return Promise.resolve();
    const events = this.queue.splice(0, MAX_QUEUE);
    const generation = this.generation;
    this.sending = this.#post("/events", { app: this.config.app, events }, bearer)
      .then(res => (res ? res.status : 0), () => 0)
      .then(status => {
        if (generation !== this.generation) return;
        this.sending = null;
        if (status >= 200 && status < 300) {
          this.sendFailedAt = 0;
        } else if (status === 400 || status === 413) {
          // malformed: dropped, like the collector
        } else {
          this.sendFailedAt = this.now();
          this.queue.unshift(...events);
          if (this.queue.length > MAX_QUEUE) this.queue.splice(MAX_QUEUE);
          this.#schedule(RETRY_MS);
          return;
        }
        if (this.queue.length) this.#schedule(FLUSH_MS);
      });
    return this.sending;
  }
}
