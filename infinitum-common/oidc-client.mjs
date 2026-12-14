// "Sign in with Cumulus://ID" for Infinitum apps (server side).
//
// Each app is a confidential OpenID Connect client of Cumulus://ID. Sign-in
// runs in a popup window, so it works when the app is open in VEIL's side
// panel: the popup signs in on Cumulus://ID's own page, then tells the panel
// to reload and closes itself. The app keeps a signed session cookie.
import crypto from "node:crypto";
import { cookie, redirect, html, json, readBody, signer, randomToken, escapeHtml, hostCookieName } from "./http.mjs";
import { verifyJwt, LOGOUT_EVENT, DELETED_EVENT, SESSION_EPOCH } from "./jwt.mjs";

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const TX_TTL_MS = 10 * 60 * 1000;
// Both cookies are signed with the same key, so each carries its kind: a
// sign-in transaction must never pass as a session, nor the other way round.
const TX_TYP = "cid_tx";
const SESSION_TYP = "app_session";

// Cumulus://ID calls (token exchange, signing keys) are given up on after this,
// so a stalled issuer fails the sign-in instead of leaving it hanging.
const ISSUER_TIMEOUT_MS = 15_000;
// Signing keys are fetched again after this, so a key Cumulus://ID withdraws
// (rotated out after a leak) stops being trusted without restarting the app.
const JWKS_TTL_MS = 60 * 60 * 1000;
// Logout tokens arrive without any sign-in, so made-up key ids may make the
// app fetch the keys again only this often.
const JWKS_REFETCH_MS = 60 * 1000;

