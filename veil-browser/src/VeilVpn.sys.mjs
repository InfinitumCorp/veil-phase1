/* Optional VEIL VPN in front of Tor. Off unless veil.vpn.enabled is exactly
 * true. While it is off this module does not open a socket, fetch a directory,
 * or change Tor. While it is on, Tor's own upstream proxy is the loopback
 * tunnel and the browser's proxy stays on Tor. A down tunnel fails closed:
 * the browser is held offline and Tor is not given a direct path.
 *
 * Enable it from about:config. There is no toolbar control. See
 * veil-browser/README.md.
 */

import { socksPortUsable } from "./VeilAnonymityGuard.sys.mjs";
import { startBridge, VpnError, isIpv4, ssKeyLength } from "./VeilVpnTunnel.sys.mjs";

export { VpnError };

export const ENABLED_PREF = "veil.vpn.enabled";
export const BLOCKED_PREF = "veil.vpn.blocked";
export const VEIL_NODE_SUFFIX = ".infinitumveilvpn.app";

/** Observed public directory. Contacted only when veil.vpn.directory is set to it. */
export const PUBLIC_DIRECTORY = "https://api.infinitumveilvpn.app/v1/servers";
/** How long the directory may take before the VPN fails closed instead of waiting forever. */
export const DIRECTORY_TIMEOUT_MS = 20_000;
/** Largest server list accepted. The download stops as soon as it is passed. */
export const DIRECTORY_MAX_BYTES = 1_000_000;

/**
 * The response body as text, read no further than `max` bytes: an oversized
 * (or endless) server list is refused while it downloads, not after the whole
 * thing is held in memory.
 */
