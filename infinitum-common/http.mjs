// Minimal HTTP toolkit for Infinitum services. Node built-ins only.
import http from "node:http";
import net from "node:net";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const MAX_BODY = 64 * 1024;

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

// A name sent twice keeps its first value, as browsers list the more specific
// (longer Path, older) cookie first: a cookie a sibling subdomain plants for
// the parent domain must not replace this site's session. "__proto__" is an
// ordinary name here (null-prototype object), never the object's prototype.
export const MAX_COOKIE_HEADER = 16 * 1024;
export const MAX_COOKIES = 100;

export function parseCookies(header) {
  const out = Object.create(null);
  // Bound the work a hostile Cookie header can cause: parse only the first
  // MAX_COOKIE_HEADER characters and at most MAX_COOKIES cookies.
  let n = 0;
  for (const part of String(header || "").slice(0, MAX_COOKIE_HEADER).split(";")) {
    if (n >= MAX_COOKIES) break;
    const i = part.indexOf("=");
    if (i < 1) continue;
    const k = part.slice(0, i).trim();
    if (!k || Object.hasOwn(out, k)) continue;
    try { out[k] = decodeURIComponent(part.slice(i + 1).trim()); n++; } catch { /* skip bad cookie */ }
  }
  return out;
}

// The public demo runs each service on its own domain and frames them inside
// the prototype, which makes them third-party. INFINITUM_CROSS_SITE_COOKIES=1
// switches every cookie to SameSite=None; Secure; Partitioned (kept per
// top-level site, so sign-in works in frames). Real deployments leave it off.
const CROSS_SITE = process.env.INFINITUM_CROSS_SITE_COOKIES === "1";

export function cookie(name, value, { maxAge, path: p = "/", httpOnly = true, sameSite = "Lax", secure = false } = {}) {
  // Callers pass literals, but a ";" or line break in any of these would add
  // attributes or headers: refuse rather than emit a malformed Set-Cookie.
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~-]+$/.test(String(name))) throw new TypeError("bad cookie name");
  if (!/^\/[\x21-\x3a\x3c-\x7e]*$/.test(String(p))) throw new TypeError("bad cookie path");
  if (maxAge !== undefined && !Number.isFinite(maxAge)) throw new TypeError("bad cookie Max-Age");
  if (CROSS_SITE) { sameSite = "None"; secure = true; }
  let c = `${name}=${encodeURIComponent(value)}; Path=${p}; SameSite=${sameSite}`;
  if (maxAge !== undefined) c += `; Max-Age=${Math.floor(maxAge)}`;
  if (httpOnly) c += "; HttpOnly";
  if (secure) c += "; Secure";
  if (CROSS_SITE) c += "; Partitioned";
  return c;
}

/**
 * The name a sign-in cookie goes by. On an https service it carries the
 * "__Host-" prefix: browsers then accept it only from this very host, with
 * Secure, Path=/ and no Domain, so a sibling subdomain can't plant its own
 * session (signing the visitor in as someone else) or CSRF token for the
 * parent domain. Plain http can't use the prefix.
 */
export const hostCookieName = (name, secure) => (secure ? `__Host-${name}` : name);

export async function readBody(req) {
  // A declared length over the limit is refused before reading a byte.
  const declared = Number(req.headers["content-length"]);
  if (Number.isFinite(declared) && declared > MAX_BODY) {
    throw Object.assign(new Error("body too large"), { status: 413 });
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  // Media types are case-insensitive (RFC 9110 §8.3.1): "Application/JSON"
  // is JSON, not an empty body the handler then reads as missing fields.
  const type = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
  if (type === "application/json") {
    let parsed;
    try { parsed = JSON.parse(raw || "{}"); } catch { throw Object.assign(new Error("bad JSON"), { status: 400 }); }
    // Every handler reads fields off the body: null, a number or an array
    // would be a TypeError (500) instead of a client error.
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw Object.assign(new Error("JSON body must be an object"), { status: 400 });
    }
    return parsed;
  }
  if (type === "application/x-www-form-urlencoded") return Object.fromEntries(new URLSearchParams(raw));
  return {};
}

