// HRVST usage for the Infinitum apps in VEIL's side panel (SCALVS.ai, /CNDCTR/).
//
// The page runs HRVST's official collector, copied unchanged into
// static/hrvst-usage.js from InfinitumCorp/hrvst src/collector/hrvst-usage.js.
// It sends to HRVST's usage API (README, "Usage collection"):
//   POST {endpoint}/consents { app }                 creates the collection record
//   POST {endpoint}/events   { app, events: [...] }  at most 100 per batch
// with the person's Cumulus://ID access token as the bearer.
//
// The server's part: say where HRVST is (HRVST_USAGE_ENDPOINT), allow that
// origin in the page's CSP connect-src, and hand the signed-in person's own
// access token to their page. With no endpoint set, the page loads no
// collector and sends nothing. No HRVST host is built in.

/** HRVST's app id rule (src/usage.ts APP_ID). */
export const APP_ID = /^[a-z][a-z0-9-]{1,40}$/;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Read HRVST_USAGE_ENDPOINT. Returns { endpoint, origin } or null when unset.
 * Throws on a bad value, so a misconfigured server stops at start instead of
 * quietly collecting nowhere (HRVST's own server does the same).
 * The endpoint must be https and end in /v1/usage; plain http is accepted
 * only on this machine, for the local demo.
 */
export function hrvstEndpoint(value) {
  if (value === undefined || value === null || String(value).trim() === "") return null;
  let url;
  try { url = new URL(String(value).trim()); } catch { throw new Error("HRVST_USAGE_ENDPOINT is not a URL"); }
  const local = url.protocol === "http:" && LOOPBACK.has(url.hostname);
  if (url.protocol !== "https:" && !local) throw new Error("HRVST_USAGE_ENDPOINT must be https");
  if (url.username || url.password || url.search || url.hash) throw new Error("HRVST_USAGE_ENDPOINT must be a plain URL");
  const endpoint = url.href.replace(/\/+$/, "");
  if (!endpoint.endsWith("/v1/usage")) throw new Error("HRVST_USAGE_ENDPOINT must end in /v1/usage");
  return { endpoint, origin: url.origin };
}

/** { endpoint, origin, app } for an app, or null when HRVST is not configured. */
export function hrvstConfig(app, value) {
  if (!APP_ID.test(app)) throw new Error(`bad HRVST app id: ${app}`);
  const ep = hrvstEndpoint(value);
  return ep ? { ...ep, app } : null;
}

/** The default CSP with the HRVST origin added to connect-src, and nothing else changed. */
export function cspWithHrvst(csp, hrvst) {
  if (!hrvst) return csp;
  return csp.replace(/connect-src ([^;]*)/, (m, list) => `connect-src ${list} ${hrvst.origin}`);
}
