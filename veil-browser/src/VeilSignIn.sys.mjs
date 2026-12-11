/* VEIL Sign In: the browser side of the "Sign In" link on the start page.
 *
 * VEIL stays anonymous at the network level whether or not the user signs
 * in: every connection, including sign-in, goes over Tor, so no site learns
 * the user's IP address or location. Signing in tells only the Infinitum
 * service (Cumulus://ID) who the user is, and New Identity clears that
 * session like any other.
 *
 * Security rules this module enforces:
 *  - The sign-in address comes from the signed app registry bundled with
 *    the browser, never from the start page. A compromised or spoofed page
 *    therefore cannot send the user to a look-alike sign-in site.
 *  - Only https:// addresses are opened, in a normal new tab, so the user
 *    sees the real address bar and the site's certificate.
 *  - Nothing here reads, stores or fills passwords.
 *
 * Sign In goes to Cumulus://ID:
 *  - When the registry carries Cumulus://ID's sign-in addresses
 *    (registry.signin.cid), Sign In runs the full Cumulus://ID sign-in
 *    (VeilCumulusID.sys.mjs) and the start page shows the user signed in.
 *  - Until then, Sign In opens the Cumulus://ID page (registry.signin.url).
 *
 * Wired up by patch 0002 ([chrome]) in the about:veil-home parent actor:
 *   case "VEIL:OpenSignIn": await VeilSignIn.open({ registry, openTab, cumulusId }); break;
 *   case "VEIL:GetAccount": reply("VEIL:Account", VeilSignIn.account()); break;
 * and in a navigation listener on every tab:
 *   if (cumulusId.isRedirect(url)) { cancel(); closeTab();
 *     await VeilSignIn.finish({ cumulusId, address: url }); }
 */

export class SignInError extends Error {}

/** Return the sign-in URL from a verified registry, or throw. */
export function signInUrl(registry) {
  const entry = registry && registry.signin;
  if (!entry || typeof entry.url !== "string") {
    throw new SignInError("this build has no sign-in address");
  }
  let url;
  try {
    url = new URL(entry.url);
  } catch {
    throw new SignInError("sign-in address is not a valid URL");
  }
  if (url.protocol !== "https:") throw new SignInError("sign-in address must use https");
  if (url.username || url.password) throw new SignInError("sign-in address must not carry credentials");
  return url.href;
}

/** Account state shown on the start page. expiresAt is when the Cumulus://ID
 * session ends (ms since the epoch); after it the user is no longer signed in. */
const state = { signedIn: false, name: "", expiresAt: Infinity };
const listeners = new Set();

/** setTimeout in Node and in browser system modules alike. */
function timers() {
  if (typeof globalThis.setTimeout === "function") return globalThis;
  return globalThis.ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
}
// Longest delay setTimeout takes; a later expiry is reached in steps.
const MAX_DELAY_MS = 2 ** 31 - 1;
let expiryTimer = null;

function notify() {
  // One broken start page must not keep the others showing a stale account.
  for (const fn of listeners) {
    try { fn(VeilSignIn.account()); } catch (err) { console.error("VeilSignIn listener failed", err); }
  }
}

/** When the session runs out, tell open start pages, so they offer Sign In
 * again without being reloaded. */
function scheduleExpiry() {
  const { setTimeout, clearTimeout } = timers();
  if (expiryTimer !== null) clearTimeout(expiryTimer);
  expiryTimer = null;
  if (!state.signedIn || !Number.isFinite(state.expiresAt)) return;
  const delay = state.expiresAt - Date.now();
  if (delay <= 0) return;                               // already shown as signed out
  expiryTimer = setTimeout(() => {
    expiryTimer = null;
    if (Date.now() < state.expiresAt) scheduleExpiry(); // a long wait, or an early timer
    else notify();
  }, Math.min(delay, MAX_DELAY_MS));
  // Node: a pending expiry must not keep the process alive. (Gecko returns a number.)
  expiryTimer?.unref?.();
}

export const VeilSignIn = {
  /**
   * Sign In: start Cumulus://ID sign-in when it is configured, otherwise
   * open the Cumulus://ID page in a new foreground tab.
   */
  async open({ registry, openTab, cumulusId = null }) {
    if (cumulusId && cumulusId.enabled) return cumulusId.start();
    const href = signInUrl(registry);
    openTab(href, { inBackground: false, relatedToCurrent: true });
    return href;
  },

  /** The Cumulus://ID redirect arrived: finish sign-in and update the page. */
  async finish({ cumulusId, address }) {
    try {
      const account = await cumulusId.handleRedirect(address);
      this.setAccount(account);
      return account;
    } catch (err) {
      // A failed or forged redirect (any page can navigate to the redirect
      // address) leaves an existing session alone: show what is really held.
      let still = false;
      try { still = typeof cumulusId.signedIn === "function" && cumulusId.signedIn() === true; } catch { still = false; }
      if (!still) this.setAccount({ signedIn: false });
      throw err;
    }
  },

  /** Current account state, as sent to the start page. */
  account(now = Date.now()) {
    // An expired session is not shown as signed in: Cumulus://ID no longer
    // counts it (CumulusID.signedIn()), so Sign In must be offered again.
    const signedIn = state.signedIn && now < state.expiresAt;
    return { signedIn, name: signedIn ? state.name : "" };
  },

  /** Called when Cumulus://ID sign-in finishes or the user signs out. */
  setAccount({ signedIn, name = "", expiresAt = Infinity }) {
    state.signedIn = signedIn === true;
    state.name = state.signedIn && typeof name === "string" ? name.slice(0, 64) : "";
    // Anything but a real time (NaN, a string) is read as already expired.
    state.expiresAt = !state.signedIn ? Infinity
      : expiresAt === Infinity || Number.isFinite(expiresAt) ? expiresAt : -Infinity;
    scheduleExpiry();
    notify();
  },

  /** New Identity forgets the account along with every other session. */
  onNewIdentity(cumulusId = null) {
    try {
      if (cumulusId) cumulusId.forget();
    } finally {
      this.setAccount({ signedIn: false });                // signed out even if forget() failed
    }
  },

  /** Start pages subscribe to update "Sign In" / "Signed in" live. */
  subscribe(fn) {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};