async function readCapped(response, max, abort) {
  const tooBig = () => {
    abort?.abort();
    return new VpnError("directory");
  };
  const declared = Number(response.headers?.get?.("content-length"));
  if (Number.isFinite(declared) && declared > max) throw tooBig();
  const reader = response.body?.getReader?.();
  if (!reader || typeof TextDecoder !== "function") return response.text();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      reader.cancel().catch(() => {});
      throw tooBig();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** Node ids the control API publishes, e.g. use2-1. When an id matches, the node host is derivable. */
const NODE_ID_RE = /^[a-z]{2,6}[0-9]*-[0-9]{1,2}$/;

const PREF = Object.freeze({
  enabled: ENABLED_PREF,
  transport: "veil.vpn.transport",
  server: "veil.vpn.server",
  address: "veil.vpn.address",
  port: "veil.vpn.port",
  method: "veil.vpn.method",
  username: "veil.vpn.username",
  password: "veil.vpn.password",
  directory: "veil.vpn.directory",
  blocked: BLOCKED_PREF,
<<<<<<< HEAD
  // Tor's own proxy setting from before the VPN replaced it, kept until it
  // is put back. TorSettings may keep the VPN's loopback proxy across a
  // crash or a kill; without this, the next session would remember that
  // dead port as "Tor's setting" and restore it when the VPN is turned off.
  savedTor: "veil.vpn.saved_tor_proxy",
=======
  // Written by VEIL, so they survive a restart. savedProxy is the Tor proxy
  // setting the tunnel replaced; lastDirectory the server list that worked.
  savedProxy: "veil.vpn.saved_proxy",
  lastDirectory: "veil.vpn.last_directory",
>>>>>>> origin/main
});

/** The saved Tor proxy pref: undefined if nothing is saved, else null or a proxy. */
export function decodeSavedTor(value) {
  if (typeof value !== "string" || !value) return undefined;
  let parsed;
  try { parsed = JSON.parse(value); } catch { return undefined; }
  if (parsed === null) return null;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const port = parsed.port;
  if (typeof parsed.host !== "string" || !parsed.host || !Number.isInteger(port) || port < 1 || port > 65535) return undefined;
  return {
    host: parsed.host,
    port,
    type: Number.isInteger(parsed.type) ? parsed.type : 1,
    username: typeof parsed.username === "string" ? parsed.username : "",
    password: typeof parsed.password === "string" ? parsed.password : "",
  };
}

const PUBLISHED_PORT = Object.freeze({
  "http-connect": 443,
  "shadowsocks-2022": 16080,
});

/** Firefox prefs that must stay in their Tor Browser state before the tunnel starts. */
export const LEAK_RULES = Object.freeze([
  ["network.proxy.type", v => v === 1, "the browser proxy must stay on Tor"],
  ["network.proxy.socks", v => typeof v === "string" && v.trim() !== "", "Tor's SOCKS proxy must stay configured"],
<<<<<<< HEAD
  // Firefox skips a SOCKS host with no port (1-65535) unless it is a local
  // socket ("file:" on Unix, \\.\pipe\ on Windows) and connects directly.
  // VeilAnonymityGuard holds the same rule, matched to the platform.
  ["network.proxy.socks_port", (v, read) => {
    const host = read("network.proxy.socks");
    if (typeof host !== "string" || host.trim() === "") return true;   // reported by the rule above
    return (Number.isInteger(v) && v >= 1 && v <= 65535) || host.startsWith("file:") || host.startsWith("\\\\.\\pipe\\");
  }, "Tor's SOCKS proxy needs a port (or a local socket path)"],
=======
  // No port means no proxy, except for a Unix socket or named pipe.
  ["network.proxy.socks_port", (v, read) => socksPortUsable(v, read("network.proxy.socks")), "Tor's SOCKS port must stay set"],
>>>>>>> origin/main
  ["network.proxy.socks_version", v => v === 5, "SOCKS version must stay 5"],
  ["network.proxy.socks_remote_dns", v => v === true, "DNS must stay inside Tor"],
  // Firefox 128+ keeps SOCKS v5 remote DNS in its own pref; unset only before the split.
  ["network.proxy.socks5_remote_dns", v => v === true || v === undefined, "DNS must stay inside Tor (SOCKS v5)"],
  ["network.proxy.failover_direct", v => v !== true, "the browser must not fall back to a direct connection"],
  ["network.proxy.no_proxies_on", v => v === undefined || String(v).trim() === "", "no site may bypass the proxy"],
  ["network.proxy.http", v => v === undefined || v === "", "no HTTP proxy may bypass Tor"],
  ["network.proxy.ssl", v => v === undefined || v === "", "no HTTPS proxy may bypass Tor"],
  ["network.trr.mode", v => v === undefined || v === 0 || v === 5, "DNS over HTTPS must stay off"],
  ["network.dns.disablePrefetch", v => v === true, "DNS prefetch must stay off"],
  // WebRTC off, or ICE kept on the proxy as Tor Browser ships it (the same
  // rule as VeilAnonymityGuard): direct ICE would reveal the real address.
  ["media.peerconnection.enabled", (v, read) => v === false
    || read("media.peerconnection.ice.proxy_only_if_behind_proxy") === true
    || read("media.peerconnection.ice.proxy_only") === true, "WebRTC must stay off or on the proxy"],
  ["media.navigator.enabled", v => v === false, "media devices must stay off"],
]);

export function leakProblems(readPref) {
  const problems = [];
  const read = name => {
    try {
      return readPref(name);
    } catch {
      return undefined;
    }
  };
  for (const [pref, ok, why] of LEAK_RULES) {
    let value;
    try {
      value = readPref(pref);
    } catch {
      value = Symbol.for("unreadable");
    }
    let good = false;
    try {
<<<<<<< HEAD
      good = typeof value !== "symbol" && ok(value, read);
=======
      good = typeof value !== "symbol" && ok(value, readPref);
>>>>>>> origin/main
    } catch {
      good = false;
    }
    if (!good) problems.push({ pref, why });
  }
  return problems;
}

export function hostAllowed(host, { allowLoopback = false } = {}) {
  if (typeof host !== "string") return false;
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (h === "127.0.0.1") return allowLoopback === true;
  if (!/^[a-z0-9.-]+$/.test(h) || h.includes("..") || h.startsWith(".") || h.endsWith(".") || h.includes(".-") || h.includes("-.")) {
    return false;
  }
  if (!h.endsWith(VEIL_NODE_SUFFIX)) return false;
  const label = h.slice(0, -VEIL_NODE_SUFFIX.length);
  return label.length > 0 && !label.endsWith(".");
}

export function isPublicIpv4(host) {
  if (!isIpv4(host)) return false;
  const [a, b] = host.split(".").map(Number);
  if (a === 0 || a === 10 || a === 127 || a >= 224) return false;
  if (a === 169 && b === 254) return false;
  if (a === 172 && b >= 16 && b <= 31) return false;
  if (a === 192 && b === 168) return false;
  if (a === 100 && b >= 64 && b <= 127) return false;
  // IANA special-purpose blocks no VPN node is on: protocol assignments,
  // documentation (TEST-NET-1/2/3) and benchmarking.
  const c = Number(host.split(".")[2]);
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false;
  if (a === 198 && (b === 18 || b === 19)) return false;
  if (a === 198 && b === 51 && c === 100) return false;
  if (a === 203 && b === 0 && c === 113) return false;
  return true;
}

const TRANSPORT_ALIAS = Object.freeze({
  proxy: "http-connect",
  "http-connect": "http-connect",
  "shadowsocks-2022": "shadowsocks-2022",
  ss2022: "shadowsocks-2022",
});

function asTransport(value) {
  if (typeof value !== "string") return null;
  const key = value.trim().toLowerCase();
  // Own keys only: "__proto__", "constructor" or "toString" from the
  // directory would otherwise name Object.prototype's members.
  return Object.hasOwn(TRANSPORT_ALIAS, key) ? TRANSPORT_ALIAS[key] : null;
}

function str(value) {
  return typeof value === "string" ? value.trim() : "";
}

function decodeKey(password, method) {
  const cleaned = password.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = cleaned.length % 4 === 0 ? cleaned : cleaned + "=".repeat((4 - (cleaned.length % 4)) % 4);
  let bin;
  try {
    bin = atob(pad);
  } catch {
    throw new VpnError("bad-key");
  }
  const raw = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) raw[i] = bin.charCodeAt(i);
  if (raw.length !== ssKeyLength(method)) throw new VpnError("bad-key");
  return raw;
}

