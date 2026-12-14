// Cumulus://ID — one account for everything Infinitum.
//
// An OpenID Connect provider (authorization code flow with PKCE):
//   GET  /.well-known/openid-configuration   discovery
//   GET  /jwks.json                          public signing keys
//   GET  /authorize                          start sign-in (shows sign-in page if needed)
//   POST /token                              exchange a code for tokens
//   GET|POST /userinfo                       profile for an access token
//   GET|POST /login, /register, /logout      account pages
//   GET|POST /password                       change the password
//   GET  /                                   account page
//
// When an account is deleted or its password changes, each client with a
// backchannel_logout_uri is sent a signed logout token (OpenID Connect Back-Channel Logout 1.0).
//
// Security choices:
//  - Passwords are hashed with scrypt; the plain password is never stored.
//  - Redirect addresses must match a registered address exactly.
//  - Public clients (the VEIL browser) must use PKCE with S256; a verifier
//    for a code issued without a challenge is refused (PKCE downgrade).
//  - Codes are single-use and expire after 60 seconds.
//  - An app can require a recent sign-in (max_age or prompt=login).
//  - A sign-out another site sends the browser to (an app's, or anyone's) is
//    only done after the person confirms it.
//  - Forms carry a CSRF token (double-submit cookie) and are refused when the
//    browser says another site or a sibling subdomain sent them; failed
//    sign-ins are rate-limited per email address and per client address.
//  - On an https issuer the cookies are named "__Host-…", so a sibling
//    subdomain can't plant them.
//  - Sign-ups are limited per client address (per /64 for IPv6).
//  - Behind a reverse proxy set CID_TRUST_PROXY=1, or everyone shares the
//    proxy's address limits.
//  - Changing the password needs the current one (rate-limited like sign-in)
//    and ends the account's other sessions, codes and access tokens, and tells
//    the apps to end theirs.
//  - At most MAX_PASSWORD_WORK password checks and hashes queue at once;
//    past that, sign-in and sign-up answer 503 (busy) instead of waiting.
//  - Pages cannot be framed, except by origins listed in frameAncestors
//    (used only by the local prototype).
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  createApp, html, json, redirect, send, cookie, readBody, escapeHtml, DEFAULT_CSP,
  signer, persistentSecret, jsonStore, randomToken, listen, runMain, clientAddress, addressBucket, hostCookieName,
} from "../infinitum-common/http.mjs";
import { loadSigningKey, signJwt, LOGOUT_EVENT, DELETED_EVENT, SESSION_EPOCH } from "../infinitum-common/jwt.mjs";
import { createAtRest } from "../infinitum-common/store.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CODE_TTL_MS = 60 * 1000;
const TOKEN_TTL_S = 60 * 60;
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const REQUEST_TTL_MS = 10 * 60 * 1000;
const MAX_FAILURES = 5;
const MAX_EMAIL = 254;          // registration refuses longer addresses
// Password checks and hashes waiting for or running on the thread pool. Each
// scrypt takes tens of milliseconds and libuv runs four at once, so a flood of
// made-up sign-ins or sign-ups queued without limit and every real sign-in
// waited behind it. Past this many, new ones are told to try again (503).
const MAX_PASSWORD_WORK = 64;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
// Failed sign-ins one address may make in that window, across all emails: the
// per-email limit alone lets one client try a common password on every account.
// High, because many people can share an address (a Tor exit, an office).
const MAX_ADDRESS_FAILURES = 100;
// Sign-ups one address may make in the window. Without a limit a script could
// fill the account store, or ask which addresses have an account, without end.
const MAX_SIGNUPS = 20;
const SIGNUP_WINDOW_MS = 60 * 60 * 1000;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 32 };
const SWEEP_INTERVAL_MS = 60 * 1000;
// Telling apps that an account was deleted: each attempt is given up on after
// NOTICE_TIMEOUT_MS, and an app that stays unreachable is tried for NOTICE_TTL_MS.
const NOTICE_TIMEOUT_MS = 10 * 1000;
const NOTICE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// A password-change notice only ends app sessions, and those last 12 hours.
const SESSION_NOTICE_TTL_MS = 13 * 60 * 60 * 1000;

// ---- passwords -----------------------------------------------------------

// The async forms run scrypt on libuv's thread pool. scryptSync (N=16384,
// r=8: 16 MB and tens of milliseconds) held the event loop for every sign-in
// and sign-up, so a burst of POST /login with made-up addresses stalled every
// other request, /token and /userinfo included. The server uses the async
// forms; the sync ones stay for scripts and tests.
const scryptAsync = (password, salt, keylen, opts) => new Promise((resolve, reject) =>
  crypto.scrypt(password, salt, keylen, opts, (err, key) => err ? reject(err) : resolve(key)));

