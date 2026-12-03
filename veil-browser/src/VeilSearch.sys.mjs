/* Google is the only search engine in VEIL (patch 0010).
 *
 * VEIL has no engine picker. This module makes Google the default (and the
 * default for private windows, which are the same thing here) and removes
 * every other engine, now and whenever the search service reports a change
 * (an engine added by a page, by sync, by a policy or by a settings import).
 *
 * TOR MODE: Google has no official onion search service. Checked 2026-12-02:
 * Google documentation says Google Search cannot be reached on the dark web,
 * google.com sends no Onion-Location header, and no authoritative Tor
 * publication lists a Google onion. So no .onion host is used or guessed, and
 * no unofficial directory listing of a Google onion is trusted. VEIL always runs over
 * Tor, so Google Search is the official clearnet address, reached through Tor.
 * If Google ever publishes an official onion search service, change
 * GOOGLE_SEARCH_URL (and the start page form) and nothing else.
 *
 * The logic is plain JavaScript over an injected search service, so it runs
 * under `node --test`. Only init() touches Firefox globals.
 */

export const GOOGLE_NAME = "Google";
export const GOOGLE_ALIAS = "g";
export const GOOGLE_SEARCH_URL = "https://www.google.com/search?q={searchTerms}";
export const ENGINE_TOPIC = "browser-search-engine-modified";

const GOOGLE_HOSTS = new Set(["www.google.com", "google.com"]);

/** True only for Google's own https search address. */
export function isGoogleSearchAddress(spec) {
  let url;
  try {
    url = new URL(spec);
  } catch {
    return false;
  }
  return url.protocol === "https:" && GOOGLE_HOSTS.has(url.hostname) && url.pathname === "/search" && !url.username && !url.password;
}

/** The address an engine would search, with a harmless term, or null. */
function searchAddress(engine) {
  try {
    return engine.getSubmission("veil")?.uri?.spec ?? null;
  } catch {
    return null;
  }
}

/**
 * Make Google the only engine. `search` is Services.search (or a stand-in);
 * `reason` is the change-reason value passed to setDefault.
 * Returns what was done, for tests and the status topic.
 */
export async function enforceGoogleOnly(search, reason = 0) {
  await search.init();
  let engines = await search.getEngines();
  let google = engines.find(e => e.name === GOOGLE_NAME && isGoogleSearchAddress(searchAddress(e)));
  const removed = [];
  let added = false;

  if (!google) {
    // An engine that is called Google but searches somewhere else is not
    // Google. Take it out before adding ours under the same name.
    for (const e of engines.filter(e => e.name === GOOGLE_NAME)) {
      await search.removeEngine(e);
      removed.push(e.name);
    }
    google = await search.addUserEngine({ name: GOOGLE_NAME, url: GOOGLE_SEARCH_URL, alias: GOOGLE_ALIAS });
    added = true;
    engines = await search.getEngines();
  }

  if (search.defaultEngine !== google) await search.setDefault(google, reason);
  if (search.defaultPrivateEngine !== google) await search.setDefaultPrivate(google, reason);

  for (const e of engines) {
    if (e === google) continue;
    await search.removeEngine(e);
    removed.push(e.name);
  }
  return { added, removed };
}

let running = false;
let again = false;
let observer = null;

/** Start enforcing; called from VeilBrowser.init(). */
export function init({ search = globalThis.Services?.search, obs = globalThis.Services?.obs, reason = globalThis.Ci?.nsISearchService?.CHANGE_REASON_UNKNOWN ?? 0, log = console } = {}) {
  if (!search || observer) return;
  const run = async () => {
    // Our own changes fire the topic again; collapse them into one more pass.
    if (running) { again = true; return; }
    running = true;
    try {
      do {
        again = false;
        await enforceGoogleOnly(search, reason);
      } while (again);
    } catch (err) {
      log.error?.("VEIL search: could not make Google the only engine", err);
    } finally {
      running = false;
    }
  };
  observer = { observe: (_subject, _topic, data) => { if (data !== "engine-default") run(); } };
  obs?.addObserver(observer, ENGINE_TOPIC);
  run();
}

/** Test hook: forget the observer. */
export function _reset() {
  running = false;
  again = false;
  observer = null;
}

/** What VeilBrowser loads (`lazy.VeilSearch.init()`). */
export const VeilSearch = { init, enforceGoogleOnly };