/**
 * Turn /v1/servers JSON into connectable entries. Hosts outside VEIL's own
 * suffix are dropped. WireGuard, IKEv2, OpenVPN, VLESS and any other mode
 * are ignored. When a row names no host but has a node id (the control API's
 * own shape), the node's documented host name vpn-<id>.infinitumveilvpn.app
 * is derived, so the published directory is dialable on its own. A live entry
 * with neither field is returned with host "" so the caller can still see it.
 */
export function parseServerList(json, { allowLoopback = false } = {}) {
  const rows = Array.isArray(json) ? json : json?.servers || json?.nodes;
  if (!Array.isArray(rows)) throw new VpnError("directory");
  const out = [];
  for (const row of rows) {
    if (!row || typeof row !== "object") continue;
    const id = str(row.id);
    let host = str(row.host || row.hostname);
    if (!host && id && NODE_ID_RE.test(id)) {
      const derived = `vpn-${id.replace(/-1$/, "")}${VEIL_NODE_SUFFIX}`;
      if (hostAllowed(derived, { allowLoopback })) host = derived;
    }
    if (host && !hostAllowed(host, { allowLoopback })) continue;
    const address = str(row.address || row.ip);
    if (address && !isIpv4(address)) continue;
    const modes = [];
    if (Array.isArray(row.modes)) modes.push(...row.modes);
    if (Array.isArray(row.transports)) {
      // An object keeps its own method and port.
      for (const t of row.transports) modes.push(t?.mode && !t.protocol ? { ...t, protocol: t.mode } : t);
    }
    if (row.shadowsocks2022 || row.shadowsocks_2022) modes.push("shadowsocks-2022");
    if (row.proxy) modes.push("proxy");
    const supported = [];
    for (const mode of modes) {
      const name = asTransport(typeof mode === "string" ? mode : mode?.protocol);
      if (!name || supported.includes(name)) continue;
      const fromRow = typeof mode === "object" && mode ? mode : null;
      const nested = name === "shadowsocks-2022" ? (row.shadowsocks2022 || row.shadowsocks_2022) : row.proxy;
      const given = fromRow?.port ?? nested?.port ?? (name === "http-connect" ? row.proxyPort : row.ssPort) ?? 0;
      // Numbers and numeric strings only: Number() of an object can throw.
      const port = typeof given === "number" || typeof given === "string" ? Number(given) : 0;
      const method = str(fromRow?.method || nested?.method || "");
      supported.push(name);
      out.push({
        id: str(row.id),
        host,
        address,
        transport: name,
<<<<<<< HEAD
        // A port outside 1-65535 is not one; the published port is used.
        port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : PUBLISHED_PORT[name],
        method: method || (name === "shadowsocks-2022" ? "2022-blake3-aes-256-gcm" : ""),
=======
        port: Number.isInteger(port) && port > 0 ? port : PUBLISHED_PORT[name],
        // Empty when unpublished: the user's pref, or the default, applies.
        method,
>>>>>>> origin/main
      });
    }
  }
  return out;
}

export function chooseTransport(entries, requested) {
  const want = asTransport(requested);
  if (want) return entries.find(e => e.transport === want) || null;
  return entries.find(e => e.transport === "shadowsocks-2022")
    || entries.find(e => e.transport === "http-connect")
    || null;
}

export function assertDirectoryUrl(value) {
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new VpnError("directory");
  }
  if (url.protocol !== "https:" || url.username || url.password) throw new VpnError("directory");
  if (url.pathname !== "/v1/servers") throw new VpnError("directory");
  if (!hostAllowed(url.hostname)) throw new VpnError("directory");
  return url.toString();
}

/**
 * Decide the single node the tunnel may dial. Throws VpnError (a code, never
 * the credential) instead of substituting a direct connection.
 */