const HSTS_MAX_AGE_S = 365 * 24 * 60 * 60;

/**
 * Security headers every response gets. `frameAncestors` controls who may embed
 * pages; `https` says the service's public address is https.
 */
function baseHeaders({ csp, frameAncestors, https }) {
  return {
    // Served over https: the browser uses only https for this host from now
    // on, so a typed name or an old http link can't be answered by someone in
    // between. No includeSubDomains: sibling hosts are not ours to decide for.
    ...(https ? { "Strict-Transport-Security": `max-age=${HSTS_MAX_AGE_S}` } : {}),
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": `${csp}; frame-ancestors ${frameAncestors}`,
    "Cache-Control": "no-store",
  };
}

export const DEFAULT_CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; object-src 'none'";

export function createApp({ name, csp = DEFAULT_CSP, frameAncestors = "'none'", routes, staticDir = null, log = true, https = false }) {
  const headers = baseHeaders({ csp, frameAncestors, https });
  const server = http.createServer(async (req, res) => {
    for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
    let url;
    try {
      // Parse as a path only: "//host/x" must not turn "host" into the authority.
      url = new URL(`http://local${req.url.startsWith("/") ? "" : "/"}${req.url}`);
    } catch {
      // An unparsable request target ("//[") must not reject this handler: that
      // would be an unhandled rejection and take the whole process down.
      return send(res, 400, "Bad request");
    }
    const ctx = { url, query: url.searchParams, cookies: parseCookies(req.headers.cookie), params: {} };
    // A page another site opened or linked to. Its #prompt= is that site's
    // text, not something the person typed, so the page is told not to run it
    // (panel.js), and the opener loses its handle so it can't send more later.
    // Frames are left alone (frame-ancestors says who may embed), and so is
    // /auth/, where the sign-in popup needs its opener.
    if (req.headers["sec-fetch-site"] === "cross-site" && req.headers["sec-fetch-dest"] === "document"
        && !url.pathname.startsWith("/auth/")) {
      res.setHeader("Server-Timing", "cross-site");
      res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    }
    try {
      for (const r of routes) {
        if (r.method !== req.method && !(r.method === "GET" && req.method === "HEAD")) continue;
        const m = typeof r.path === "string" ? (r.path === url.pathname ? [] : null) : r.path.exec(url.pathname);
        if (!m) continue;
        ctx.params = m.groups || {};
        await r.handler(req, res, ctx);
        return;
      }
      if (url.pathname === "/favicon.ico") return send(res, 204, "");
      if (staticDir && (req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/static/")) {
        return serveStatic(res, staticDir, url.pathname.slice("/static/".length));
      }
      send(res, 404, "Not found");
    } catch (err) {
      const status = err.status || 500;
      if (status >= 500 && log) console.error(`[${name}]`, err);
      if (!res.headersSent) send(res, status, status >= 500 ? "Something went wrong" : err.message);
      // Half a response cannot be fixed up: cut the connection so the client
      // sees an error instead of waiting forever for the rest.
      else if (!res.writableEnded) res.destroy();
    }
  });
  return server;
}

export function send(res, status, body, extra = {}) {
  res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...extra });
  res.end(body);
}
export function html(res, status, body, extra = {}) {
  send(res, status, body, { "Content-Type": "text/html; charset=utf-8", ...extra });
}
export function json(res, status, obj, extra = {}) {
  send(res, status, JSON.stringify(obj), { "Content-Type": "application/json", ...extra });
}
export function redirect(res, location, extra = {}) {
  // A control character in the target would split the header (response splitting).
  if (/[\x00-\x1f\x7f]/.test(String(location))) throw new Error("redirect: invalid location");
  res.writeHead(303, { Location: location, ...extra });
  res.end();
}

const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".mjs": "text/javascript",
  ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json" };

