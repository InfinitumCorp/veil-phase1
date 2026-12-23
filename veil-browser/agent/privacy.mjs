// Privacy-first HTTP/HTTPS transport, SSRF guard, ephemeral cookie jar, and
// optional Tor/SOCKS5/HTTP proxy support for VEIL://Browser Agent MCP mode.
// Zero external dependencies (Node 22+ built-ins only).

import dns from "node:dns/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import tls from "node:tls";
import zlib from "node:zlib";
import { performance } from "node:perf_hooks";

export const DEFAULT_USER_AGENT = "VEIL-Browser-Agent/1.0 (Privacy-First; Headless)";
export const DEFAULT_TOR_PROXY = "socks5h://127.0.0.1:9050";

const TRACKING_PARAMS = new Set([
  "fbclid", "gclid", "dclid", "msclkid", "yclid", "twclid",
  "mc_cid", "mc_eid", "igshid", "jplx", "si", "_ga", "_gl",
  "ref_src", "ref_url", "spm", "mkt_tok", "vero_id", "oly_anon_id",
  "oly_enc_id", "hsctatracking", "_hsenc", "_hsmi",
]);

const STRIPPED_REQUEST_HEADERS = new Set([
  "referer",
  "referrer",
  "x-forwarded-for",
  "x-forwarded-host",
  "x-forwarded-proto",
  "x-real-ip",
  "true-client-ip",
  "cf-connecting-ip",
  "x-client-data",
  "via",
  "forwarded",
  "from",
  "sec-ch-ua",
  "sec-ch-ua-mobile",
  "sec-ch-ua-platform",
  "sec-ch-ua-platform-version",
  "sec-ch-ua-arch",
  "sec-ch-ua-bitness",
  "sec-ch-ua-full-version",
  "sec-ch-ua-full-version-list",
  "sec-ch-ua-model",
]);

const METADATA_HOSTS = new Set([
  "metadata.google.internal",
  "metadata.goog",
  "instance-data",
  "instance-data.ec2.internal",
]);

function parseIpv4(ip) {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const nums = [];
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    nums.push(n);
  }
  return nums;
}