export function planEndpoint({ read, directory = null, allowLoopback = false, credential = null }) {
  let server = str(read(PREF.server));
  let address = str(read(PREF.address));
  let transport = str(read(PREF.transport));
  let port = read(PREF.port);
  let method = str(read(PREF.method)) || "2022-blake3-aes-256-gcm";
  const username = credential?.username ?? str(read(PREF.username));
  const password = credential?.password ?? str(read(PREF.password));

  if (!server && directory) {
    const withHost = directory.filter(entry => entry.host);
    if (!withHost.length) throw new VpnError("directory-has-no-endpoint");
    // Prefer a row the tunnel can dial as listed (a public IPv4 address and
    // the published port), so a row with no address listed first does not
    // stop the VPN with need-address while another row is usable.
    const dialable = withHost.filter(entry => {
      const to = address || entry.address || (isIpv4(entry.host) ? entry.host : "");
      if (!isIpv4(to)) return false;
      if (allowLoopback && to === "127.0.0.1") return true;
      return isPublicIpv4(to) && (!entry.port || entry.port === PUBLISHED_PORT[entry.transport]);
    });
    const choice = chooseTransport(dialable, transport) || chooseTransport(withHost, transport);
    if (!choice) throw new VpnError("no-supported-transport");
    server = choice.host;
    if (!address) address = choice.address;
    if (!transport) transport = choice.transport;
    if (port === undefined || port === 0 || port === "") port = choice.port;
    if (choice.method) method = choice.method;
  }
  if (!transport) transport = "http-connect";
  transport = asTransport(transport);
  if (!transport) throw new VpnError("no-supported-transport");
  if (!hostAllowed(server, { allowLoopback })) throw new VpnError("host-not-allowed");

  if (port === undefined || port === 0 || port === "") port = PUBLISHED_PORT[transport];
  port = Number(port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new VpnError("bad-port");
  const loopback = allowLoopback && (address === "127.0.0.1" || (!address && server === "127.0.0.1"));
  if (!loopback && port !== PUBLISHED_PORT[transport]) throw new VpnError("bad-port");

  const connectHost = address || (isIpv4(server) ? server : "");
  if (!isIpv4(connectHost)) throw new VpnError("need-address");
  if (!(allowLoopback && connectHost === "127.0.0.1") && !isPublicIpv4(connectHost)) {
    throw new VpnError("address-not-public");
  }

  if (transport === "http-connect") {
    if (!username || !password) throw new VpnError("no-credential");
    if (/[\r\n:]/.test(username) || /[\r\n]/.test(password)) throw new VpnError("bad-credential");
    return {
      transport, host: connectHost, port,
      tls: connectHost !== "127.0.0.1",
      servername: isIpv4(server) ? null : server,
      username, password,
    };
  }
  const key = decodeKey(password, method);
  return {
    transport, host: connectHost, port, tls: false, servername: null,
    method, key, username: "", password: "",
  };
}

/** setTimeout in Node and in browser system modules alike. */
function timers() {
  if (typeof globalThis.setTimeout === "function") return globalThis;
  return globalThis.ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
}

export class VeilVpnController {
  constructor({ prefs, tor, listen, connect, fetch: fetchImpl = null, allowLoopback = false, now = () => Date.now(),
                directoryTimeoutMs = DIRECTORY_TIMEOUT_MS }) {
    this.prefs = prefs;
    this.tor = tor;
    this.listen = listen;
    this.connect = connect;
    this.fetchImpl = fetchImpl;
    this.allowLoopback = allowLoopback === true;
    this.now = now;
    this.generation = 0;
    this.chain = Promise.resolve();
    this.bridge = null;
    this.seal = null;
    this.savedTor = undefined;
    this.activated = false;
    this.blockedByUs = false;
    this.memoryCredential = null;
    this.lastError = null;
    this.seenLeak = false;
    this.silent = false;
    this.directoryTimeoutMs = directoryTimeoutMs;
  }

  start() {
    // The tunnel fails closed on these too, so putting one right (or breaking
    // one) has to be noticed without a restart.
    for (const branch of ["network.proxy.", "network.trr.", "network.dns.", "media."]) {
      this.prefs.watch(branch, () => {
        if (this.silent || this.prefs.read(PREF.enabled) !== true) return;
        // Compared with what was last seen, not with lastError: that is
        // stale while a retry is still waiting on the server list.
        const leaking = this.#leaking();
        if (leaking === this.seenLeak) return;
        this.seenLeak = leaking;
        this.kick();
      });
    }
    // veil.vpn.blocked persists in prefs.js. If the last session ended while
    // failed closed, that value is ours to clear once the tunnel is up (or the
    // VPN is off); otherwise the guard would keep VEIL offline for good.
    if (this.prefs.read(PREF.blocked) === true) this.blockedByUs = true;
    // Likewise a Tor proxy setting the last session replaced and never put
    // back: that, not whatever TorSettings holds now, is Tor's own setting.
    const saved = decodeSavedTor(this.prefs.read(PREF.savedTor));
    if (saved !== undefined) this.savedTor = saved;
    this.prefs.watch("veil.vpn.", () => {
      if (!this.silent) this.kick();
    });
    return this.kick();
  }

  noteCredential(credential) {
    this.memoryCredential = credential && typeof credential === "object" ? {
      username: str(credential.username),
      password: typeof credential.password === "string" ? credential.password : "",
    } : null;
    return this.kick();
  }

  onNewIdentity() {
    this.memoryCredential = null;
    // At once: setting up again can wait on the server list for a long time.
    // The bridge itself stays, since that download goes through it.
    this.bridge?.dropSessions();
    return this.kick();
  }

  kick() {
    const gen = ++this.generation;
    this.chain = this.chain.then(() => this.#sync(gen)).catch(() => {});
    return this.chain;
  }

  async #sync(gen) {
    if (this.prefs.read(PREF.enabled) !== true) {
      await this.#shutdown();
      return;
    }
    this.seenLeak = this.#leaking();
    if (this.seenLeak) {
      await this.#failClosed(gen, "leak");
      return;
    }
    let directory = null;
    const directoryUrl = str(this.prefs.read(PREF.directory));
    if (directoryUrl) {
      try {
        directory = await this.#directory(directoryUrl);
        // With nothing saved yet, keep this list now: if setting up fails, VEIL
        // goes offline and the list can't be downloaded again.
        if (!this.#lastDirectory(directoryUrl)) this.#saveDirectory(directoryUrl, directory);
      } catch (err) {
        // The list is fetched through Tor, and Tor's way out may be this very
        // tunnel: after a restart or a failure it can only be fetched once the
        // tunnel is up again. Use the list that worked last time.
        directory = this.#lastDirectory(directoryUrl);
        if (!directory) {
          await this.#failClosed(gen, err?.code || "directory");
          return;
        }
      }
    }
    if (gen !== this.generation) return;
    let endpoint;
    try {
      endpoint = planEndpoint({
        read: name => this.prefs.read(name),
        directory,
        allowLoopback: this.allowLoopback,
        credential: this.memoryCredential,
      });
    } catch (err) {
      await this.#failClosed(gen, err?.code || "config");
      return;
    }
    if (gen !== this.generation) return;
    try {
      await this.#closeBridge();
      const bridge = await startBridge({
        node: { ...endpoint, connect: spec => this.connect(spec) },
        listen: this.listen,
        connect: this.connect,
        now: this.now,
      });
      if (gen !== this.generation) {
        bridge.close();
        return;
      }
      this.bridge = bridge;
      await this.#rememberTor();
      await this.tor.set({ host: "127.0.0.1", port: bridge.port, type: 1, username: "", password: "" });
      await this.#closeSeal();
      if (this.#leaking()) {
        await this.#failClosed(gen, "leak");
        return;
      }
      this.#setBlocked(false);
      this.activated = true;
      this.lastError = null;
      if (directory) this.#saveDirectory(directoryUrl, directory);
    } catch (err) {
      await this.#failClosed(gen, err?.code || "tunnel-down");
    }
  }

  #leaking() {
    return leakProblems(name => this.prefs.read(name)).length > 0;
  }

  #saveDirectory(url, servers) {
    this.#write(PREF.lastDirectory, JSON.stringify({ url, servers }));
  }

  async #directory(url) {
    assertDirectoryUrl(url);
    if (!this.fetchImpl) throw new VpnError("directory");
    const { setTimeout, clearTimeout } = timers();
    const abort = typeof AbortController === "function" ? new AbortController() : null;
    let timer;
    const expired = new Promise((_, reject) => {
      timer = setTimeout(() => {
        abort?.abort();
        reject(new VpnError("directory-timeout"));
      }, this.directoryTimeoutMs);
    });
    let body;
    try {
      body = await Promise.race([expired, (async () => {
        const response = await this.fetchImpl(url, {
          redirect: "error",
          // Nothing the directory server sets may link one fetch to the next.
          credentials: "omit",
          cache: "no-store",
          referrerPolicy: "no-referrer",
          headers: { accept: "application/json" },
          ...(abort ? { signal: abort.signal } : {}),
        });
        if (!response?.ok) throw new VpnError("directory");
        return readCapped(response, DIRECTORY_MAX_BYTES, abort);
      })()]);
    } finally {
      clearTimeout(timer);
    }
    if (typeof body !== "string" || body.length > DIRECTORY_MAX_BYTES) throw new VpnError("directory");
    return parseServerList(JSON.parse(body), { allowLoopback: this.allowLoopback });
  }

  /** The saved server list for this directory, or null. planEndpoint checks
   *  every entry again before anything is dialed. */
  #lastDirectory(url) {
    try {
      const saved = JSON.parse(this.prefs.read(PREF.lastDirectory));
      if (saved.url !== url || !Array.isArray(saved.servers)) return null;
      const servers = saved.servers.filter(entry => entry && typeof entry === "object");
      return servers.length ? servers : null;
    } catch {
      return null;
    }
  }

  #write(name, value) {
    if (this.prefs.read(name) === value) return;
    this.silent = true;
    try {
      this.prefs.write(name, value);
    } finally {
      this.silent = false;
    }
  }

  /** The proxy setting saved by this or an earlier session: {proxy} or null. */
  #storedProxy() {
    try {
      const saved = JSON.parse(this.prefs.read(PREF.savedProxy));
      return saved && typeof saved === "object" && "proxy" in saved ? saved : null;
    } catch {
      return null;
    }
  }

  async #failClosed(gen, code) {
    if (gen !== this.generation) return;
    await this.#closeBridge();
    this.lastError = code;
    this.#setBlocked(true);
    await this.#rememberTor();
    if (!this.seal) {
      try {
        this.seal = await this.listen({
          host: "127.0.0.1",
          port: 0,
          loopbackOnly: true,
          onConnection(conn) {
            try { conn.close(); } catch { /* drop */ }
          },
        });
      } catch {
        this.seal = null;
      }
    }
    if (gen !== this.generation) return;
    await this.tor.set({
      host: "127.0.0.1",
      port: this.seal?.port || 9,
      type: 1,
      username: "",
      password: "",
    });
    this.activated = true;
  }

  async #shutdown() {
    const stored = this.#storedProxy();
    if (!this.activated && this.savedTor === undefined && !stored && !this.bridge && !this.seal && !this.blockedByUs) return;
    await this.#closeBridge();
    await this.#closeSeal();
    if (this.savedTor === undefined && stored) this.savedTor = stored.proxy;
    if (this.savedTor !== undefined) {
      await this.tor.set(this.savedTor);
      this.savedTor = undefined;
<<<<<<< HEAD
      this.#writeQuietly(PREF.savedTor, "");
=======
      if (stored || this.#storedProxy()) this.#write(PREF.savedProxy, "");
>>>>>>> origin/main
    }
    this.#setBlocked(false);
    this.activated = false;
    this.lastError = null;
  }

  /** Tor's setting persists while this object does not. In a later session
   *  the current setting is VEIL's own dead bridge, so the saved one wins. */
  async #rememberTor() {
    if (this.savedTor !== undefined) return;