function formatHash(salt, hash) {
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString("base64url")}$${hash.toString("base64url")}`;
}

// A stored record split into scrypt inputs, or null when it is damaged.
function parseHash(stored) {
  const parts = String(stored).split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return null;
  const [, N, r, p, salt, hash] = parts;
  const expected = Buffer.from(hash, "base64url");
  const saltBytes = Buffer.from(salt, "base64url");
  // A damaged record must never verify: an empty hash would make any
  // password "match" (two empty buffers compare equal).
  if (expected.length < 16 || saltBytes.length < 8) return null;
  return { expected, saltBytes, opts: { N: +N, r: +r, p: +p, maxmem: 256 * 1024 * 1024 } };
}

export function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return formatHash(salt, crypto.scryptSync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }));
}

export async function hashPasswordAsync(password) {
  const salt = crypto.randomBytes(16);
  return formatHash(salt, await scryptAsync(password, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p }));
}

export function checkPassword(password, stored) {
  const h = parseHash(stored);
  if (!h) return false;
  try {
    return crypto.timingSafeEqual(h.expected, crypto.scryptSync(password, h.saltBytes, h.expected.length, h.opts));
  } catch {
    return false;                                   // bad cost parameters in the record
  }
}

export async function checkPasswordAsync(password, stored) {
  const h = parseHash(stored);
  if (!h) return false;
  try {
    return crypto.timingSafeEqual(h.expected, await scryptAsync(password, h.saltBytes, h.expected.length, h.opts));
  } catch {
    return false;                                   // bad cost parameters in the record
  }
}

// A real hash to compare against when the email is unknown, so a missing
// account takes as long as a wrong password.
const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"));

/**
 * A form body with text fields only. Forms post strings, but a JSON body can
 * carry objects and arrays: String() of {"toString": 1} throws (a 500), and
 * ["x"] would pass for "x". Anything that isn't a string becomes "".
 */
export function textFields(body) {
  const out = Object.create(null);
  for (const [k, v] of Object.entries(body || {})) out[k] = typeof v === "string" ? v : "";
  return out;
}

export function validateRegistration({ name, email, password, confirm }) {
  const errors = [];
  name = String(name || "").trim();
  email = String(email || "").trim().toLowerCase();
  password = String(password || "");
  if (!name || name.length > 80) errors.push("Enter your name (up to 80 characters).");
  // Length first: the pattern backtracks for seconds on a long run of dots,
  // and the whole service waits for it.
  if (email.length > MAX_EMAIL || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) errors.push("Enter a valid email address.");
  errors.push(...passwordErrors(password, email, confirm));
  return { errors, name, email, password };
}

/** The rules a new password must meet, at sign-up and when it is changed. */
function passwordErrors(password, email, confirm) {
  const errors = [];
  if (password.length < 10) errors.push("Use a password of at least 10 characters.");
  if (password.length > 200) errors.push("Use a password of at most 200 characters.");
  if (password && password.toLowerCase() === email) errors.push("Your password can't be your email address.");
  if (confirm !== undefined && password !== confirm) errors.push("The two passwords don't match.");
  return errors;
}

// ---- the service -----------------------------------------------------------

/**
 * Refuse to start with a client list that would fail later or, worse, fail
 * open: a client whose type is neither "public" nor "confidential" (a typo
 * such as "Public") would get no client authentication at /token and no PKCE
 * requirement at /authorize.
 */
export function checkClients(clients) {
  if (!Array.isArray(clients)) throw new Error("clients must be a list");
  const seen = new Set();
  const urls = (c, field, required) => {
    const list = c[field];
    if (list === undefined && !required) return;
    if (!Array.isArray(list) || (required && !list.length)) {
      throw new Error(`client ${c.client_id}: ${field} must be a ${required ? "non-empty " : ""}list of addresses`);
    }
    for (const u of list) {
      let parsed = null;
      try { parsed = new URL(u); } catch { /* reported below */ }
      if (typeof u !== "string" || !parsed || !/^https?:$/.test(parsed.protocol) || parsed.username || parsed.password) {
        throw new Error(`client ${c.client_id}: ${field} has a bad address ${JSON.stringify(u)}`);
      }
    }
  };
  for (const c of clients) {
    if (!c || typeof c !== "object") throw new Error("each client must be an object");
    if (typeof c.client_id !== "string" || !c.client_id) throw new Error("each client needs a client_id");
    if (seen.has(c.client_id)) throw new Error(`client ${c.client_id} is listed twice`);
    seen.add(c.client_id);
    if (c.type !== "public" && c.type !== "confidential") {
      throw new Error(`client ${c.client_id}: type must be "public" or "confidential"`);
    }
    if (c.type === "confidential" && (typeof c.secret !== "string" || !c.secret)) throw new Error(`client ${c.client_id} needs a secret`);
    urls(c, "redirect_uris", true);
    urls(c, "post_logout_redirect_uris", false);
    urls(c, "allowed_origins", false);
    if (c.backchannel_logout_uri !== undefined) {
      urls({ client_id: c.client_id, backchannel_logout_uri: [c.backchannel_logout_uri] }, "backchannel_logout_uri", true);
    }
  }
}

/**
 * clients: [{ client_id, name, type: "public"|"confidential", secret?,
 *             redirect_uris: [...], post_logout_redirect_uris?: [...],
 *             allowed_origins?: [...],     // CORS for the token endpoint
 *             backchannel_logout_uri? }]   // told of deletions and password changes
 */
export function createCumulusID({ issuer, dataDir, clients, frameAncestors = "'none'", secure = issuer.startsWith("https:"), demoBanner = false,
                                  maxPasswordWork = MAX_PASSWORD_WORK, maxSignups = MAX_SIGNUPS,
                                  maxAddressFailures = MAX_ADDRESS_FAILURES,
                                  trustProxy = false, env = k => process.env[k], log = console, fetchImpl = fetch }) {
  checkClients(clients);                       // before anything is written to dataDir
  const key = loadSigningKey(dataDir);
  const box = signer(persistentSecret(dataDir, "cookie-secret"));
  const store = jsonStore(path.join(dataDir, "users.json"), { users: {} });
  // Account fields (name, email) are sealed at rest under the Cumulus://ID
  // environment's master key; each envelope binds its user id. Passwords stay
  // scrypt-hashed as before (a hash is not a secret to protect with GCM).
  const atRest = createAtRest({ env, product: "cumulus-id", log });
  // A hand-edited store without a users table gets an empty one; a users
  // table that isn't an object stops start-up (as a damaged file does), rather
  // than every sign-in failing with a 500.
  if (store.get().users === undefined) store.get().users = {};
  const table = store.get().users;
  if (!table || typeof table !== "object" || Array.isArray(table)) {
    throw new Error(`${path.join(dataDir, "users.json")}: "users" is not an object; restore it from backup`);
  }
  // Notices not yet accepted by their app: id -> { sub, clientId, at, epoch? };
  // with an epoch the password changed, without one the account was deleted.
  // Kept with the accounts, so one save both makes the change and queues
  // them. They hold no name or email.
  if (store.get().notices === undefined) store.get().notices = {};
  const notices = store.get().notices;
  if (!notices || typeof notices !== "object" || Array.isArray(notices)) {
    throw new Error(`${path.join(dataDir, "users.json")}: "notices" is not an object; restore it from backup`);
  }
  const clientById = new Map(clients.map(c => [c.client_id, c]));
  const SID_COOKIE = hostCookieName("cid_sid", secure);
  const CSRF_COOKIE = hostCookieName("cid_csrf", secure);

  const sessions = new Map();     // sid -> { sub, exp, authTime }
  const codes = new Map();        // code -> { ... }
  const accessTokens = new Map(); // token -> { sub, clientId, scope, exp }
  const failures = new Map();     // email -> [timestamps]
  const signups = new Map();      // client address -> [timestamps]
  const addressFailures = new Map(); // client address -> [timestamps]
  let passwordWork = 0;           // scrypt calls queued or running

  const BUSY = "Cumulus://ID is busy right now. Wait a moment and try again.";
  const passwordBusy = () => passwordWork >= maxPasswordWork;
  async function passwordJob(work) {
    passwordWork++;
    try { return await work(); } finally { passwordWork--; }
  }

  // Drop expired sessions, codes, tokens and old failure records, so the
  // maps do not grow without bound on a long-running server. Runs at most
  // once a minute, from inside request handling (no timers to clean up).
  let lastSweep = Date.now();
  function sweep(now = Date.now()) {
    if (now - lastSweep < SWEEP_INTERVAL_MS) return;
    lastSweep = now;
    deliverNotices();
    for (const m of [sessions, codes, accessTokens]) {
      for (const [k, v] of m) if (v.exp < now) m.delete(k);
    }
    for (const [email, list] of failures) {
      if (!list.some(t => now - t < FAILURE_WINDOW_MS)) failures.delete(email);
    }
    for (const [address, list] of signups) {
      if (!list.some(t => now - t < SIGNUP_WINDOW_MS)) signups.delete(address);
    }
    for (const [address, list] of addressFailures) {
      if (!list.some(t => now - t < FAILURE_WINDOW_MS)) addressFailures.delete(address);
    }
  }

  // ---- logout notices ----
  async function sendNotice(id, notice) {
    const uri = clientById.get(notice?.clientId)?.backchannel_logout_uri;
    // Unsendable (app no longer registered, damaged entry) or too old.
    const deletion = notice?.epoch === undefined;
    const ttl = deletion ? NOTICE_TTL_MS : SESSION_NOTICE_TTL_MS;
    if (!uri || typeof notice.sub !== "string" || !(Date.now() - notice.at < ttl)) return true;
    const now = Math.floor(Date.now() / 1000);
    const token = signJwt({
      iss: issuer, sub: notice.sub, aud: notice.clientId, iat: now, exp: now + 120, jti: id,
      events: { [LOGOUT_EVENT]: {}, ...(deletion ? { [DELETED_EVENT]: {} } : {}) },
      ...(deletion ? {} : { [SESSION_EPOCH]: notice.epoch }),
    }, key);
    try {
      const r = await fetchImpl(uri, {
        method: "POST", redirect: "error", signal: AbortSignal.timeout(NOTICE_TIMEOUT_MS),
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ logout_token: token }).toString(),
      });
      await r.body?.cancel();
      if (r.ok) return true;
      log.warn?.(`[cumulus-id] ${notice.clientId} refused a logout notice (${r.status}); will retry`);
    } catch (err) {
      log.warn?.(`[cumulus-id] ${notice.clientId} couldn't be sent a logout notice (${err?.message || err}); will retry`);
    }
    return false;
  }

  // One pass at a time; a call during a pass runs another after it. Never rejects.
  let delivery = Promise.resolve();
  function deliverNotices() {
    delivery = delivery.then(async () => {
      const done = await Promise.all(Object.entries(notices).map(async ([id, n]) => await sendNotice(id, n) ? id : null));
      const sent = done.filter(id => id !== null);
      if (!sent.length) return;
      for (const id of sent) delete notices[id];
      store.save();
    }).catch(err => log.error?.("[cumulus-id] logout notices:", err?.message || err));
    return delivery;
  }

  const users = () => store.get().users;
  // One notice for every client that wants them; returns their ids.
  const queueNotices = (sub, extra = {}) => clients.filter(c => c.backchannel_logout_uri).map(c => {
    const id = randomToken(16);
    notices[id] = { sub, clientId: c.client_id, at: Date.now(), ...extra };
    return id;
  });
  // Sealed fields are opened on the way out; legacy plaintext passes through.
  const viewUser = u => u && ({ ...u,
    name: atRest.open("account-name", u.id, u.name),
    email: atRest.open("account-email", u.id, u.email),
  });
  // A damaged entry (null, a number) is skipped, not a TypeError for everyone.
  const findByEmail = email => {
    for (const u of Object.values(users())) {
      if (u && typeof u === "object" && atRest.open("account-email", u.id, u.email) === email) return u;
    }
    return null;
  };

  // ---- helpers ----
  function currentUser(ctx) {
    const s = sessions.get(ctx.cookies[SID_COOKIE]);
    if (!s || s.exp < Date.now()) return null;
    const u = Object.hasOwn(users(), s.sub) ? users()[s.sub] : null;
    return u && typeof u === "object" ? { ...viewUser(u), authTime: s.authTime } : null;
  }

  // A new session replaces the one this browser had: the old id stops working
  // on the server too (signing in as someone else, or again, must not leave
  // the previous session valid for its whole lifetime to whoever holds it).
  function startSession(res, sub, ctx) {
    if (typeof ctx?.cookies?.[SID_COOKIE] === "string") sessions.delete(ctx.cookies[SID_COOKIE]);
    const sid = randomToken();
    sessions.set(sid, { sub, exp: Date.now() + SESSION_TTL_MS, authTime: Math.floor(Date.now() / 1000) });
    return cookie(SID_COOKIE, sid, { maxAge: SESSION_TTL_MS / 1000, secure });
  }

  function csrf(ctx) {
    const existing = ctx.cookies[CSRF_COOKIE];
    const token = existing && /^[A-Za-z0-9_-]{20,}$/.test(existing) ? existing : randomToken(24);
    return { token, setCookie: existing === token ? null : cookie(CSRF_COOKIE, token, { secure }) };
  }
  // The token must match, and the browser must not say the form came from
  // somewhere else: a sibling subdomain can plant the cookie half for the
  // parent domain. "same-site" is such a sibling; no header (an older browser,
  // or plain http off this machine) leaves the token as the check.
  function checkCsrf(req, ctx, body) {
    const site = req.headers["sec-fetch-site"];
    if (site === "same-site" || site === "cross-site") {
      throw Object.assign(new Error("This form was sent from another site. Open the page again and retry."), { status: 400 });
    }
    const a = Buffer.from(String(ctx.cookies[CSRF_COOKIE] || ""));
    const b = Buffer.from(String(body.csrf || ""));
    if (!a.length || a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      throw Object.assign(new Error("This form expired. Go back and try again."), { status: 400 });
    }
  }

  function tooManyFailures(email) {
    const now = Date.now();
    const list = (failures.get(email) || []).filter(t => now - t < FAILURE_WINDOW_MS);
    failures.set(email, list);
    return list.length >= MAX_FAILURES;
  }

  const addressOf = req => addressBucket(clientAddress(req, trustProxy)) || "unknown";
  const recentAddressFailures = address => (addressFailures.get(address) || []).filter(t => Date.now() - t < FAILURE_WINDOW_MS);

  function clientAuth(req, body) {
    let id = body.client_id, secret = body.client_secret;
    const h = String(req.headers.authorization || "");
    const basic = /^Basic +(.*)$/i.exec(h);           // scheme names are case-insensitive (RFC 9110 11.1)
    if (basic) {
      const decoded = Buffer.from(basic[1], "base64").toString();
      const i = decoded.indexOf(":");
      try {
        id = decodeURIComponent(i < 0 ? decoded : decoded.slice(0, i));
        secret = decodeURIComponent(i < 0 ? "" : decoded.slice(i + 1));
      } catch {
        return null;                                  // malformed %-encoding
      }
    }
    const client = clientById.get(id);
    if (!client) return null;
    if (client.type === "confidential") {
      const a = Buffer.from(String(secret || "")), b = Buffer.from(client.secret);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    }
    return client;
  }

  function cors(req, res, client) {
    const origin = req.headers.origin;
    if (origin && client && (client.allowed_origins || []).includes(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    }
  }

  // The client isn't known at preflight time: any client's allowed origin passes.
  function preflight(req, res, methods, headers) {
    const origin = req.headers.origin;
    if (clients.some(c => (c.allowed_origins || []).includes(origin))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Access-Control-Allow-Methods", methods);
      res.setHeader("Access-Control-Allow-Headers", headers);
      res.setHeader("Vary", "Origin");
    }
    send(res, 204, "");
  }

  function userinfo(req, res) {
    const h = String(req.headers.authorization || "");
    const bearer = /^Bearer +(.*)$/i.exec(h);
    const t = bearer ? accessTokens.get(bearer[1]) : null;
    if (!t || t.exp < Date.now()) return json(res, 401, { error: "invalid_token" }, { "WWW-Authenticate": "Bearer" });
    cors(req, res, clientById.get(t.clientId));
    const u = viewUser(users()[t.sub]);
    if (!u) return json(res, 401, { error: "invalid_token" }, { "WWW-Authenticate": "Bearer" });
    const scopes = t.scope.split(" ");
    json(res, 200, { sub: u.id, ...(scopes.includes("profile") ? { name: u.name } : {}), ...(scopes.includes("email") ? { email: u.email } : {}) });
  }

  /** Validate an authorization request. Returns {params, client} or {error, redirectable}. */
  function checkAuthRequest(q) {
    const get = k => (typeof q.get === "function" ? q.get(k) : q[k]) ?? null;
    const client = clientById.get(get("client_id"));
    if (!client) return { error: "This app isn't registered with Cumulus://ID." };
    const redirectUri = get("redirect_uri");
    if (!client.redirect_uris.includes(redirectUri)) return { error: "This app's return address isn't registered with Cumulus://ID." };
    const params = {
      response_type: get("response_type"), client_id: client.client_id, redirect_uri: redirectUri, state: get("state"), nonce: get("nonce"),
      scope: get("scope") || "", code_challenge: get("code_challenge"), code_challenge_method: get("code_challenge_method"),
      prompt: get("prompt"), max_age: get("max_age") || null,
    };
    const back = error => ({ error, redirectable: true, params, client });
    if (get("response_type") !== "code") return back("unsupported_response_type");
    if (!params.scope.split(" ").includes("openid")) return back("invalid_scope");
    if (client.type === "public" && !params.code_challenge) return back("invalid_request");
    if (params.code_challenge && params.code_challenge_method !== "S256") return back("invalid_request");
    if (params.code_challenge && !/^[A-Za-z0-9_-]{43}$/.test(params.code_challenge)) return back("invalid_request");
    // prompt is a space-separated list (OIDC Core 3.1.2.1); "none" may not be combined.
    const prompts = String(params.prompt || "").split(" ").filter(Boolean);
    if (prompts.includes("none") && prompts.length > 1) return back("invalid_request");
    if (params.max_age !== null && !/^\d{1,10}$/.test(params.max_age)) return back("invalid_request");
    return { params, client };
  }

  // max_age (OIDC Core 3.1.2.1): the most seconds since the person last typed
  // their password that the app accepts. 0 means "ask again now".
  function signInTooOld(params, user) {
    if (params.max_age === null) return false;
    const maxAge = Number(params.max_age);
    return maxAge === 0 || Math.floor(Date.now() / 1000) - user.authTime > maxAge;
  }

  function errorRedirect(res, params, error) {
    const u = new URL(params.redirect_uri);
    u.searchParams.set("error", error);
    if (params.state) u.searchParams.set("state", params.state);
    redirect(res, u.href);
  }

  function issueCode(res, params, user, extraHeaders = {}) {
    const code = randomToken();
    codes.set(code, { ...params, sub: user.id, authTime: user.authTime, exp: Date.now() + CODE_TTL_MS });
    const u = new URL(params.redirect_uri);
    u.searchParams.set("code", code);
    if (params.state) u.searchParams.set("state", params.state);
    redirect(res, u.href, extraHeaders);
  }

  // ---- pages ----
  function layout(title, body, headers = {}) {
    return [`<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)} — Cumulus://ID</title><link rel="stylesheet" href="/static/cid.css"></head><body>${demoBanner ? `<p class="demo-banner" role="note">Demo: don't use a real password. Accounts are deleted when the demo stops.</p>` : ""}<header><span class="brand">Cumulus://ID</span></header><main>${body}</main><footer>One account for everything Infinitum. Signed in over Tor, your location stays hidden.</footer></body></html>`, headers];
  }

  function signInPage(res, ctx, { req = "", email = "", error = "", appName = "", status = 200 } = {}) {
    const c = csrf(ctx);
    const forApp = appName ? `<p class="lede">to continue to <strong>${escapeHtml(appName)}</strong></p>` : "";
    const [body] = layout("Sign in", `
      <h1>Sign in</h1>${forApp}
      ${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
      <form method="post" action="/login">
        <input type="hidden" name="csrf" value="${c.token}"><input type="hidden" name="req" value="${escapeHtml(req)}">
        <label>Email<input name="email" type="email" autocomplete="username" required value="${escapeHtml(email)}"></label>
        <label>Password<input name="password" type="password" autocomplete="current-password" required></label>
        <button type="submit">Sign in</button>
      </form>
      <p class="alt">New to Infinitum? <a href="/register${req ? `?req=${encodeURIComponent(req)}` : ""}">Create a Cumulus://ID</a></p>`);
    html(res, status, body, c.setCookie ? { "Set-Cookie": c.setCookie } : {});
  }

  function registerPage(res, ctx, { req = "", values = {}, errors = [], status = 200 } = {}) {
    const c = csrf(ctx);
    const [body] = layout("Create account", `
      <h1>Create your Cumulus://ID</h1>
      <p class="lede">One account for VEIL, SCALVS.ai, /CNDCTR/ and every Infinitum app.</p>
      ${errors.length ? `<ul class="error" role="alert">${errors.map(e => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : ""}
      <form method="post" action="/register">
        <input type="hidden" name="csrf" value="${c.token}"><input type="hidden" name="req" value="${escapeHtml(req)}">
        <label>Name<input name="name" autocomplete="name" required maxlength="80" value="${escapeHtml(values.name)}"></label>
        <label>Email<input name="email" type="email" autocomplete="username" required value="${escapeHtml(values.email)}"></label>
        <label>Password <span class="hint">at least 10 characters</span><input name="password" type="password" autocomplete="new-password" required minlength="10"></label>
        <label>Confirm password<input name="confirm" type="password" autocomplete="new-password" required minlength="10"></label>
        <button type="submit">Create account</button>
      </form>
      <p class="alt">Already have one? <a href="/login${req ? `?req=${encodeURIComponent(req)}` : ""}">Sign in</a></p>`);
    html(res, status, body, c.setCookie ? { "Set-Cookie": c.setCookie } : {});
  }

  function passwordPage(res, ctx, { errors = [], status = 200 } = {}) {
    const c = csrf(ctx);
    const [body] = layout("Change password", `
      <h1>Change password</h1>
      <p class="lede">You'll be signed out of Cumulus://ID everywhere else${
        clients.some(c => c.backchannel_logout_uri) ? ", and Infinitum apps are told to sign you out" : ""}.</p>
      ${errors.length ? `<ul class="error" role="alert">${errors.map(e => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : ""}
      <form method="post" action="/password">
        <input type="hidden" name="csrf" value="${c.token}">
        <label>Current password<input name="current" type="password" autocomplete="current-password" required></label>
        <label>New password <span class="hint">at least 10 characters</span><input name="password" type="password" autocomplete="new-password" required minlength="10"></label>
        <label>Confirm new password<input name="confirm" type="password" autocomplete="new-password" required minlength="10"></label>
        <button type="submit">Change password</button>
      </form>
      <p class="alt"><a href="/">Back to your account</a></p>`);
    html(res, status, body, c.setCookie ? { "Set-Cookie": c.setCookie } : {});
  }

  function deletePage(res, ctx, { errors = [], status = 200 } = {}) {
    const c = csrf(ctx);
    const [body] = layout("Delete account", `
      <h1>Delete your account?</h1>
      <p class="lede">Your Cumulus://ID, with its name, email and password, is removed for good.</p>
      <p>${clientById.get("cndctr")?.backchannel_logout_uri
        ? "Infinitum apps are told to sign you out, and /CNDCTR/ cancels your scheduled tasks. Other things they saved for you are kept."
        : "Apps keep what they saved for you, and may stay signed in for up to 12 hours. /CNDCTR/ tasks keep running, so cancel them there first."}</p>
      ${errors.length ? `<ul class="error" role="alert">${errors.map(e => `<li>${escapeHtml(e)}</li>`).join("")}</ul>` : ""}
      <form method="post" action="/delete-account">
        <input type="hidden" name="csrf" value="${c.token}">
        <label>Password<input name="current" type="password" autocomplete="current-password" required></label>
        <button type="submit">Delete account</button>
      </form>
      <p class="alt"><a href="/">Keep my account</a></p>`);
    html(res, status, body, c.setCookie ? { "Set-Cookie": c.setCookie } : {});
  }

  // Whoever had the old password may hold a session, an unused code or an
  // access token: all of them end with it.
  function revokeAccount(sub) {
    for (const m of [sessions, codes, accessTokens]) {
      for (const [k, v] of m) if (v.sub === sub) m.delete(k);
    }
  }

  // Only an address the named client registered; anything else goes home.
  function logoutTarget(clientId, target) {
    const client = clientById.get(clientId);
    return target && client && (client.post_logout_redirect_uris || []).includes(target) ? target : "/";
  }

  function signOut(res, ctx, location) {
    sessions.delete(ctx.cookies[SID_COOKIE]);
    redirect(res, location, { "Set-Cookie": cookie(SID_COOKIE, "", { maxAge: 0, secure }) });
  }

  function logoutPage(res, ctx, clientId, target) {
    const c = csrf(ctx);
    const back = target === "/" ? "" : `<input type="hidden" name="client_id" value="${escapeHtml(clientId)}"><input type="hidden" name="post_logout_redirect_uri" value="${escapeHtml(target)}">`;
    const [body] = layout("Sign out", `
      <h1>Sign out?</h1>
      <p class="lede">You were sent here from another site.</p>
      <form method="post" action="/logout">
        <input type="hidden" name="csrf" value="${c.token}">${back}
        <button type="submit">Sign out</button>
      </form>
      <p class="alt"><a href="/">Stay signed in</a></p>`);
    html(res, 200, body, c.setCookie ? { "Set-Cookie": c.setCookie } : {});
  }

  /** After sign-in or registration: resume the app's request, or show the account page. */
  function resume(res, ctx, reqBlob, user, setCookie) {
    const pending = reqBlob ? box.verify(reqBlob) : null;
    if (pending) {
      const checked = checkAuthRequest(pending.params);
      if (!checked.error) return issueCode(res, checked.params, user, { "Set-Cookie": setCookie });
    }
    redirect(res, "/", { "Set-Cookie": setCookie });
  }

  const routes = [
    { method: "GET", path: "/.well-known/openid-configuration", handler: (req, res) => json(res, 200, {
      issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      userinfo_endpoint: `${issuer}/userinfo`, jwks_uri: `${issuer}/jwks.json`, end_session_endpoint: `${issuer}/logout`,
      response_types_supported: ["code"], grant_types_supported: ["authorization_code"],
      subject_types_supported: ["public"], id_token_signing_alg_values_supported: ["RS256"],
      code_challenge_methods_supported: ["S256"], scopes_supported: ["openid", "profile", "email"],
      token_endpoint_auth_methods_supported: ["client_secret_basic", "client_secret_post", "none"],
      backchannel_logout_supported: true,
    }) },
    { method: "GET", path: "/jwks.json", handler: (req, res) => json(res, 200, { keys: [key.jwk] }) },

    { method: "GET", path: "/authorize", handler: (req, res, ctx) => {
      const checked = checkAuthRequest(ctx.query);
      if (checked.error && !checked.redirectable) return html(res, 400, layout("Error", `<h1>Can't sign in</h1><p>${escapeHtml(checked.error)}</p>`)[0]);
      if (checked.error) return errorRedirect(res, checked.params, checked.error);
      const user = currentUser(ctx);
      const prompts = String(checked.params.prompt || "").split(" ");
      if (user && !prompts.includes("login") && !signInTooOld(checked.params, user)) return issueCode(res, checked.params, user);
      // prompt=none: the app is checking silently and no page may be shown.
      if (prompts.includes("none")) return errorRedirect(res, checked.params, "login_required");
      const reqBlob = box.sign({ params: checked.params, exp: Date.now() + REQUEST_TTL_MS });
      signInPage(res, ctx, { req: reqBlob, appName: checked.client.name });
    } },

    { method: "GET", path: "/login", handler: (req, res, ctx) => signInPage(res, ctx, { req: ctx.query.get("req") || "" }) },
    { method: "POST", path: "/login", handler: async (req, res, ctx) => {
      const body = textFields(await readBody(req));
      checkCsrf(req, ctx, body);
      const email = String(body.email || "").trim().toLowerCase();
      const appName = (() => { const p = box.verify(body.req); return p ? clientById.get(p.params.client_id)?.name : ""; })();
      // No account has an address this long. Refused before it becomes a key
      // in the failure record, which a stream of made-up 60 KB addresses
      // would otherwise grow by gigabytes for the 15-minute window.
      if (email.length > MAX_EMAIL) {
        return signInPage(res, ctx, { req: body.req, appName, status: 401, error: "That email and password don't match." });
      }
      // Before the per-email record, so a limited address adds nothing to it.
      const address = addressOf(req);
      if (recentAddressFailures(address).length >= maxAddressFailures) {
        return signInPage(res, ctx, { req: body.req, email, appName, status: 429,
          error: "Too many failed sign-ins from this network. Wait 15 minutes and try again." });
      }
      if (tooManyFailures(email)) {
        return signInPage(res, ctx, { req: body.req, email, appName, status: 429,
          error: "Too many attempts for this account. Wait 15 minutes and try again." });
      }
      // Not counted as a failed attempt: the password was never checked.
      if (passwordBusy()) return signInPage(res, ctx, { req: body.req, email, appName, status: 503, error: BUSY });
      // The attempt is counted before the password check, which waits on the
      // thread pool: counted after, any number of guesses sent together would
      // all pass the limit above before the first one was recorded. A correct
      // password clears the record.
      failures.get(email).push(Date.now());
      const attempt = Date.now();
      addressFailures.set(address, [...recentAddressFailures(address), attempt]);
      const found = findByEmail(email);
      const user = viewUser(found);
      const hash = found ? found.password : DUMMY_HASH;
      // The record is compared again afterwards: a password changed while this
      // one was being checked must not still open a session.
      // An account deleted meanwhile doesn't open one either.
      const ok = await passwordJob(() => checkPasswordAsync(String(body.password || ""), hash))
        && found?.password === hash && users()[found.id] === found;
      if (!ok) {
        return signInPage(res, ctx, { req: body.req, email, appName, status: 401, error: "That email and password don't match." });
      }
      failures.delete(email);
      // Only this attempt is taken back: signing in to one's own account must
      // not wipe the address's record of guesses at others.
      const list = addressFailures.get(address) || [];
      const at = list.indexOf(attempt);
      if (at >= 0) list.splice(at, 1);
      const setCookie = startSession(res, user.id, ctx);
      resume(res, ctx, body.req, { ...user, authTime: Math.floor(Date.now() / 1000) }, setCookie);
    } },

    { method: "GET", path: "/register", handler: (req, res, ctx) => registerPage(res, ctx, { req: ctx.query.get("req") || "" }) },
    { method: "POST", path: "/register", handler: async (req, res, ctx) => {
      const body = textFields(await readBody(req));
      checkCsrf(req, ctx, body);
      const v = validateRegistration(body);
      const refuse = (errors, status) => registerPage(res, ctx, { req: body.req, values: { name: v.name, email: v.email }, errors, status });
      if (v.errors.length) return refuse(v.errors, 400);
      // Before the look-up, so a limited address learns nothing about which
      // emails have an account. A form with mistakes in it is not counted.
      const address = addressOf(req);
      const recent = (signups.get(address) || []).filter(t => Date.now() - t < SIGNUP_WINDOW_MS);
      if (recent.length >= maxSignups) return refuse(["Too many sign-ups from this network. Wait an hour and try again."], 429);
      if (passwordBusy()) return refuse([BUSY], 503);
      signups.set(address, [...recent, Date.now()]);
      if (findByEmail(v.email)) return refuse(["There's already a Cumulus://ID for that email. Sign in instead."], 400);
      const password = await passwordJob(() => hashPasswordAsync(v.password));
      // Checked again after the hash: two sign-ups for one email in flight
      // together both passed the check above while scrypt ran.
      if (findByEmail(v.email)) return refuse(["There's already a Cumulus://ID for that email. Sign in instead."], 400);
      const user = { id: randomToken(16), email: v.email, name: v.name, password, created: new Date().toISOString() };
      // Seal before persisting; the in-memory copy keeps plaintext for the response.
      users()[user.id] = { ...user,
        name: atRest.seal("account-name", user.id, user.name),
        email: atRest.seal("account-email", user.id, user.email),
      };
      try {
        store.save();
      } catch (err) {
        // Not on disk, so no account: the person can try again.
        delete users()[user.id];
        throw err;
      }
      const setCookie = startSession(res, user.id, ctx);
      resume(res, ctx, body.req, { ...user, authTime: Math.floor(Date.now() / 1000) }, setCookie);
    } },

    { method: "GET", path: "/password", handler: (req, res, ctx) => currentUser(ctx) ? passwordPage(res, ctx) : redirect(res, "/login") },
    { method: "POST", path: "/password", handler: async (req, res, ctx) => {
      const body = textFields(await readBody(req));
      checkCsrf(req, ctx, body);
      const user = currentUser(ctx);
      if (!user) return redirect(res, "/login");
      const current = String(body.current || "");
      const next = String(body.password || "");
      const errors = passwordErrors(next, user.email, String(body.confirm || ""));
      if (next && next === current) errors.push("Choose a password different from your current one.");
      if (errors.length) return passwordPage(res, ctx, { errors, status: 400 });
      // Shares the sign-in limit: a borrowed session must not be a way to
      // guess the password without it.
      if (tooManyFailures(user.email)) {
        return passwordPage(res, ctx, { errors: ["Too many attempts for this account. Wait 15 minutes and try again."], status: 429 });
      }
      if (passwordBusy()) return passwordPage(res, ctx, { errors: [BUSY], status: 503 });
      failures.get(user.email).push(Date.now());
      const record = users()[user.id];
      const old = record.password;
      const hash = await passwordJob(async () => await checkPasswordAsync(current, old) ? hashPasswordAsync(next) : null);
      // record.password moved on: another change finished first. The record
      // itself is gone if the account was deleted meanwhile.
      if (!hash || record.password !== old || users()[user.id] !== record) {
        return passwordPage(res, ctx, { errors: ["Your current password isn't right."], status: 401 });
      }
      const epoch = record.sessionEpoch;
      record.password = hash;
      record.sessionEpoch = (Number.isSafeInteger(epoch) ? epoch : 0) + 1;
      const queued = queueNotices(user.id, { epoch: record.sessionEpoch });
      try {
        store.save();
      } catch (err) {
        record.password = old;                      // not on disk, so unchanged
        record.sessionEpoch = epoch;
        for (const id of queued) delete notices[id];
        throw err;
      }
      failures.delete(user.email);
      revokeAccount(user.id);
      deliverNotices();
      const [page] = layout("Password changed", `<h1>Password changed</h1><p>Use the new password the next time you sign in.</p><p><a class="button" href="/">Your account</a></p>`);
      html(res, 200, page, { "Set-Cookie": startSession(res, user.id, ctx) });
    } },

    { method: "GET", path: "/delete-account", handler: (req, res, ctx) => currentUser(ctx) ? deletePage(res, ctx) : redirect(res, "/login") },
    { method: "POST", path: "/delete-account", handler: async (req, res, ctx) => {
      const body = textFields(await readBody(req));
      checkCsrf(req, ctx, body);
      const user = currentUser(ctx);
      if (!user) return redirect(res, "/login");
      // A borrowed session alone must not destroy an account, nor be a way to
      // guess its password: the same limit as sign-in.
      if (tooManyFailures(user.email)) {
        return deletePage(res, ctx, { errors: ["Too many attempts for this account. Wait 15 minutes and try again."], status: 429 });
      }
      if (passwordBusy()) return deletePage(res, ctx, { errors: [BUSY], status: 503 });
      failures.get(user.email).push(Date.now());
      const record = users()[user.id];
      const old = record.password;
      const ok = await passwordJob(() => checkPasswordAsync(String(body.current || ""), old));
      // Changed or deleted while the password was being checked.
      if (!ok || record.password !== old || users()[user.id] !== record) {
        return deletePage(res, ctx, { errors: ["Your password isn't right."], status: 401 });
      }
      delete users()[user.id];
      const queued = queueNotices(user.id);
      try {
        store.save();
      } catch (err) {
        users()[user.id] = record;                  // not on disk, so not deleted
        for (const id of queued) delete notices[id];
        throw err;
      }
      failures.delete(user.email);
      revokeAccount(user.id);
      deliverNotices();                             // not awaited: a slow app must not hold the page
      const [page] = layout("Account deleted", `<h1>Account deleted</h1><p>Your Cumulus://ID no longer exists.</p><p><a class="button" href="/">Done</a></p>`);
      html(res, 200, page, { "Set-Cookie": cookie(SID_COOKIE, "", { maxAge: 0, secure }) });
    } },

    { method: "OPTIONS", path: "/token", handler: (req, res) => preflight(req, res, "POST", "Content-Type, Accept") },
    { method: "POST", path: "/token", handler: async (req, res) => {
      // RFC 6749 5.2: errors are JSON. The client isn't known yet, so CORS
      // follows the preflight's rule (any client's allowed origin).
      let body;
      try { body = textFields(await readBody(req)); } catch (err) {
        if (!err.status || err.status >= 500) throw err;
        const origin = req.headers.origin;
        if (origin && clients.some(c => (c.allowed_origins || []).includes(origin))) {
          res.setHeader("Access-Control-Allow-Origin", origin);
          res.setHeader("Vary", "Origin");
        }
        return json(res, err.status, { error: "invalid_request" });
      }
      const client = clientAuth(req, body);
      cors(req, res, client);
      const err = (status, error) => json(res, status, { error });
      if (!client) return err(401, "invalid_client");
      if (body.grant_type !== "authorization_code") return err(400, "unsupported_grant_type");
      const entry = codes.get(body.code);
      if (entry?.used) {
        // A code presented twice may have been stolen: the token it already
        // bought is revoked too (RFC 6749 4.1.2).
        codes.delete(body.code);
        if (entry.accessToken) accessTokens.delete(entry.accessToken);
        return err(400, "invalid_grant");
      }
      // Single use: kept (until it expires) only to recognise a replay.
      if (entry) entry.used = true;
      if (!entry || entry.exp < Date.now()) return err(400, "invalid_grant");
      if (entry.client_id !== client.client_id || entry.redirect_uri !== body.redirect_uri) return err(400, "invalid_grant");
      if (entry.code_challenge) {
        const v = String(body.code_verifier || "");
        if (v.length < 43 || v.length > 128) return err(400, "invalid_grant");
        const challenge = crypto.createHash("sha256").update(v).digest("base64url");
        if (challenge !== entry.code_challenge) return err(400, "invalid_grant");
      } else if (body.code_verifier) {
        // A verifier for a code issued without a challenge: the challenge was
        // stripped from the authorization request (RFC 9700 2.1.1).
        return err(400, "invalid_grant");
      }
      const user = viewUser(users()[entry.sub]);
      if (!user) return err(400, "invalid_grant");
      const now = Math.floor(Date.now() / 1000);
      const scopes = entry.scope.split(" ");
      const idToken = signJwt({
        iss: issuer, sub: user.id, aud: client.client_id, iat: now, exp: now + TOKEN_TTL_S, auth_time: entry.authTime,
        ...(entry.nonce ? { nonce: entry.nonce } : {}),
        ...(user.sessionEpoch ? { [SESSION_EPOCH]: user.sessionEpoch } : {}),
        ...(scopes.includes("profile") ? { name: user.name } : {}),
        ...(scopes.includes("email") ? { email: user.email } : {}),
      }, key);
      const accessToken = randomToken();
      accessTokens.set(accessToken, { sub: user.id, clientId: client.client_id, scope: entry.scope, exp: Date.now() + TOKEN_TTL_S * 1000 });
      entry.accessToken = accessToken;
      json(res, 200, { access_token: accessToken, token_type: "Bearer", expires_in: TOKEN_TTL_S, id_token: idToken, scope: entry.scope });
    } },

    // A browser preflights the Authorization header before a cross-origin call.
    { method: "OPTIONS", path: "/userinfo", handler: (req, res) => preflight(req, res, "GET, POST", "Authorization, Content-Type, Accept") },
    // OIDC Core 5.3: both GET and POST. The token is read from the header only.
    { method: "GET", path: "/userinfo", handler: userinfo },
    { method: "POST", path: "/userinfo", handler: userinfo },

    // A link any site can point a browser at. Apps on other sites do (RP-initiated
    // logout), and so could anyone, so a cross-site visit with a session is
    // confirmed first. Browsers that send no Sec-Fetch-Site are let through.
    { method: "GET", path: "/logout", handler: (req, res, ctx) => {
      const clientId = ctx.query.get("client_id");
      const target = logoutTarget(clientId, ctx.query.get("post_logout_redirect_uri"));
      if (req.headers["sec-fetch-site"] === "cross-site" && sessions.has(ctx.cookies[SID_COOKIE])) {
        return logoutPage(res, ctx, clientId, target);
      }
      signOut(res, ctx, target);
    } },
    { method: "POST", path: "/logout", handler: async (req, res, ctx) => {
      const body = textFields(await readBody(req));
      checkCsrf(req, ctx, body);
      signOut(res, ctx, logoutTarget(body.client_id, body.post_logout_redirect_uri));
    } },

    { method: "GET", path: "/", handler: (req, res, ctx) => {
      const user = currentUser(ctx);
      const [body] = user
        ? layout("Your account", `<h1>${escapeHtml(user.name)}</h1><p class="lede">${escapeHtml(user.email)}</p>
            <p>You're signed in to Cumulus://ID. VEIL, SCALVS.ai and /CNDCTR/ use this account.</p>
            <p><a class="button" href="/logout">Sign out</a> <a class="button quiet" href="/password">Change password</a></p>
            <p class="alt"><a href="/delete-account">Delete account</a></p>`)
        : layout("Cumulus://ID", `<h1>Cumulus://ID</h1><p class="lede">One account for everything Infinitum.</p>
            <p><a class="button" href="/login">Sign in</a> <a class="button quiet" href="/register">Create account</a></p>`);
      html(res, 200, body);
    } },
  ];

  // Sign-in and sign-out forms end in a redirect back to the app, and browsers
  // apply form-action to that redirect too, so allow exactly the registered
  // return origins (and nothing else).
  const returnOrigins = [...new Set(clients.flatMap(c =>
    [...c.redirect_uris, ...(c.post_logout_redirect_uris || [])].map(u => new URL(u).origin)))];
  const csp = DEFAULT_CSP.replace("form-action 'self'", `form-action 'self' ${returnOrigins.join(" ")}`);
  const server = createApp({ name: "cumulus-id", routes, csp, staticDir: path.join(HERE, "static"), frameAncestors,
                             https: issuer.startsWith("https:") });
  server.prependListener("request", () => sweep());
  server.once("listening", () => deliverNotices());   // any left from before a restart
  return { server, issuer, _internal: { sessions, codes, accessTokens, users, failures, signups, addressFailures, sweep, notices, deliverNotices } };
}

// Run directly: node cumulus-id/server.mjs  (configure with CID_* environment variables)
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMain("cumulus-id", async () => {
    const port = Number(process.env.CID_PORT || 8400);
    const issuer = process.env.CID_ISSUER || `http://localhost:${port}`;
    let clients;
    try { clients = JSON.parse(process.env.CID_CLIENTS || "[]"); } catch {
      throw new Error("CID_CLIENTS is not valid JSON");
    }
    const { server } = createCumulusID({ issuer, dataDir: process.env.CID_DATA || path.join(HERE, "data"), clients,
      frameAncestors: process.env.CID_FRAME_ANCESTORS || "'none'",
      trustProxy: process.env.CID_TRUST_PROXY === "1" });
    console.log(`Cumulus://ID on ${issuer} (port ${await listen(server, port)})`);
  });
}