export function cidClient({ issuer, clientId, clientSecret, redirectUri, secret, secure = false, fetchImpl = fetch,
                            timeoutMs = ISSUER_TIMEOUT_MS, jwksTtlMs = JWKS_TTL_MS,
                            revoked = memoryRevoked(), onAccountDeleted = () => {} }) {
  // An unset secret (the app's *_CLIENT_SECRET not configured) would be sent
  // as "undefined" and every sign-in would fail at the token endpoint.
  if (typeof clientSecret !== "string" || !clientSecret) {
    throw new Error(`no client secret for Cumulus://ID client "${clientId}"; set the app's *_CLIENT_SECRET`);
  }
  const box = signer(secret);
  // Named per app: cookies ignore the port, so two apps on one host
  // overwrote each other's and signing in to one signed you out of the other.
  const TX_COOKIE = hostCookieName(`cid_tx_${clientId}`, secure);
  const SESSION_COOKIE = hostCookieName(`app_session_${clientId}`, secure);
  let jwksCache = null;
  let jwksFetchedAt = 0;

  async function jwks(force = false) {
    if (!jwksCache || force || Date.now() - jwksFetchedAt >= jwksTtlMs) {
      const r = await fetchImpl(`${issuer}/jwks.json`, { signal: AbortSignal.timeout(timeoutMs) });
      if (!r.ok) throw new Error(`Cumulus://ID keys unavailable (${r.status})`);
      jwksCache = await r.json();
      jwksFetchedAt = Date.now();
    }
    return jwksCache;
  }

  /** Start sign-in: redirect to Cumulus://ID. ?popup=1 when opened as a popup. */
  function login(req, res, ctx) {
    const verifier = randomToken();
    const tx = { typ: TX_TYP, state: randomToken(), nonce: randomToken(), verifier,
                 popup: ctx.query.get("popup") === "1", exp: Date.now() + TX_TTL_MS };
    const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
    const url = new URL(`${issuer}/authorize`);
    url.search = new URLSearchParams({
      response_type: "code", client_id: clientId, redirect_uri: redirectUri, scope: "openid profile email",
      state: tx.state, nonce: tx.nonce, code_challenge: challenge, code_challenge_method: "S256",
    }).toString();
    redirect(res, url.href, { "Set-Cookie": cookie(TX_COOKIE, box.sign(tx), { maxAge: TX_TTL_MS / 1000, secure }) });
  }

  /** Cumulus://ID redirected back: exchange the code and start a session. */
  async function callback(req, res, ctx) {
    const signed = box.verify(ctx.cookies[TX_COOKIE]);
    const tx = signed?.typ === TX_TYP && typeof signed.state === "string" && typeof signed.nonce === "string"
      && typeof signed.verifier === "string" && typeof signed.exp === "number" ? signed : null;
    const clear = cookie(TX_COOKIE, "", { maxAge: 0, secure });
    const fail = msg => html(res, 400, page("Sign-in failed", `<p>${escapeHtml(msg)}</p><p><a href="/">Back</a></p>`), { "Set-Cookie": clear });
    // A wrong state is not this sign-in coming back (another site can send
    // anyone here with made-up values): leave the real one in progress.
    if (!tx || ctx.query.get("state") !== tx.state) {
      return html(res, 400, page("Sign-in failed", "<p>This sign-in has expired or was not started here. Please try again.</p><p><a href=\"/\">Back</a></p>"));
    }
    if (ctx.query.get("error")) return fail(`Cumulus://ID said: ${ctx.query.get("error")}`);
    const code = ctx.query.get("code");
    if (!code) return fail("Cumulus://ID returned no code.");

    let r;
    try {
      r = await fetchImpl(`${issuer}/token`, {
        method: "POST", signal: AbortSignal.timeout(timeoutMs),
        headers: {
          "Content-Type": "application/x-www-form-urlencoded",
          Authorization: "Basic " + Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString("base64"),
        },
        body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: tx.verifier }).toString(),
      });
    } catch {
      return fail("Cumulus://ID could not be reached. Please try again.");
    }
    if (!r.ok) return fail(`Token request failed (${r.status}).`);
    let tokens;
    try { tokens = await r.json(); } catch { return fail("Cumulus://ID sent an unreadable token response."); }
    const check = async force => verifyJwt(tokens?.id_token, await jwks(force), { issuer, audience: clientId, nonce: tx.nonce });
    let claims;
    try {
      try {
        claims = await check(false);
      } catch (err) {
        if (err.message !== "unknown signing key") throw err;
        claims = await check(true);                   // keys rotated: fetch them again once
      }
    } catch (err) {
      return fail(`ID token rejected: ${err.message}`);
    }
    if (typeof claims?.sub !== "string" || !claims.sub) return fail("ID token rejected: no subject");
    // Text claims only: anything else would be stored in the cookie and break user() later.
    const text = v => (typeof v === "string" ? v : "");
    const session = box.sign({ typ: SESSION_TYP, sub: claims.sub, name: text(claims.name), email: text(claims.email),
                               epoch: epochOf(claims[SESSION_EPOCH]), exp: Date.now() + SESSION_TTL_MS });
    const cookies = [clear, cookie(SESSION_COOKIE, session, { maxAge: SESSION_TTL_MS / 1000, secure })];
    if (tx.popup) {
      // Tell the panel (window.opener) to reload, then close the popup.
      return html(res, 200, page("Signed in", `<p>Signed in. You can close this window.</p><script src="/static/common/popup-done.js"></script>`), { "Set-Cookie": cookies });
    }
    redirect(res, "/", { "Set-Cookie": cookies });
  }

  function user(ctx) {
    const s = box.verify(ctx.cookies[SESSION_COOKIE]);
    if (s?.typ !== SESSION_TYP || typeof s.sub !== "string" || !s.sub || typeof s.exp !== "number") return null;
    // The cookie outlives the account and the password: after a deletion, or a
    // password change since this sign-in, it is signed out here.
    if (revoked.isDeleted(s.sub) || epochOf(s.epoch) < revoked.epoch(s.sub)) return null;
    return { sub: s.sub, name: typeof s.name === "string" ? s.name : "", email: typeof s.email === "string" ? s.email : "" };
  }

  // Sign-out is a plain link (GET), so another site could send a visitor's
  // browser here and sign them out. Browsers say where a request came from
  // in Sec-Fetch-Site: only the app's own pages ("same-origin") and an
  // address typed or bookmarked by the user ("none") sign out. A browser
  // that sends no such header is let through.
  function logout(req, res) {
    const site = req?.headers?.["sec-fetch-site"];
    if (site !== undefined && site !== "same-origin" && site !== "none") return redirect(res, "/");
    redirect(res, "/", { "Set-Cookie": cookie(SESSION_COOKIE, "", { maxAge: 0, secure }) });
  }

  /**
   * Cumulus://ID, server to server: an account was deleted, or its password
   * changed. Only its signed logout token is trusted. A failure past that check answers 500, and
   * Cumulus://ID sends the notice again.
   */
  async function backchannelLogout(req, res) {
    const token = (await readBody(req)).logout_token;
    const check = async force => verifyJwt(token, await jwks(force), { issuer, audience: clientId });
    let claims;
    try {
      try {
        claims = await check(false);
      } catch (err) {
        if (err.message !== "unknown signing key" || Date.now() - jwksFetchedAt < JWKS_REFETCH_MS) throw err;
        claims = await check(true);
      }
    } catch {
      return json(res, 400, { error: "invalid_request" });
    }
    const event = name => !!claims.events && typeof claims.events === "object" && Object.hasOwn(claims.events, name);
    // A nonce marks an ID token, which must never pass as a logout token.
    const gone = event(DELETED_EVENT);
    if (claims.nonce !== undefined || typeof claims.sub !== "string" || !claims.sub
        || !event(LOGOUT_EVENT) || !(gone || epochOf(claims[SESSION_EPOCH]))) {
      return json(res, 400, { error: "invalid_request" });
    }
    if (gone) {
      revoked.delete(claims.sub);
      await onAccountDeleted(claims.sub);
    } else {
      revoked.endBefore(claims.sub, claims[SESSION_EPOCH]);
    }
    json(res, 200, {});
  }

  return { login, callback, user, logout, backchannelLogout, isDeleted: sub => revoked.isDeleted(sub) };
}

const epochOf = v => (Number.isSafeInteger(v) && v > 0 ? v : 0);

function memoryRevoked() {
  const gone = new Set();
  const epochs = new Map();
  return {
    isDeleted: sub => gone.has(sub),
    delete: sub => gone.add(sub),
    epoch: sub => epochs.get(sub) || 0,
    endBefore: (sub, epoch) => epochs.set(sub, Math.max(epoch, epochs.get(sub) || 0)),
  };
}

function page(title, body) {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><link rel="stylesheet" href="/static/common/app.css"></head><body class="message"><main>${body}</main></body></html>`;
}