<<<<<<< HEAD
    this.savedTor = await this.tor.get();
    this.#writeQuietly(PREF.savedTor, JSON.stringify(this.savedTor));
  }

  #writeQuietly(name, value) {
    this.silent = true;
    try {
      this.prefs.write(name, value);
    } finally {
      this.silent = false;
    }
=======
    const stored = this.#storedProxy();
    if (stored) {
      this.savedTor = stored.proxy;
      return;
    }
    this.savedTor = await this.tor.get();
    this.#write(PREF.savedProxy, JSON.stringify({ proxy: this.savedTor ?? null }));
>>>>>>> origin/main
  }

  async #closeBridge() {
    if (!this.bridge) return;
    try { this.bridge.close(); } catch { /* already closed */ }
    this.bridge = null;
  }

  async #closeSeal() {
    if (!this.seal) return;
    try { this.seal.close(); } catch { /* already closed */ }
    this.seal = null;
  }

  #setBlocked(on) {
    const current = this.prefs.read(PREF.blocked);
    this.silent = true;
    try {
      if (on) {
        if (current !== true) this.prefs.write(PREF.blocked, true);
        this.blockedByUs = true;
        return;
      }
      if (this.blockedByUs && current === true) this.prefs.write(PREF.blocked, false);
      this.blockedByUs = false;
    } finally {
      this.silent = false;
    }
  }
}