export function serveStatic(res, root, rel) {
  // Dotfiles and dot-folders (.env, .git/, editor swap files) are never
  // served, even when someone leaves one in a static folder. A NUL byte would
  // make fs throw synchronously (a 500); it is simply not a file here.
  const segments = String(rel).split(/[\\/]+/);
  if (String(rel).includes("\0") || segments.some(s => s.startsWith(".") && s !== ".." && s !== ".")) {
    return send(res, 404, "Not found");
  }
  const base = path.resolve(root);
  const file = path.resolve(base, rel);
  if (file !== base && !file.startsWith(base + path.sep)) return send(res, 404, "Not found");
  // A symlink inside the folder must not lead out of it: check the real path.
  fs.realpath(file, (rerr, real) => {
    if (rerr) return send(res, 404, "Not found");
    fs.realpath(base, (berr, realBase) => {
      if (berr || (real !== realBase && !real.startsWith(realBase + path.sep))) return send(res, 404, "Not found");
      fs.readFile(real, (err, data) => {
        if (err) return send(res, 404, "Not found");
        send(res, 200, data, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream" });
      });
    });
  });
}

/** HMAC-signed values for cookies: tamper-evident, not secret. */
export function signer(secret) {
  const mac = v => crypto.createHmac("sha256", secret).update(v).digest("base64url");
  return {
    sign(obj) {
      const v = Buffer.from(JSON.stringify(obj)).toString("base64url");
      return `${v}.${mac(v)}`;
    },
    verify(token) {
      // A cookie is at most a few KB; refuse anything larger before hashing it.
      if (typeof token !== "string" || token.length > 8192) return null;
      const parts = token.split(".");
      if (parts.length !== 2) return null;
      const [v, m] = parts;
      if (!v || !m) return null;
      const expected = Buffer.from(mac(v));
      const given = Buffer.from(m);
      if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
      try {
        const obj = JSON.parse(Buffer.from(v, "base64url").toString());
        // Only a signed object is a session; a signed number or array is not.
        if (obj === null || typeof obj !== "object" || Array.isArray(obj)) return null;
        if (obj.exp && obj.exp < Date.now()) return null;
        return obj;
      } catch { return null; }
    },
  };
}

/**
 * Create a data folder readable only by the service user (0700 when new).
 * An existing folder keeps the mode the operator gave it.
 */
export function privateDir(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
}

/**
 * Create `file` with mode 0600 (it must not exist) and wait until the data is
 * on disk. Renaming or linking a file that is only in the page cache can leave
 * an empty one under the final name after a power cut.
 */
export function createDurably(file, data) {
  const fd = fs.openSync(file, "wx", 0o600);
  try {
    fs.writeFileSync(fd, data);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
}

/**
 * Flush a folder, so a name just created or renamed in it survives a power
 * cut. Best effort: Windows and some file systems can't, and the file is
 * already in place by then.
 */
export function syncDir(dir) {
  let fd;
  try {
    fd = fs.openSync(dir, "r");
    fs.fsyncSync(fd);
  } catch { /* not supported here */ } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}

/**
 * Atomically and durably write `text` to `file` with mode 0600. The temporary file is
 * always created fresh: `mode` only applies on creation, so a stale tmp left
 * by a crashed process with the same pid (possibly 0644) must not be reused.
 * The tmp is removed if anything fails, so secrets never linger beside it.
 */
export function writePrivateFile(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.rmSync(tmp, { force: true });
  try {
    createDurably(tmp, text);
    fs.renameSync(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  syncDir(path.dirname(file));
}

/** A secret kept in the service's data folder so sessions survive restarts. */
export function persistentSecret(dataDir, name) {
  privateDir(dataDir);
  const file = path.join(dataDir, name);
  let existing = "";
  try {
    existing = fs.readFileSync(file, "utf8").trim();
  } catch (e) {
    // Only a missing secret is created: replacing one that merely can't be
    // read right now (permissions, a disk fault) would sign everyone out.
    if (e.code !== "ENOENT") throw new Error(`${file} cannot be read (${e.code}); not replacing the secret`);
  }
  // A file cut short by a crash or a full disk must not become the key:
  // an empty or short secret would let anyone sign sessions.
  if (existing.length >= 32) {
    // A secret restored from a backup or copied in with a loose umask may be
    // group/world readable: tighten it to 0600 (best effort; read-only media
    // or a foreign owner must not stop start-up).
    try {
      if (process.platform !== "win32" && (fs.statSync(file).mode & 0o077)) fs.chmodSync(file, 0o600);
    } catch { /* keep running with the existing secret */ }
    return existing;
  }
  const s = crypto.randomBytes(32).toString("base64url");
  writePrivateFile(file, s);
  return s;
}

/** Small JSON file store with atomic writes. */
export function jsonStore(file, initial) {
  privateDir(path.dirname(file));
  let data;
  let text = null;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if (e.code !== "ENOENT") throw new Error(`${file} cannot be read (${e.code}); not starting with an empty store`);
  }
  if (text === null) {
    data = structuredClone(initial);
  } else {
    // A damaged store is not replaced by an empty one: the next save would
    // erase every account in it. Stop and let the operator restore it.
    try { data = JSON.parse(text); } catch { data = null; }
    if (!data || typeof data !== "object" || Array.isArray(data)) {
      throw new Error(`${file} is not a valid JSON store; restore it from backup or move it aside`);
    }
  }
  return {
    get: () => data,
    save() {
      writePrivateFile(file, JSON.stringify(data, null, 2));
    },
  };
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

/**
 * The address a request came from. Behind a reverse proxy every connection
 * comes from the proxy, so with `trustProxy` the address the proxy appended to
 * X-Forwarded-For (the last entry; earlier ones are whatever the client sent)
 * is used instead. Never set it without a proxy: the header is then the
 * client's own claim.
 */
export function clientAddress(req, trustProxy = false) {
  if (trustProxy) {
    const forwarded = String(req.headers?.["x-forwarded-for"] || "").split(",").map(s => s.trim()).filter(Boolean);
    // A proxy only ever appends an address; anything else (a name, junk, an
    // empty value) is not one, and would be a bucket key the client picked.
    if (forwarded.length && net.isIP(forwarded.at(-1))) return forwarded.at(-1);
  }
  return req.socket?.remoteAddress || "";
}

/**
 * One bucket per IPv4 address, and per /64 for IPv6: a single IPv6 host is
 * usually handed a whole /64, so per-address buckets would let it rotate
 * through fresh ones and ask without limit. "::ffff:1.2.3.4" is 1.2.3.4.
 */
export function addressBucket(addr) {
  const text = String(addr || "").split("%")[0];
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(text);
  if (mapped) return mapped[1];
  if (!net.isIPv6(text) || text.includes(".")) return String(addr || "");
  const halves = text.split("::");
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const groups = halves.length === 2 ? [...head, ...Array(8 - head.length - tail.length).fill("0"), ...tail] : head;
  return groups.slice(0, 4).map(g => parseInt(g, 16).toString(16)).join(":") + "::/64";
}

export function listen(server, port, host = process.env.INFINITUM_LISTEN_HOST || "127.0.0.1") {
  // A port already in use (EADDRINUSE) rejects, instead of an unhandled
  // 'error' event that kills the process with no word about which service.
  return new Promise((resolve, reject) => {
    const failed = err => reject(Object.assign(err, { message: `cannot listen on ${host}:${port}: ${err.message}` }));
    server.once("error", failed);
    server.listen(port, host, () => {
      server.off("error", failed);
      resolve(server.address().port);
    });
  });
}

/**
 * Run a service's start-up when its file is run directly. A bad setting (a
 * client list that isn't JSON, a missing secret) or a port in use prints one
 * line naming the service and exits 1, instead of a stack trace from an
 * uncaught error or an unhandled rejection.
 */
export async function runMain(name, start) {
  try {
    await start();
  } catch (err) {
    console.error(`${name}: ${err?.message || err}`);
    process.exitCode = 1;
  }
}