function extractMappedIpv4(ip) {
  const lower = ip.toLowerCase();
  if (lower.startsWith("::ffff:")) {
    const rest = lower.slice(7);
    if (rest.includes(".")) return rest;
    const hexParts = rest.split(":");
    if (hexParts.length === 2 && /^[0-9a-f]{1,4}$/.test(hexParts[0]) && /^[0-9a-f]{1,4}$/.test(hexParts[1])) {
      const hi = parseInt(hexParts[0], 16);
      const lo = parseInt(hexParts[1], 16);
      return `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
    }
  }
  return null;
}

function isMetadataIpv4(octets) {
  const [a, b, c, d] = octets;
  if (a === 169 && b === 254 && c === 169 && d === 254) return true;
  if (a === 169 && b === 254 && c === 170 && d === 2) return true;
  if (a === 100 && b === 100 && c === 100 && d === 200) return true;
  return false;
}

export function classifyIp(rawIp) {
  const ip = String(rawIp || "").trim().replace(/^\[|\]$/g, "").split("%")[0].toLowerCase();
  if (!ip) return "invalid";

  const mapped = extractMappedIpv4(ip);
  if (mapped) return classifyIp(mapped);

  const v4 = parseIpv4(ip);
  if (v4) {
    const [a, b] = v4;
    if (isMetadataIpv4(v4)) return "metadata";
    if (a === 127) return "loopback";
    if (a === 0) return "private";
    if (a === 10) return "private";
    if (a === 100 && b >= 64 && b <= 127) return "private";
    if (a === 169 && b === 254) return "private";
    if (a === 172 && b >= 16 && b <= 31) return "private";
    if (a === 192 && b === 168) return "private";
    if (a === 192 && b === 0 && (v4[2] === 0 || v4[2] === 2)) return "private";
    if (a === 198 && (b === 18 || b === 19)) return "private";
    if (a >= 224) return "private";
    return "public";
  }

  if (net.isIPv6(ip)) {
    if (ip === "fd00:ec2::254") return "metadata";
    if (ip === "::1" || /^0*:0*:0*:0*:0*:0*:0*:0*1$/.test(ip)) return "loopback";
    if (ip === "::" || /^0+(:0+)*$/.test(ip)) return "private";
    const firstGroup = ip.split(":")[0];
    if (firstGroup) {
      const val = parseInt(firstGroup, 16);
      if ((val & 0xfe00) === 0xfc00) return "private"; // fc00::/7 ULA
      if ((val & 0xffc0) === 0xfe80) return "private"; // fe80::/10 link-local
      if ((val & 0xff00) === 0xff00) return "private"; // ff00::/8 multicast
    }
    return "public";
  }

  return "invalid";
}

export function checkIpPolicy(ip, policy = {}) {
  const kind = classifyIp(ip);
  if (kind === "invalid") {
    throw new Error(`SSRF guard: invalid IP address "${ip}"`);
  }
  if (kind === "metadata" && !policy.allowMetadata) {
    throw new Error(`SSRF guard: blocked cloud metadata address ${ip}`);
  }
  if (kind === "loopback" && !policy.allowLoopback && !policy.allowPrivateNetworks) {
    throw new Error(`SSRF guard: blocked loopback address ${ip} (pass allowLoopback or --allow-loopback for local targets)`);
  }
  if (kind === "private" && !policy.allowPrivateNetworks) {
    throw new Error(`SSRF guard: blocked private/internal address ${ip}`);
  }
}

export function checkHostnamePolicy(hostname, policy = {}) {
  const host = String(hostname || "").trim().toLowerCase().replace(/\.$/, "");
  if (!host) throw new Error("Invalid URL: missing hostname");
  if (METADATA_HOSTS.has(host) && !policy.allowMetadata) {
    throw new Error(`SSRF guard: blocked cloud metadata host "${host}"`);
  }
  if ((host === "localhost" || host.endsWith(".localhost")) && !policy.allowLoopback && !policy.allowPrivateNetworks) {
    throw new Error(`SSRF guard: blocked localhost "${host}" (pass allowLoopback or --allow-loopback for local targets)`);
  }
  if (net.isIP(host.replace(/^\[|\]$/g, ""))) {
    checkIpPolicy(host, policy);
  }
}

export function sanitizeUrl(rawUrl, options = {}) {
  const stripTrackingParams = options.stripTrackingParams !== false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid URL: "${rawUrl}"`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Blocked URL scheme "${parsed.protocol}" (only http: and https: are permitted)`);
  }
  if (stripTrackingParams && parsed.search) {
    const kept = [];
    for (const [k, v] of parsed.searchParams.entries()) {
      const lower = k.toLowerCase();
      if (lower.startsWith("utm_") || TRACKING_PARAMS.has(lower)) continue;
      kept.push([k, v]);
    }
    const nextSearch = new URLSearchParams(kept).toString();
    parsed.search = nextSearch ? `?${nextSearch}` : "";
  }
  return parsed;
}

export function buildPrivacyHeaders(customHeaders = {}, extra = {}) {
  const headers = {
    "user-agent": extra.userAgent || DEFAULT_USER_AGENT,
    "accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "accept-language": "en-US,en;q=0.9",
    "accept-encoding": "gzip, deflate, br",
    "dnt": "1",
    "sec-gpc": "1",
  };
  for (const [k, v] of Object.entries(customHeaders || {})) {
    if (v === undefined || v === null) continue;
    const lower = k.toLowerCase();
    if (STRIPPED_REQUEST_HEADERS.has(lower)) continue;
    headers[lower] = String(v);
  }
  return headers;
}

export class EphemeralCookieJar {
  #cookies = new Map(); // key: domain|path|name -> cookie

  setFromHeaders(urlObj, setCookieHeaders) {
    if (!setCookieHeaders) return;
    const list = Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders];
    const reqHost = urlObj.hostname.toLowerCase();
    const reqPath = urlObj.pathname || "/";
    const now = Date.now();

    for (const raw of list) {
      if (!raw || typeof raw !== "string") continue;
      const parts = raw.split(";").map((s) => s.trim()).filter(Boolean);
      if (parts.length === 0) continue;
      const eq = parts[0].indexOf("=");
      if (eq <= 0) continue;
      const name = parts[0].slice(0, eq).trim();
      const value = parts[0].slice(eq + 1).trim();

      let domain = reqHost;
      let hostOnly = true;
      let cookiePath = reqPath.endsWith("/") ? reqPath : reqPath.slice(0, reqPath.lastIndexOf("/") + 1) || "/";
      let secure = false;
      let httpOnly = false;
      let expiresAt = null;

      for (const attr of parts.slice(1)) {
        const idx = attr.indexOf("=");
        const k = (idx >= 0 ? attr.slice(0, idx) : attr).trim().toLowerCase();
        const v = idx >= 0 ? attr.slice(idx + 1).trim() : "";
        if (k === "domain" && v) {
          const clean = v.replace(/^\./, "").toLowerCase();
          if (reqHost === clean || reqHost.endsWith(`.${clean}`)) {
            domain = clean;
            hostOnly = false;
          }
        } else if (k === "path" && v.startsWith("/")) {
          cookiePath = v;
        } else if (k === "secure") {
          secure = true;
        } else if (k === "httponly") {
          httpOnly = true;
        } else if (k === "max-age") {
          const secs = Number(v);
          if (Number.isFinite(secs)) {
            expiresAt = now + secs * 1000;
          }
        } else if (k === "expires" && expiresAt === null) {
          const ts = Date.parse(v);
          if (Number.isFinite(ts)) expiresAt = ts;
        }
      }

      const key = `${domain}|${cookiePath}|${name}`;
      if (expiresAt !== null && expiresAt <= now) {
        this.#cookies.delete(key);
      } else {
        this.#cookies.set(key, { name, value, domain, hostOnly, path: cookiePath, secure, httpOnly, expiresAt });
      }
    }
  }

  getHeader(urlObj) {
    const reqHost = urlObj.hostname.toLowerCase();
    const reqPath = urlObj.pathname || "/";
    const isHttps = urlObj.protocol === "https:";
    const now = Date.now();
    const pairs = [];

    for (const [key, c] of this.#cookies.entries()) {
      if (c.expiresAt !== null && c.expiresAt <= now) {
        this.#cookies.delete(key);
        continue;
      }
      if (c.secure && !isHttps) continue;
      const domainMatch = c.hostOnly
        ? reqHost === c.domain
        : reqHost === c.domain || reqHost.endsWith(`.${c.domain}`);
      if (!domainMatch) continue;
      const pathMatch = reqPath === c.path || reqPath.startsWith(c.path.endsWith("/") ? c.path : `${c.path}/`);
      if (!pathMatch) continue;
      pairs.push(`${c.name}=${c.value}`);
    }
    return pairs.join("; ");
  }

  clear() {
    this.#cookies.clear();
  }

  size() {
    return this.#cookies.size;
  }
}

function readExact(socket, length, timeoutMs) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("Proxy handshake timed out"));
    }, timeoutMs);

    function onData(chunk) {
      chunks.push(chunk);
      total += chunk.length;
      if (total >= length) {
        const buf = Buffer.concat(chunks);
        const result = buf.subarray(0, length);
        const leftover = buf.subarray(length);
        cleanup();
        if (leftover.length > 0) socket.unshift(leftover);
        resolve(result);
      }
    }
    function onError(err) { cleanup(); reject(err); }
    function onClose() { cleanup(); reject(new Error("Proxy socket closed during handshake")); }
    function cleanup() {
      clearTimeout(timer);
      socket.off("data", onData);
      socket.off("error", onError);
      socket.off("close", onClose);
    }

    socket.on("data", onData);
    socket.on("error", onError);
    socket.on("close", onClose);
  });
}

async function openSocks5Socket(proxyUrl, targetHost, targetPort, timeoutMs) {
  const proxyHost = proxyUrl.hostname;
  const proxyPort = Number(proxyUrl.port) || 1080;
  const socket = net.connect({ host: proxyHost, port: proxyPort });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("SOCKS5 connect timed out")), timeoutMs);
    socket.once("connect", () => { clearTimeout(timer); resolve(); });
    socket.once("error", (err) => { clearTimeout(timer); reject(err); });
  });

  const hasAuth = Boolean(proxyUrl.username || proxyUrl.password);
  socket.write(hasAuth ? Buffer.from([0x05, 0x02, 0x00, 0x02]) : Buffer.from([0x05, 0x01, 0x00]));
  const greeting = await readExact(socket, 2, timeoutMs);
  if (greeting[0] !== 0x05) {
    socket.destroy();
    throw new Error("Invalid SOCKS5 proxy response");
  }
  if (greeting[1] === 0x02 && hasAuth) {
    const u = Buffer.from(decodeURIComponent(proxyUrl.username));
    const p = Buffer.from(decodeURIComponent(proxyUrl.password));
    socket.write(Buffer.concat([Buffer.from([0x01, u.length]), u, Buffer.from([p.length]), p]));
    const authResp = await readExact(socket, 2, timeoutMs);
    if (authResp[1] !== 0x00) {
      socket.destroy();
      throw new Error("SOCKS5 proxy authentication failed");
    }
  } else if (greeting[1] !== 0x00) {
    socket.destroy();
    throw new Error(`SOCKS5 proxy rejected auth method: 0x${greeting[1].toString(16)}`);
  }

  // Always use ATYP=0x03 (domain name) for socks5h / remote DNS to prevent DNS leaks.
  const hostBuf = Buffer.from(targetHost, "utf8");
  const portBuf = Buffer.alloc(2);
  portBuf.writeUInt16BE(targetPort, 0);
  socket.write(Buffer.concat([Buffer.from([0x05, 0x01, 0x00, 0x03, hostBuf.length]), hostBuf, portBuf]));

  const head = await readExact(socket, 4, timeoutMs);
  if (head[0] !== 0x05 || head[1] !== 0x00) {
    socket.destroy();
    throw new Error(`SOCKS5 CONNECT failed with status 0x${head[1].toString(16)}`);
  }
  if (head[3] === 0x01) await readExact(socket, 6, timeoutMs);
  else if (head[3] === 0x04) await readExact(socket, 18, timeoutMs);
  else if (head[3] === 0x03) {
    const lenBuf = await readExact(socket, 1, timeoutMs);
    await readExact(socket, lenBuf[0] + 2, timeoutMs);
  }
  return socket;
}

function decompressBody(buffer, contentEncoding) {
  const enc = String(contentEncoding || "").toLowerCase().trim();
  if (!enc || enc === "identity") return buffer;
  try {
    if (enc.includes("gzip")) return zlib.gunzipSync(buffer);
    if (enc.includes("br")) return zlib.brotliDecompressSync(buffer);
    if (enc.includes("deflate")) return zlib.inflateSync(buffer);
  } catch {
    return buffer;
  }
  return buffer;
}

async function singleRequest(urlObj, options) {
  const {
    method = "GET",
    headers = {},
    body = null,
    timeoutMs = 15000,
    maxBytes = 5 * 1024 * 1024,
    proxy = null,
    ssrfPolicy = {},
  } = options;

  checkHostnamePolicy(urlObj.hostname, ssrfPolicy);

  const isHttps = urlObj.protocol === "https:";
  const port = Number(urlObj.port) || (isHttps ? 443 : 80);
  const pathWithQuery = `${urlObj.pathname || "/"}${urlObj.search || ""}`;

  let createConnection;
  if (proxy) {
    const proxyUrl = new URL(proxy);
    if (proxyUrl.protocol === "socks5:" || proxyUrl.protocol === "socks5h:") {
      const sock = await openSocks5Socket(proxyUrl, urlObj.hostname, port, timeoutMs);
      const finalSock = isHttps
        ? tls.connect({ socket: sock, servername: urlObj.hostname })
        : sock;
      createConnection = () => finalSock;
    } else if (proxyUrl.protocol === "http:" || proxyUrl.protocol === "https:") {
      // HTTP proxy support (direct for http, CONNECT tunnel for https)
      const pHost = proxyUrl.hostname;
      const pPort = Number(proxyUrl.port) || (proxyUrl.protocol === "https:" ? 443 : 8080);
      if (isHttps) {
        const sock = await new Promise((resolve, reject) => {
          const req = http.request({
            host: pHost,
            port: pPort,
            method: "CONNECT",
            path: `${urlObj.hostname}:${port}`,
            timeout: timeoutMs,
          });
          req.once("connect", (res, socket) => {
            if (res.statusCode !== 200) {
              socket.destroy();
              reject(new Error(`HTTP proxy CONNECT failed: ${res.statusCode}`));
            } else {
              resolve(tls.connect({ socket, servername: urlObj.hostname }));
            }
          });
          req.once("error", reject);
          req.end();
        });
        createConnection = () => sock;
      } else {
        const mod = http;
        return new Promise((resolve, reject) => {
          const req = mod.request({
            host: pHost,
            port: pPort,
            method,
            path: urlObj.toString(),
            headers: { ...headers, host: urlObj.host },
            timeout: timeoutMs,
          }, (res) => collectResponse(res, maxBytes, resolve, reject));
          req.on("timeout", () => req.destroy(new Error(`Request timed out after ${timeoutMs} ms`)));
          req.on("error", reject);
          if (body !== null && body !== undefined) req.write(body);
          req.end();
        });
      }
    } else {
      throw new Error(`Unsupported proxy protocol: ${proxyUrl.protocol}`);
    }
  } else {
    // Resolve DNS once, validate every returned IP against SSRF policy, and dial that IP directly
    // to prevent DNS rebinding.
    const cleanHost = urlObj.hostname.replace(/^\[|\]$/g, "");
    let resolvedIp;
    let family;
    if (net.isIP(cleanHost)) {
      checkIpPolicy(cleanHost, ssrfPolicy);
      resolvedIp = cleanHost;
      family = net.isIP(cleanHost);
    } else {
      const records = await dns.lookup(cleanHost, { all: true });
      if (!records || records.length === 0) {
        throw new Error(`DNS resolution failed for "${cleanHost}"`);
      }
      for (const rec of records) {
        checkIpPolicy(rec.address, ssrfPolicy);
      }
      resolvedIp = records[0].address;
      family = records[0].family;
    }

    createConnection = () => (
      isHttps
        ? tls.connect({ host: resolvedIp, port, family, servername: cleanHost })
        : net.connect({ host: resolvedIp, port, family })
    );
  }

  const mod = isHttps ? https : http;
  return new Promise((resolve, reject) => {
    const req = mod.request({
      hostname: urlObj.hostname,
      port,
      method,
      path: pathWithQuery,
      headers: { ...headers, host: urlObj.host },
      createConnection,
      timeout: timeoutMs,
    }, (res) => collectResponse(res, maxBytes, resolve, reject));

    req.on("timeout", () => req.destroy(new Error(`Request timed out after ${timeoutMs} ms`)));
    req.on("error", reject);
    if (body !== null && body !== undefined) req.write(body);
    req.end();
  });
}

function collectResponse(res, maxBytes, resolve, reject) {
  const chunks = [];
  let total = 0;
  res.on("data", (chunk) => {
    total += chunk.length;
    if (total > maxBytes) {
      res.destroy(new Error(`Response exceeded max size of ${maxBytes} bytes`));
      return;
    }
    chunks.push(chunk);
  });
  res.on("end", () => {
    const rawBuf = Buffer.concat(chunks);
    const decoded = decompressBody(rawBuf, res.headers["content-encoding"]);
    resolve({
      status: res.statusCode || 0,
      headers: res.headers,
      body: decoded.toString("utf8"),
      bytes: decoded.length,
    });
  });
  res.on("error", reject);
}

export async function fetchWithPrivacy(rawUrl, options = {}) {
  const {
    method: initialMethod = "GET",
    headers: customHeaders = {},
    body: initialBody = null,
    cookieJar = null,
    maxRedirects = 10,
    timeoutMs = 15000,
    maxBytes = 5 * 1024 * 1024,
    proxy = null,
    ssrfPolicy = {},
    stripTrackingParams = true,
  } = options;

  const started = performance.now();
  let currentUrl = sanitizeUrl(rawUrl, { stripTrackingParams });
  let method = String(initialMethod || "GET").toUpperCase();
  let body = initialBody;
  const redirectChain = [];

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const reqHeaders = buildPrivacyHeaders(customHeaders);
    if (cookieJar) {
      const cookieHeader = cookieJar.getHeader(currentUrl);
      if (cookieHeader) reqHeaders["cookie"] = cookieHeader;
    }
    if (body !== null && body !== undefined && !reqHeaders["content-length"]) {
      reqHeaders["content-length"] = String(Buffer.byteLength(body));
    }

    const res = await singleRequest(currentUrl, {
      method,
      headers: reqHeaders,
      body,
      timeoutMs,
      maxBytes,
      proxy,
      ssrfPolicy,
    });

    if (cookieJar && res.headers["set-cookie"]) {
      cookieJar.setFromHeaders(currentUrl, res.headers["set-cookie"]);
    }

    const isRedirect = res.status >= 300 && res.status < 400 && res.headers.location;
    if (isRedirect) {
      if (hop === maxRedirects) {
        throw new Error(`Too many redirects (exceeded ${maxRedirects})`);
      }
      redirectChain.push({ url: currentUrl.toString(), status: res.status });
      const resolved = new URL(res.headers.location, currentUrl).toString();
      currentUrl = sanitizeUrl(resolved, { stripTrackingParams });
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method === "POST")) {
        method = "GET";
        body = null;
      }
      continue;
    }

    const loadTimeMs = Math.round((performance.now() - started) * 100) / 100;
    return {
      url: currentUrl.toString(),
      status: res.status,
      headers: res.headers,
      body: res.body,
      bytes: res.bytes,
      loadTimeMs,
      redirects: redirectChain,
    };
  }

  throw new Error("Redirect loop terminated unexpectedly");
}