function readBrowserPref(name) {
  const S = globalThis.Services;
  switch (S.prefs.getPrefType(name)) {
    case S.prefs.PREF_INT: return S.prefs.getIntPref(name);
    case S.prefs.PREF_BOOL: return S.prefs.getBoolPref(name);
    case S.prefs.PREF_STRING: return S.prefs.getStringPref(name);
    default: return undefined;
  }
}

function writeBrowserPref(name, value) {
  const S = globalThis.Services;
  if (typeof value === "boolean") S.prefs.setBoolPref(name, value);
  else if (typeof value === "number") S.prefs.setIntPref(name, value);
  else S.prefs.setStringPref(name, String(value));
}

function firefoxListen({ host, port, loopbackOnly, onConnection }) {
  if (host !== "127.0.0.1" || loopbackOnly !== true) throw new VpnError("not-loopback");
  const { Cc, Ci } = globalThis;
  const socket = Cc["@mozilla.org/network/server-socket;1"].createInstance(Ci.nsIServerSocket);
  socket.init(port > 0 ? port : 0, true, -1);
  socket.asyncListen({
    onSocketAccepted(_server, transport) {
      try {
        onConnection(xpcomConnection(transport));
      } catch {
        try { transport.close(globalThis.Cr.NS_BINDING_ABORTED); } catch { /* already closed */ }
      }
    },
    onStopListening() {},
  });
  return { port: socket.port, close() { try { socket.close(); } catch { /* already closed */ } } };
}

export const READ_HIGH_WATER = 1 << 20;

/** @internal Exported for tests, which stand in for the XPCOM streams. */
export function xpcomConnection(transport) {
  const { Cc, Ci, Cr, Services } = globalThis;
  const input = transport.openInputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncInputStream);
  const output = transport.openOutputStream(0, 0, 0).QueryInterface(Ci.nsIAsyncOutputStream);
  const binary = Cc["@mozilla.org/binaryinputstream;1"].createInstance(Ci.nsIBinaryInputStream);
  binary.setInputStream(input);
  let buf = new Uint8Array(0);
  let eof = false;
  // Reading stops once this much is waiting for the reader (a download
  // faster than the other socket takes it) and resumes when it is taken, so
  // TCP slows the sender instead of the buffer growing without limit.
  let paused = false;
  const arm = () => input.asyncWait(pump, 0, 0, Services.tm.currentThread);
  const waiters = [];
  const pump = {
    onInputStreamReady(stream) {
      try {
        // At end of stream a socket is "ready" with nothing available; a read
        // then fails (short read), which is how the end is noticed. Re-arming
        // on 0 would spin on a closed socket.
        const n = stream.available();
        const bytes = new Uint8Array(binary.readByteArray(n > 0 ? n : 1));
        const merged = new Uint8Array(buf.length + bytes.length);
        merged.set(buf, 0);
        merged.set(bytes, buf.length);
        buf = merged;
        wake();
        if (buf.length >= READ_HIGH_WATER) paused = true;
        else stream.asyncWait(pump, 0, 0, Services.tm.currentThread);
      } catch (err) {
        if (err?.result === Cr.NS_BASE_STREAM_WOULD_BLOCK) {
          stream.asyncWait(pump, 0, 0, Services.tm.currentThread);
          return;
        }
        eof = true;
        wake();
      }
    },
  };
  arm();
  function take() {
    const out = buf;
    buf = new Uint8Array(0);
    if (paused && !eof) {
      paused = false;
      arm();
    }
    return out;
  }
  // The transport's output is a non-blocking pipe of a few dozen KB. A write
  // bigger than the room left (an upload faster than the far side reads)
  // used to throw half-way with no record of what went out, dropping bytes
  // from the stream. writeFrom reports how much it took; the rest waits until
  // the pipe has room again, which also slows the sender to the socket's pace.
  let writing = Promise.resolve();
  function writeAll(bytes) {
    if (!bytes.length) return Promise.resolve();
    const src = Cc["@mozilla.org/io/arraybuffer-input-stream;1"].createInstance(Ci.nsIArrayBufferInputStream);
    src.setData(bytes.buffer, bytes.byteOffset, bytes.length);
    let left = bytes.length;
    return new Promise((resolve, reject) => {
      const waitForRoom = () => {
        try {
          output.asyncWait({ onOutputStreamReady: step }, 0, 0, Services.tm.currentThread);
        } catch (err) { reject(err); }
      };
      const step = () => {
        try {
          while (left > 0) {
            const n = output.writeFrom(src, left);
            if (!(n > 0)) { waitForRoom(); return; }
            left -= n;
          }
          resolve();
        } catch (err) {
          if (err?.result === Cr.NS_BASE_STREAM_WOULD_BLOCK) waitForRoom();
          else reject(err);
        }
      };
      step();
    });
  }
  function wake() {
    while (waiters.length && (buf.length || eof)) waiters.shift()();
  }
  return {
    readSome() {
      if (buf.length) return Promise.resolve(take());
      if (eof) return Promise.resolve(null);
      return new Promise(resolve => {
        waiters.push(() => resolve(buf.length ? take() : null));
      });
    },
    write(bytes) {
      // Writes go one at a time, each finished before the next starts. The
      // bytes are copied now: the caller may reuse its buffer at once.
      const copy = Uint8Array.from(bytes);
      const done = writing.then(() => writeAll(copy));
      writing = done.catch(() => {});
      return done;
    },
    close() {
      try { transport.close(Cr.NS_OK); } catch { /* already closed */ }
    },
  };
}

/** @internal Exported for tests, which stand in for the XPCOM transport. */
export async function firefoxConnect({ host, port, tls, servername }) {
  if (!isIpv4(host)) throw new VpnError("need-address");
  if (tls && !servername) throw new VpnError("need-servername");
  const { Cc, Ci, Services } = globalThis;
  const sts = Cc["@mozilla.org/network/socket-transport-service;1"].getService(Ci.nsISocketTransportService);
  let transport = null;
  let timer = null;
  try {
<<<<<<< HEAD
    transport = sts.createTransport(tls ? ["ssl"] : [], tls ? servername : host, port, null, null);
=======
    // With TLS the socket goes to the node's published address while the
    // certificate is checked against its name. The name is never looked up:
    // Tor Browser has DNS switched off.
    transport = tls
      ? sts.QueryInterface(Ci.nsIRoutedSocketTransportService)
        .createRoutedTransport(["ssl"], servername, port, host, port, null, null)
      : sts.createTransport([], host, port, null, null);
>>>>>>> origin/main
    const connected = new Promise((resolve, reject) => {
      transport.setEventSink({
        onTransportStatus(_t, status) {
          if (status === Ci.nsISocketTransport.STATUS_CONNECTED_TO) resolve();
        },
      }, Services.tm.currentThread);
      timer = Cc["@mozilla.org/timer;1"].createInstance(Ci.nsITimer);
      timer.initWithCallback(() => reject(new VpnError("tunnel-down")), 15000, Ci.nsITimer.TYPE_ONE_SHOT);
    });
<<<<<<< HEAD
    // A socket transport only starts connecting once a stream is opened, so
    // the streams are opened first (the status sink is already listening);
    // waiting for "connected" before opening them would always time out.
    const conn = xpcomConnection(transport);
    await connected;
    return conn;
=======
    // A Gecko socket transport starts connecting only when a stream is opened,
    // so the streams come first; waiting before that always timed out.
    const connection = xpcomConnection(transport);
    await connected;
    return connection;
>>>>>>> origin/main
  } catch (err) {
    try { transport?.close(globalThis.Cr.NS_ERROR_ABORT); } catch { /* never opened */ }
    throw err;
  } finally {
    try { timer?.cancel(); } catch { /* already fired */ }
  }
}

function firefoxTor() {
  let mod = null;
  async function ready() {
    if (!mod) mod = ChromeUtils.importESModule("moz-src:///toolkit/modules/TorSettings.sys.mjs");
    const { TorSettings, TorSettingsTopics } = mod;
    if (!TorSettings.initialized) {
      await new Promise(resolve => {
        const obs = {
          observe() {
            globalThis.Services.obs.removeObserver(obs, TorSettingsTopics.Ready);
            resolve();
          },
        };
        globalThis.Services.obs.addObserver(obs, TorSettingsTopics.Ready);
        if (TorSettings.initialized) {
          globalThis.Services.obs.removeObserver(obs, TorSettingsTopics.Ready);
          resolve();
        }
      });
    }
    return mod;
  }
  return {
    async get() {
      const { TorSettings } = await ready();
      const proxy = TorSettings.getSettings().proxy;
      if (!proxy?.enabled) return null;
      return {
        host: proxy.address,
        port: proxy.port,
        type: proxy.type,
        username: proxy.username || "",
        password: proxy.password || "",
      };
    },
    async set(proxy) {
      const { TorSettings, TorProxyType } = await ready();
      if (!proxy) {
        await TorSettings.changeSettings({ proxy: { enabled: false } });
        return;
      }
      await TorSettings.changeSettings({
        proxy: {
          enabled: true,
          type: proxy.type ?? TorProxyType.Socks5,
          address: proxy.host,
          port: proxy.port,
          username: proxy.username || "",
          password: proxy.password || "",
        },
      });
    },
  };
}

/** Browser entry. A no-op until veil.vpn.enabled is true. */
export const VeilVpn = {
  _controller: null,

  init() {
    if (this._controller || !globalThis.Services || !globalThis.Cc || !globalThis.ChromeUtils) return this._controller;
    const prefs = {
      read: readBrowserPref,
      write: writeBrowserPref,
      watch(branch, fn) {
        globalThis.Services.prefs.addObserver(branch, { observe: () => fn() });
      },
    };
    this._controller = new VeilVpnController({
      prefs,
      tor: firefoxTor(),
      listen: firefoxListen,
      connect: firefoxConnect,
      fetch: (url, init) => globalThis.fetch(url, init),
      allowLoopback: false,
    });
    this._controller.start();
    return this._controller;
  },

  onNewIdentity() {
    return this._controller?.onNewIdentity();
  },
};
