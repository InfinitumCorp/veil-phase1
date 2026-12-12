// VEIL VPN is optional and off. These tests use a loopback mock of a VEIL
// node, so they do not need the real network. They check three things:
// the feature does nothing until veil.vpn.enabled is true, a connection
// then goes through the mock node, and destinations are not dialed or
// resolved directly.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import net from "node:net";
import { fileURLToPath } from "node:url";
import url from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(here, "../../..");
const vpn = await import(url.pathToFileURL(path.join(root, "veil-browser/src/VeilVpn.sys.mjs")).href);
const tunnel = await import(url.pathToFileURL(path.join(root, "veil-browser/src/VeilVpnTunnel.sys.mjs")).href);
const blake = await import(url.pathToFileURL(path.join(root, "veil-browser/src/VeilVpnBlake3.sys.mjs")).href);
const guard = await import(url.pathToFileURL(path.join(root, "veil-browser/src/VeilAnonymityGuard.sys.mjs")).href);

const {
  VeilVpnController, planEndpoint, parseServerList, leakProblems, hostAllowed,
  assertDirectoryUrl, PUBLIC_DIRECTORY, VpnError, chooseTransport,
} = vpn;
const { startBridge, buffered, encodeClientHandshake, readClientHandshake, encodeServerHandshake, readServerHandshake, encodeChunk, readChunk } = tunnel;

const text = new TextEncoder();

const LEAK_SAFE = {
  "network.proxy.type": 1,
  "network.proxy.socks": "file:///run/user/1000/tor/socks.socket",
  "network.proxy.socks_version": 5,
  "network.proxy.socks_remote_dns": true,
  "network.proxy.failover_direct": false,
  "network.proxy.no_proxies_on": "",
  "network.trr.mode": 5,
  "network.dns.disablePrefetch": true,
  "media.peerconnection.enabled": false,
  "media.navigator.enabled": false,
};

function memPrefs(initial = {}) {
  const values = { ...initial };
  const watchers = [];
  const writes = [];
  return {
    values,
    writes,
    read: name => values[name],
    write(name, value) {
      writes.push(name);
      values[name] = value;
      for (const watcher of watchers) {
        if (name.startsWith(watcher.branch)) watcher.fn();
      }
    },
    watch(branch, fn) { watchers.push({ branch, fn }); },
    set(name, value) { this.write(name, value); },
  };
}

function torDouble() {
  return {
    current: null,
    sets: [],
    async get() { return this.current; },
    async set(proxy) { this.sets.push(proxy); this.current = proxy; },
  };
}

function wrap(socket) {
  const chunks = [];
  const waiters = [];
  let ended = false;
  const wake = () => {
    while (waiters.length) waiters.shift()();
  };
  socket.on("data", data => { chunks.push(data); wake(); });
  socket.on("end", () => { ended = true; wake(); });
  socket.on("error", () => { ended = true; wake(); });
  return {
    async readSome() {
      while (!chunks.length && !ended) await new Promise(resolve => waiters.push(resolve));
      if (!chunks.length) return null;
      return new Uint8Array(chunks.shift());
    },
    write(bytes) {
      return new Promise((resolve, reject) => {
        socket.write(Buffer.from(bytes), err => err ? reject(err) : resolve());
      });
    },
    close() { socket.destroy(); },
  };
}

function listenLoopback(log) {
  const servers = [];
  return {
    servers,
    async listen({ host, port, loopbackOnly, onConnection }) {
      log.push({ op: "listen", host, port, loopbackOnly });
      if (host !== "127.0.0.1" || loopbackOnly !== true) throw new Error("not loopback");
      const sockets = new Set();
      const server = net.createServer(socket => {
        sockets.add(socket);
        socket.on("close", () => sockets.delete(socket));
        onConnection(wrap(socket));
      });
      await new Promise(resolve => server.listen(port || 0, "127.0.0.1", resolve));
      server.unref();
      servers.push(server);
      return {
        port: server.address().port,
        close() {
          for (const socket of sockets) socket.destroy();
          server.close();
        },
      };
    },
  };
}

async function listenPort(handler) {
  const sockets = new Set();
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    handler(socket);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  server.unref();
  server.destroySockets = () => {
    for (const socket of sockets) socket.destroy();
    server.close();
  };
  return server;
}

function closeAll(servers) {
  for (const server of servers) {
    if (server.destroySockets) server.destroySockets();
    else server.close();
  }
}

test("BLAKE3 matches the published empty-string and abc vectors", () => {
  const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
  assert.equal(hex(blake.blake3(new Uint8Array())),
    "af1349b9f5f9a1a6a0404dea36dcc9499bcb25c9adc112b7cc9a93cae41f3262");
  assert.equal(hex(blake.blake3(text.encode("abc"))),
    "6437b3ac38465133ffb63b75273a8db548c558465d79db03fd359c6cd5bd9d85");
});

test("BLAKE3 multi-block chunks and the SS2022 subkey match a reference implementation", () => {
  // Input bytes i % 251, as in BLAKE3's test_vectors.json. Block and chunk
  // edges (63/64/65, 127/128/129, 1023/1024) exercise the CHUNK_START and
  // CHUNK_END handling; values from an independent BLAKE3 implementation
  // that reproduces the published vectors.
  const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, "0")).join("");
  const pattern = n => Uint8Array.from({ length: n }, (_, i) => i % 251);
  const plain = {
    1: "2d3adedff11b61f14c886e35afa036736dcd87a74d27b5c1510225d0f592e213",
    63: "e9bc37a594daad83be9470df7f7b3798297c3d834ce80ba85d6e207627b7db7b",
    64: "4eed7141ea4a5cd4b788606bd23f46e212af9cacebacdc7d1f4c6dc7f2511b98",
    65: "de1e5fa0be70df6d2be8fffd0e99ceaa8eb6e8c93a63f2d8d1c30ecb6b263dee",
    127: "d81293fda863f008c09e92fc382a81f5a0b4a1251cba1634016a0f86a6bd640d",
    128: "f17e570564b26578c33bb7f44643f539624b05df1a76c81f30acd548c44b45ef",
    129: "683aaae9f3c5ba37eaaf072aed0f9e30bac0865137bae68b1fde4ca2aebdcb12",
    1023: "10108970eeda3eb932baac1428c7a2163b0e924c9a9e25b35bba72b28f70bd11",
    1024: "42214739f095a406f3fc83deb889744ac00df831c10daa55189b5d121c855af7",
  };
  for (const [n, want] of Object.entries(plain)) assert.equal(hex(blake.blake3(pattern(+n))), want, `length ${n}`);
  assert.throws(() => blake.blake3(pattern(1025)), /exceeds one chunk/);
  // derive_key("shadowsocks 2022 session subkey", psk || salt) for AES-128 and AES-256 keys.
  const subkeys = { 16: "bc32fb8d5205f7b84f9691dfb9f04ff3", 32: "374fca03e4dae7f998fd7e59c1edfcc8e3197f4db1c19ca1671be3b66a92ddda" };
  for (const [n, want] of Object.entries(subkeys)) {
    const material = pattern(2 * n);
    assert.equal(hex(blake.sessionSubkey(material.subarray(0, +n), material.subarray(+n))), want, `${n}-byte key`);
  }
});

test("off by default does not touch Tor, sockets, or the directory", async () => {
  const log = [];
  const prefs = memPrefs({ ...LEAK_SAFE });
  const tor = torDouble();
  const controller = new VeilVpnController({
    prefs,
    tor,
    listen: async spec => { log.push(["listen", spec]); throw new Error("listen"); },
    connect: async spec => { log.push(["connect", spec]); throw new Error("connect"); },
    fetch: async url => { log.push(["fetch", url]); throw new Error("fetch"); },
  });
  await controller.start();
  assert.equal(controller.activated, false);
  assert.equal(controller.lastError, null);
  assert.deepEqual(log, []);
  assert.deepEqual(tor.sets, []);
  assert.deepEqual(prefs.writes, []);
});

test("enabled false is the same as an unset preference", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": false, "veil.vpn.password": "should-not-be-used" });
  const tor = torDouble();
  const controller = new VeilVpnController({
    prefs, tor,
    listen: async () => { throw new Error("listen"); },
    connect: async () => { throw new Error("connect"); },
  });
  await controller.start();
  assert.equal(controller.activated, false);
  assert.deepEqual(tor.sets, []);
});

test("stock Tor settings stay online when the VPN block flag is absent", () => {
  assert.deepEqual(guard.assess(name => LEAK_SAFE[name]), []);
  const blocked = guard.assess(name => ({ ...LEAK_SAFE, "veil.vpn.blocked": true }[name]));
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].pref, "veil.vpn.blocked");
});

test("the guard takes the browser offline when the tunnel reports it is down", () => {
  const values = { ...LEAK_SAFE };
  const watchers = [];
  const prefs = {
    read: name => values[name],
    watch: (branch, fn) => watchers.push({ branch, fn }),
  };
  const io = { _offline: false, manageOfflineStatus: true,
    get offline() { return this._offline; },
    set offline(v) { this._offline = v; },
    onOfflineChange() {},
  };
  const instance = new guard.Guard({ prefs, io });
  instance.start();
  assert.equal(io.offline, false);
  values["veil.vpn.blocked"] = true;
  for (const watcher of watchers) if ("veil.vpn.blocked".startsWith(watcher.branch)) watcher.fn();
  assert.equal(io.offline, true);
});

test("only VEIL node names are accepted", () => {
  assert.equal(hostAllowed("vpn-use2.infinitumveilvpn.app"), true);
  assert.equal(hostAllowed("api.infinitumveilvpn.app"), true);
  assert.equal(hostAllowed("VPN-USE2.INFINITUMVEILVPN.APP."), true);
  for (const bad of ["infinitumveilvpn.app", "evil.example", "vpn-use2.infinitumveilvpn.app.evil.com",
                     "127.0.0.1", "10.0.0.1", "localhost", "vpn gate", "a/b.infinitumveilvpn.app", ""]) {
    assert.equal(hostAllowed(bad), false, bad);
  }
  assert.equal(hostAllowed("127.0.0.1", { allowLoopback: true }), true);
});

test("the public server list yields a dialable node host from its id", () => {
  const live = {"servers":[{"id":"use2-1","city":"Columbus","country":"United States","region":"na","load":0,"online":true,"modes":["proxy","wireguard","ikev2","openvpn"],"tor":false}]};
  const parsed = parseServerList(live);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].transport, "http-connect");
  assert.equal(parsed[0].host, "vpn-use2.infinitumveilvpn.app");
  assert.equal(parsed[0].port, 443);

  // An explicit host still wins over the id.
  const explicit = parseServerList({ servers: [{ id: "use2-1", host: "zrh.example.infinitumveilvpn.app", modes: ["proxy"] }] });
  assert.equal(explicit[0].host, "zrh.example.infinitumveilvpn.app");

  // An id with no derivable host stays empty.
  const noId = parseServerList({ servers: [{ modes: ["proxy"] }] });
  assert.equal(noId[0].host, "");

  const foreign = parseServerList({ servers: [{ host: "vpn.vpngate.net", modes: ["proxy"] }] });
  assert.deepEqual(foreign, []);
  const onlyWireGuard = parseServerList({
    servers: [{ host: "vpn-use2.infinitumveilvpn.app", modes: ["wireguard", "ikev2", "openvpn"] }],
  });
  assert.deepEqual(onlyWireGuard, []);
});

test("directory modes named after Object members and out-of-range ports are not taken", () => {
  // JSON.parse makes "__proto__" an own key, as the directory's JSON would.
  const rows = JSON.parse(`{"servers":[{"host":"vpn-use2.infinitumveilvpn.app",
    "modes":["__proto__","constructor","toString","hasOwnProperty"],"transports":["valueOf",{"protocol":"__proto__"}]}]}`);
  assert.deepEqual(parseServerList(rows), []);
  assert.equal(chooseTransport(parseServerList(rows), "constructor"), null);

  const big = parseServerList({ servers: [{ host: "vpn-use2.infinitumveilvpn.app",
    modes: [{ protocol: "proxy", port: 65536 }, { protocol: "ss2022", port: 70000 }] }] });
  assert.deepEqual(big.map(e => e.port), [443, 16080]);
  const odd = parseServerList({ servers: [{ host: "vpn-use2.infinitumveilvpn.app", proxy: { port: { toString: null } } }] });
  assert.equal(odd[0].port, 443);
  const kept = parseServerList({ servers: [{ host: "vpn-use2.infinitumveilvpn.app", modes: [{ protocol: "proxy", port: "8443" }] }] });
  assert.equal(kept[0].port, 8443);

  // The same for the Shadowsocks method name.
  for (const name of ["constructor", "toString", "__proto__", "hasOwnProperty", undefined]) {
    assert.throws(() => tunnel.ssKeyLength(name), e => e.code === "bad-method", String(name));
  }
  assert.equal(tunnel.ssKeyLength("2022-blake3-aes-256-gcm"), 32);
  assert.equal(tunnel.ssKeyLength("2022-blake3-aes-128-gcm"), 16);
});

test("a directory entry can select Shadowsocks 2022 without dialing VLESS", () => {
  const parsed = parseServerList({
    servers: [{
      id: "use2-1",
      host: "vpn-use2.infinitumveilvpn.app",
      address: "45.67.89.10",
      modes: ["vless-reality", "shadowsocks-2022", "vless-ws"],
      transports: [
        { protocol: "vless-reality", port: 2053 },
        { protocol: "shadowsocks-2022", port: 16080, method: "2022-blake3-aes-256-gcm" },
        { protocol: "vless-ws", port: 443 },
      ],
    }],
  });
  assert.deepEqual(parsed.map(entry => entry.transport), ["shadowsocks-2022"]);
  const key = Buffer.alloc(32, 7).toString("base64");
  const plan = planEndpoint({
    read: name => ({ "veil.vpn.password": key }[name]),
    directory: parsed,
  });
  assert.equal(plan.transport, "shadowsocks-2022");
  assert.equal(plan.host, "45.67.89.10");
  assert.equal(plan.port, 16080);
  assert.equal(plan.tls, false);
  assert.equal(plan.servername, null);
  assert.equal(JSON.stringify(plan).includes(key), false);
});

test("HTTP CONNECT to a public node requires TLS, a public address, and a credential", () => {
  const directory = parseServerList({
    servers: [{ host: "vpn-use2.infinitumveilvpn.app", address: "45.67.89.10", modes: ["proxy"] }],
  });
  assert.throws(() => planEndpoint({
    read: () => undefined,
    directory,
  }), err => err.code === "no-credential");
  const plan = planEndpoint({
    read: name => ({ "veil.vpn.username": "veil", "veil.vpn.password": "returned-after-login" }[name]),
    directory,
  });
  assert.equal(plan.transport, "http-connect");
  assert.equal(plan.host, "45.67.89.10");
  assert.equal(plan.port, 443);
  assert.equal(plan.tls, true);
  assert.equal(plan.servername, "vpn-use2.infinitumveilvpn.app");
  assert.throws(() => planEndpoint({
    read: name => ({
      "veil.vpn.server": "vpn-use2.infinitumveilvpn.app",
      "veil.vpn.address": "192.168.1.9",
      "veil.vpn.username": "veil",
      "veil.vpn.password": "secret",
    }[name]),
  }), err => err.code === "address-not-public");
  assert.throws(() => planEndpoint({
    read: name => ({
      "veil.vpn.server": "vpn-use2.infinitumveilvpn.app",
      "veil.vpn.address": "45.67.89.10",
      "veil.vpn.port": 8443,
      "veil.vpn.username": "veil",
      "veil.vpn.password": "secret",
    }[name]),
  }), err => err.code === "bad-port");
});

test("directory URLs are https on a VEIL host and the servers path", () => {
  assert.equal(assertDirectoryUrl(PUBLIC_DIRECTORY), PUBLIC_DIRECTORY);
  for (const bad of [
    "http://api.infinitumveilvpn.app/v1/servers",
    "https://user:pass@api.infinitumveilvpn.app/v1/servers",
    "https://api.infinitumveilvpn.app/v1/login",
    "https://example.com/v1/servers",
  ]) {
    assert.throws(() => assertDirectoryUrl(bad), err => err instanceof VpnError);
  }
});

test("leak rules refuse WebRTC, direct fallback, and DNS prefetch before any dial", () => {
  const problems = leakProblems(name => ({ ...LEAK_SAFE, "media.peerconnection.enabled": true }[name]));
  assert.equal(problems[0].pref, "media.peerconnection.enabled");
  assert.ok(leakProblems(name => ({ ...LEAK_SAFE, "network.proxy.failover_direct": true }[name])).length);
  assert.ok(leakProblems(name => ({ ...LEAK_SAFE, "network.proxy.socks_remote_dns": false }[name])).length);
  assert.ok(leakProblems(name => ({ ...LEAK_SAFE, "network.proxy.socks5_remote_dns": false }[name])).length);
  assert.deepEqual(leakProblems(name => ({ ...LEAK_SAFE, "network.proxy.socks5_remote_dns": true }[name])), []);
  // WebRTC may be on only with ICE kept on the proxy.
  const rtc = extra => leakProblems(name => ({ ...LEAK_SAFE, "media.peerconnection.enabled": true, ...extra }[name])).map(p => p.pref);
  assert.deepEqual(rtc({}), ["media.peerconnection.enabled"]);
  assert.deepEqual(rtc({ "media.peerconnection.ice.proxy_only_if_behind_proxy": false }), ["media.peerconnection.enabled"]);
  assert.deepEqual(rtc({ "media.peerconnection.ice.proxy_only_if_behind_proxy": true }), []);
  assert.deepEqual(rtc({ "media.peerconnection.ice.proxy_only": true }), []);
  // A TCP SOCKS host needs a port: with the default 0 Firefox skips the proxy.
  const tcp = { ...LEAK_SAFE, "network.proxy.socks": "127.0.0.1" };
  assert.deepEqual(leakProblems(name => tcp[name]).map(p => p.pref), ["network.proxy.socks_port"]);
  assert.deepEqual(leakProblems(name => ({ ...tcp, "network.proxy.socks_port": 0 }[name])).map(p => p.pref), ["network.proxy.socks_port"]);
  assert.deepEqual(leakProblems(name => ({ ...tcp, "network.proxy.socks_port": 9150 }[name])), []);
  assert.deepEqual(leakProblems(name => ({ ...LEAK_SAFE, "network.proxy.socks": "\\\\.\\pipe\\tor" }[name])), []);
});

test("HTTP CONNECT routes through the mock node and does not dial or resolve the destination", async () => {
  const echoHits = [];
  const echo = await listenPort(socket => {
    echoHits.push(socket.remotePort);
    socket.on("data", data => socket.write(data));
  });
  const echoPort = echo.address().port;
  let connectHeader = "";
  const proxy = await listenPort(socket => {
    let buf = Buffer.alloc(0);
    const onData = data => {
      buf = Buffer.concat([buf, data]);
      const split = buf.indexOf("\r\n\r\n");
      if (split < 0) return;
      socket.off("data", onData);
      connectHeader = buf.subarray(0, split).toString("utf8");
      const target = /CONNECT ([^:\s]+):(\d+)/.exec(connectHeader);
      const auth = /Proxy-Authorization: Basic (\S+)/.exec(connectHeader);
      if (!target || !auth || auth[1] !== Buffer.from("veil:returned-after-login").toString("base64")) {
        socket.end("HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm=\"VEIL\"\r\n\r\n");
        return;
      }
      // The mock is the only thing that may dial the destination. It maps
      // the tunneled name itself; the browser side never resolves it.
      const rest = buf.subarray(split + 4);
      const upstream = net.connect({ host: "127.0.0.1", port: Number(target[2]) }, () => {
        socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (rest.length) upstream.write(rest);
        socket.pipe(upstream);
        upstream.pipe(socket);
      });
    };
    socket.on("data", onData);
  });
  const lookups = [];
  const dials = [];
  const binder = listenLoopback([]);
  const prefs = memPrefs({
    ...LEAK_SAFE,
    "veil.vpn.enabled": true,
    "veil.vpn.transport": "http-connect",
    "veil.vpn.server": "127.0.0.1",
    "veil.vpn.port": proxy.address().port,
    "veil.vpn.username": "veil",
    "veil.vpn.password": "returned-after-login",
  });
  const tor = torDouble();
  const controller = new VeilVpnController({
    prefs,
    tor,
    allowLoopback: true,
    listen: spec => binder.listen(spec),
    async connect(spec) {
      dials.push({ ...spec });
      if (spec.host !== "127.0.0.1" || spec.port !== proxy.address().port) {
        lookups.push(spec.host);
        throw new Error("direct dial");
      }
      const socket = net.connect({ host: spec.host, port: spec.port });
      await once(socket, "connect");
      return wrap(socket);
    },
    fetch: async () => { throw new Error("fetch"); },
  });
  try {
    await controller.start();
    assert.equal(controller.lastError, null);
    const bridgePort = tor.sets.at(-1).port;
    assert.equal(tor.sets.at(-1).host, "127.0.0.1");
    assert.notEqual(bridgePort, proxy.address().port);
    assert.deepEqual(prefs.writes.filter(name => name.startsWith("network.")), []);

    const socket = net.connect({ host: "127.0.0.1", port: bridgePort });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    assert.deepEqual([...(await reader.exact(2))], [5, 0]);
    const name = text.encode("echo.test");
    const portBytes = new Uint8Array(2);
    new DataView(portBytes.buffer).setUint16(0, echoPort);
    await conn.write(tunnel.concat(Uint8Array.of(5, 1, 0, 3, name.length), name, portBytes));
    const reply = await reader.exact(10);
    assert.equal(reply[1], 0, "SOCKS connect failed");
    await conn.write(text.encode("ping"));
    assert.equal(new TextDecoder().decode(await reader.exact(4)), "ping");
    assert.match(connectHeader, new RegExp(`CONNECT echo\\.test:${echoPort}`));
    assert.equal(dials.every(spec => spec.host === "127.0.0.1" && spec.port === proxy.address().port && spec.tls === false), true);
    assert.equal(lookups.includes("echo.test"), false);
    assert.ok(echoHits.length >= 1);
    conn.close();

    prefs.set("veil.vpn.enabled", false);
    await controller.chain;
    assert.equal(controller.activated, false);
    assert.equal(tor.current, null);
    assert.notEqual(prefs.values["veil.vpn.blocked"], true);
  } finally {
    closeAll([echo, proxy, ...binder.servers]);
  }
});

test("a refused node is not followed by a direct connection", async () => {
  const echoHits = [];
  const echo = await listenPort(socket => { echoHits.push(1); socket.end(); });
  const dials = [];
  const binder = listenLoopback([]);
  const prefs = memPrefs({
    ...LEAK_SAFE,
    "veil.vpn.enabled": true,
    "veil.vpn.server": "127.0.0.1",
    "veil.vpn.port": echo.address().port + 1,
    "veil.vpn.username": "veil",
    "veil.vpn.password": "x",
  });
  const tor = torDouble();
  const controller = new VeilVpnController({
    prefs, tor, allowLoopback: true,
    listen: spec => binder.listen(spec),
    async connect(spec) {
      dials.push(spec.host);
      throw new VpnError("tunnel-down");
    },
  });
  try {
    await controller.start();
    assert.equal(controller.lastError, null);
    const socket = net.connect({ host: "127.0.0.1", port: tor.current.port });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    await reader.exact(2);
    const name = text.encode("echo.test");
    const portBytes = new Uint8Array(2);
    new DataView(portBytes.buffer).setUint16(0, echo.address().port);
    await conn.write(tunnel.concat(Uint8Array.of(5, 1, 0, 3, name.length), name, portBytes));
    const reply = await reader.exact(10);
    assert.notEqual(reply[1], 0);
    assert.deepEqual(echoHits, []);
    assert.equal(dials.every(host => host === "127.0.0.1"), true);
    assert.equal(dials.includes("echo.test"), false);
    assert.equal(prefs.values["network.proxy.type"], 1);
  } finally {
    closeAll([echo, ...binder.servers]);
  }
});

test("WebRTC or a direct-fallback pref keeps the tunnel from starting", async () => {
  const dials = [];
  const prefs = memPrefs({
    ...LEAK_SAFE,
    "veil.vpn.enabled": true,
    "media.peerconnection.enabled": true,
    "veil.vpn.server": "vpn-use2.infinitumveilvpn.app",
    "veil.vpn.address": "45.67.89.10",
    "veil.vpn.username": "veil",
    "veil.vpn.password": "secret-credential",
  });
  const tor = torDouble();
  const binder = listenLoopback([]);
  const controller = new VeilVpnController({
    prefs, tor,
    listen: spec => binder.listen(spec),
    connect: async spec => { dials.push(spec); throw new Error("no"); },
  });
  try {
    await controller.start();
    assert.equal(controller.lastError, "leak");
    assert.equal(prefs.values["veil.vpn.blocked"], true);
    assert.deepEqual(dials, []);
    assert.equal(tor.current.host, "127.0.0.1");
    assert.equal(String(controller.lastError).includes("secret-credential"), false);
  } finally {
    closeAll(binder.servers);
  }
});

test("UDP associate is refused and does not open a second socket", async () => {
  const dials = [];
  const binder = listenLoopback([]);
  const bridge = await startBridge({
    node: {
      transport: "http-connect",
      host: "127.0.0.1",
      port: 9,
      tls: false,
      username: "veil",
      password: "x",
      connect: async spec => { dials.push(spec); throw new Error("no"); },
    },
    listen: spec => binder.listen(spec),
    connect: async spec => { dials.push(spec); throw new Error("no"); },
  });
  try {
    const socket = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    await reader.exact(2);
    await conn.write(Uint8Array.of(5, 3, 0, 1, 0, 0, 0, 0, 0, 0));
    const reply = await reader.exact(10);
    assert.equal(reply[1], 0x07);
    assert.deepEqual(dials, []);
  } finally {
    bridge.close();
    closeAll(binder.servers);
  }
});

test("Shadowsocks 2022 carries the destination inside the tunnel", async () => {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  const echo = await listenPort(socket => socket.on("data", data => socket.write(data)));
  const seen = [];
  const node = await listenPort(socket => {
    const conn = wrap(socket);
    (async () => {
      const reader = buffered(conn);
      const request = await readClientHandshake(reader, key);
      seen.push(`${request.host}:${request.port}`);
      const upstream = net.connect({ host: "127.0.0.1", port: echo.address().port });
      await once(upstream, "connect");
      const up = wrap(upstream);
      const upReader = buffered(up);
      if (request.early.length) await up.write(request.early);
      let serverSession = null;
      const send = async payload => {
        if (!serverSession) {
          const salt = new Uint8Array(32);
          crypto.getRandomValues(salt);
          const handshake = await encodeServerHandshake({ key, clientSalt: request.salt, serverSalt: salt, payload });
          serverSession = handshake.session;
          await conn.write(handshake.bytes);
        } else {
          await conn.write(await encodeChunk(serverSession, payload));
        }
      };
      await Promise.all([
        (async () => {
          for (;;) {
            let chunk;
            try { chunk = await readChunk(reader, request.session); }
            catch (err) { if (err.code === "eof") return; throw err; }
            await up.write(chunk);
          }
        })(),
        (async () => {
          for (;;) {
            let payload;
            try {
              const first = await upReader.exact(1);
              const rest = upReader.take();
              payload = rest.length ? tunnel.concat(first, rest) : first;
            } catch (err) {
              if (err.code === "eof") return;
              throw err;
            }
            await send(payload);
          }
        })(),
      ]);
    })().catch(() => socket.destroy());
  });
  const dials = [];
  const binder = listenLoopback([]);
  const bridge = await startBridge({
    node: { transport: "shadowsocks-2022", host: "127.0.0.1", port: node.address().port, tls: false, key },
    listen: spec => binder.listen(spec),
    connect: async spec => {
      dials.push(spec);
      const socket = net.connect({ host: spec.host, port: spec.port });
      await once(socket, "connect");
      return wrap(socket);
    },
  });
  try {
    const socket = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    await reader.exact(2);
    const name = text.encode("secret.example");
    const portBytes = new Uint8Array(2);
    new DataView(portBytes.buffer).setUint16(0, echo.address().port);
    await conn.write(tunnel.concat(Uint8Array.of(5, 1, 0, 3, name.length), name, portBytes));
    assert.equal((await reader.exact(10))[1], 0);
    await conn.write(text.encode("veil"));
    assert.equal(new TextDecoder().decode(await reader.exact(4)), "veil");
    assert.deepEqual(seen, [`secret.example:${echo.address().port}`]);
    assert.equal(dials.every(spec => spec.host === "127.0.0.1" && spec.port === node.address().port), true);
  } finally {
    bridge.close();
    closeAll([echo, node, ...binder.servers]);
  }
});

test("in-memory Shadowsocks 2022 round trip keeps the destination and payload", async () => {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);
  const now = () => 1_700_000_000_000;
  const client = await encodeClientHandshake({
    key, salt, host: "guard.example", port: 443, payload: text.encode("early"), padding: 8, now,
  });
  const chunks = [client.bytes];
  const reader = {
    async exact(n) {
      while (chunks.reduce((sum, c) => sum + c.length, 0) < n) throw new VpnError("eof");
      const all = tunnel.concat(...chunks);
      chunks.length = 0;
      chunks.push(all.slice(n));
      return all.slice(0, n);
    },
  };
  const request = await readClientHandshake(reader, key, now);
  assert.equal(request.host, "guard.example");
  assert.equal(request.port, 443);
  assert.equal(new TextDecoder().decode(request.early), "early");
  const serverSalt = new Uint8Array(32);
  crypto.getRandomValues(serverSalt);
  const response = await encodeServerHandshake({ key, clientSalt: salt, serverSalt, payload: text.encode("ok"), now });
  chunks.length = 0;
  chunks.push(response.bytes);
  const opened = await readServerHandshake(reader, key, salt, now);
  assert.equal(new TextDecoder().decode(opened.initial), "ok");
});

test("a credential kept only in memory is dropped on New Identity", async () => {
  const prefs = memPrefs({
    ...LEAK_SAFE,
    "veil.vpn.enabled": true,
    "veil.vpn.server": "127.0.0.1",
    "veil.vpn.port": 9,
  });
  const tor = torDouble();
  const dials = [];
  const binder = listenLoopback([]);
  const controller = new VeilVpnController({
    prefs, tor, allowLoopback: true,
    listen: spec => binder.listen(spec),
    connect: async spec => { dials.push(spec.host); throw new VpnError("tunnel-down"); },
  });
  try {
    await controller.noteCredential({ username: "veil", password: "from-login" });
    assert.equal(controller.lastError, null);
    assert.equal(controller.activated, true);
    await controller.onNewIdentity();
    assert.equal(controller.lastError, "no-credential");
    assert.deepEqual(dials, []);
    assert.equal(prefs.values["veil.vpn.blocked"], true);
  } finally {
    closeAll(binder.servers);
  }
});

test("errors do not contain the credential", () => {
  const secret = "returned-after-login-9f3a";
  assert.throws(() => planEndpoint({
    read: name => ({
      "veil.vpn.server": "not-a-veil-host.example",
      "veil.vpn.username": "veil",
      "veil.vpn.password": secret,
    }[name]),
  }), err => err.code === "host-not-allowed" && !String(err).includes(secret) && !JSON.stringify(err).includes(secret));
});

test("a block flag left over from the last session is cleared when the VPN is off", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.blocked": true });
  const tor = torDouble();
  const controller = new VeilVpnController({ prefs, tor, listen: async () => { throw new Error("no"); }, connect: async () => { throw new Error("no"); } });
  await controller.start();
  assert.equal(prefs.values["veil.vpn.blocked"], false);
  assert.deepEqual(tor.sets, []);
});

test("a block flag left over from the last session is cleared once the tunnel is up", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": true, "veil.vpn.server": "127.0.0.1", "veil.vpn.port": 9,
                           "veil.vpn.blocked": true });
  const tor = torDouble();
  const binder = listenLoopback([]);
  const controller = new VeilVpnController({ prefs, tor, allowLoopback: true, listen: spec => binder.listen(spec),
                                             connect: async () => { throw new VpnError("tunnel-down"); } });
  try {
    controller.start();
    await controller.noteCredential({ username: "veil", password: "from-login" });
    assert.equal(controller.lastError, null);
    assert.equal(prefs.values["veil.vpn.blocked"], false);
  } finally {
    controller.prefs.write("veil.vpn.enabled", false);
    await controller.chain;
    closeAll(binder.servers);
  }
});

test("a directory that never answers fails closed instead of stalling the VPN", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": true, "veil.vpn.directory": PUBLIC_DIRECTORY });
  const tor = torDouble();
  const binder = listenLoopback([]);
  let signal = null;
  const controller = new VeilVpnController({
    prefs, tor, directoryTimeoutMs: 30,
    fetch: (u, init) => { signal = init.signal; return new Promise(() => {}); },
    listen: spec => binder.listen(spec),
    connect: async () => { throw new Error("no"); },
  });
  try {
    await controller.start();
    assert.equal(controller.lastError, "directory-timeout");
    assert.equal(prefs.values["veil.vpn.blocked"], true);
    assert.equal(signal?.aborted, true);
    assert.equal(tor.current.host, "127.0.0.1");             // sealed: Tor points at a dead loopback port
  } finally {
    closeAll(binder.servers);
  }
});

test("Shadowsocks 2022 splits writes larger than one chunk", async () => {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);
  const now = () => 1_700_000_000_000;
  const client = await encodeClientHandshake({ key, salt, host: "big.example", port: 443, now });
  const payload = new Uint8Array(70_000).map((_, i) => i & 0xff);
  await assert.rejects(encodeChunk(client.session, payload), err => err.code === "bad-chunk");
  let buf = tunnel.concat(client.bytes, await tunnel.encodeChunks(client.session, payload));
  const reader = {
    async exact(n) {
      if (buf.length < n) throw new VpnError("eof");
      const out = buf.slice(0, n);
      buf = buf.slice(n);
      return out;
    },
  };
  const request = await readClientHandshake(reader, key, now);
  const first = await readChunk(reader, request.session);
  const second = await readChunk(reader, request.session);
  assert.equal(first.length, 65535);
  assert.equal(second.length, 70_000 - 65535);
  assert.deepEqual(tunnel.concat(first, second), payload);
});

test("closing the bridge ends live tunnel sessions, not just the listener", async () => {
  const proxy = await listenPort(socket => {
    socket.once("data", () => socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
  });
  const binder = listenLoopback([]);
  const connect = async spec => {
    const socket = net.connect({ host: spec.host, port: spec.port });
    await once(socket, "connect");
    return wrap(socket);
  };
  const bridge = await startBridge({
    node: { transport: "http-connect", host: "127.0.0.1", port: proxy.address().port, tls: false,
            username: "veil", password: "x", connect },
    listen: spec => binder.listen(spec),
    connect,
  });
  try {
    const socket = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    await reader.exact(2);
    const name = text.encode("held.example");
    await conn.write(tunnel.concat(Uint8Array.of(5, 1, 0, 3, name.length), name, Uint8Array.of(1, 187)));
    assert.equal((await reader.exact(10))[1], 0);
    assert.ok(bridge.openConnections >= 1);
    const closed = once(socket, "close");
    bridge.close();
    await closed;
    assert.equal(bridge.openConnections, 0);
  } finally {
    bridge.close();
    closeAll([proxy, ...binder.servers]);
  }
});

test("a VPN socket write larger than the output pipe waits for room instead of dropping bytes", async () => {
  // Stand-ins for the XPCOM pieces xpcomConnection uses: an output pipe that
  // takes at most ROOM bytes until the "socket" drains it.
  const WOULD_BLOCK = 0x80470007;
  const ROOM = 1000;
  const received = [];
  let pending = 0;
  let waiter = null;
  const output = {
    writeFrom(src, count) {
      const n = Math.min(count, ROOM - pending);
      if (n <= 0) throw Object.assign(new Error("would block"), { result: WOULD_BLOCK });
      received.push(...src.take(n));
      pending += n;
      return n;
    },
    asyncWait(cb) { waiter = cb; },
  };
  const drain = () => { pending = 0; const cb = waiter; waiter = null; cb?.onOutputStreamReady(output); };
  const saved = { Cc: globalThis.Cc, Ci: globalThis.Ci, Cr: globalThis.Cr, Services: globalThis.Services };
  globalThis.Ci = { nsIAsyncInputStream: "in", nsIAsyncOutputStream: "out", nsIBinaryInputStream: "bin", nsIArrayBufferInputStream: "ab" };
  globalThis.Cr = { NS_BASE_STREAM_WOULD_BLOCK: WOULD_BLOCK, NS_OK: 0 };
  globalThis.Services = { tm: { currentThread: {} } };
  globalThis.Cc = {
    "@mozilla.org/binaryinputstream;1": { createInstance: () => ({ setInputStream() {} }) },
    "@mozilla.org/io/arraybuffer-input-stream;1": { createInstance: () => {
      let data = null, pos = 0;
      return {
        setData(buf, off, len) { data = new Uint8Array(buf, off, len); pos = 0; },
        take(n) { const out = data.subarray(pos, pos + n); pos += n; return out; },
      };
    } },
  };
  try {
    const transport = {
      openInputStream: () => ({ QueryInterface: () => ({ asyncWait() {} }) }),
      openOutputStream: () => ({ QueryInterface: () => output }),
      close() {},
    };
    const conn = vpn.xpcomConnection(transport);
    const first = Uint8Array.from({ length: 2500 }, (_, i) => i % 251);
    const second = Uint8Array.from({ length: 300 }, (_, i) => 255 - (i % 7));
    let firstDone = false, secondDone = false;
    const a = conn.write(first).then(() => { firstDone = true; });
    const b = conn.write(second).then(() => { secondDone = true; });
    first.fill(0);                                    // the caller may reuse its buffer at once
    await new Promise(r => setImmediate(r));
    assert.equal(received.length, ROOM);
    assert.equal(firstDone, false);
    while (!(firstDone && secondDone)) { drain(); await new Promise(r => setImmediate(r)); }
    await Promise.all([a, b]);
    const expected = [...Array.from({ length: 2500 }, (_, i) => i % 251), ...Array.from({ length: 300 }, (_, i) => 255 - (i % 7))];
    assert.deepEqual(received, expected);              // every byte, in order, nothing twice
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("when the node drops a tunnel session, Tor's side is closed at once", async () => {
  // Tor is the bridge's only client and never half-closes: a session whose
  // node side has ended is over, and Tor must see that now (not only when it
  // next writes) so it can build a new circuit.
  let upstreamSocket = null;
  const proxy = await listenPort(socket => {
    upstreamSocket = socket;
    socket.once("data", () => socket.write("HTTP/1.1 200 Connection Established\r\n\r\n"));
  });
  const binder = listenLoopback([]);
  const connect = async spec => {
    const socket = net.connect({ host: spec.host, port: spec.port });
    await once(socket, "connect");
    return wrap(socket);
  };
  const bridge = await startBridge({
    node: { transport: "http-connect", host: "127.0.0.1", port: proxy.address().port, tls: false,
            username: "veil", password: "x", connect },
    listen: spec => binder.listen(spec),
    connect,
  });
  try {
    const socket = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    await reader.exact(2);
    const name = text.encode("guard.example");
    await conn.write(tunnel.concat(Uint8Array.of(5, 1, 0, 3, name.length), name, Uint8Array.of(1, 187)));
    assert.equal((await reader.exact(10))[1], 0);
    const closed = once(socket, "close");
    upstreamSocket.end();
    const timeout = new Promise((_, reject) => setTimeout(() => reject(new Error("client side left open")), 2000).unref());
    await Promise.race([closed, timeout]);
    await new Promise(r => setImmediate(r));
    assert.equal(bridge.openConnections, 0);
  } finally {
    bridge.close();
    closeAll([proxy, ...binder.servers]);
  }
});

test("a VPN socket stops reading at the high-water mark, resumes when read, and notices the end", async () => {
  const WOULD_BLOCK = 0x80470007;
  const incoming = [];                      // chunks the "network" has delivered
  let closed = false;
  let armed = 0;
  let callback = null;
  const input = {
    available() { return incoming.length ? incoming[0].length : 0; },
    asyncWait(cb) { armed += 1; callback = cb; },
  };
  const binary = {
    setInputStream() {},
    readByteArray(n) {
      if (!incoming.length) {
        if (closed) throw Object.assign(new Error("short read"), { result: 0x80004005 });
        throw Object.assign(new Error("would block"), { result: WOULD_BLOCK });
      }
      const chunk = incoming.shift();
      assert.equal(n, chunk.length);
      return [...chunk];
    },
  };
  const fire = () => { const cb = callback; callback = null; cb.onInputStreamReady(input); };
  const saved = { Cc: globalThis.Cc, Ci: globalThis.Ci, Cr: globalThis.Cr, Services: globalThis.Services };
  globalThis.Ci = { nsIAsyncInputStream: "in", nsIAsyncOutputStream: "out", nsIBinaryInputStream: "bin" };
  globalThis.Cr = { NS_BASE_STREAM_WOULD_BLOCK: WOULD_BLOCK, NS_OK: 0 };
  globalThis.Services = { tm: { currentThread: {} } };
  globalThis.Cc = { "@mozilla.org/binaryinputstream;1": { createInstance: () => binary } };
  try {
    const conn = vpn.xpcomConnection({
      openInputStream: () => ({ QueryInterface: () => input }),
      openOutputStream: () => ({ QueryInterface: () => ({}) }),
      close() {},
    });
    assert.equal(armed, 1);
    const chunk = new Uint8Array(64 * 1024).fill(7);
    const perMark = vpn.READ_HIGH_WATER / chunk.length;
    for (let i = 0; i < perMark; i++) { incoming.push(chunk); fire(); }
    assert.equal(callback, null, "reading must pause at the high-water mark");
    assert.equal(armed, perMark);
    const got = await conn.readSome();
    assert.equal(got.length, vpn.READ_HIGH_WATER);
    assert.ok(callback, "taking the data resumes reading");
    incoming.push(Uint8Array.of(1, 2, 3)); fire();
    assert.deepEqual([...await conn.readSome()], [1, 2, 3]);
    fire();                                           // ready, nothing yet: wait again, no end
    assert.ok(callback);
    closed = true; fire();                            // ready with nothing available at the end
    assert.equal(await conn.readSome(), null);
    assert.equal(callback, null, "a closed socket is not polled again");
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("an endless server list is refused while it downloads, and the VPN fails closed", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": true, "veil.vpn.directory": PUBLIC_DIRECTORY });
  const tor = torDouble();
  const binder = listenLoopback([]);
  let sent = 0, cancelled = false;
  const endless = new ReadableStream({
    pull(c) { sent += 65_536; c.enqueue(new Uint8Array(65_536).fill(0x20)); },
    cancel() { cancelled = true; },
  });
  const controller = new VeilVpnController({
    prefs, tor, directoryTimeoutMs: 5_000,
    fetch: async () => new Response(endless, { status: 200 }),
    listen: spec => binder.listen(spec),
    connect: async () => { throw new Error("no"); },
  });
  try {
    await controller.start();
    assert.equal(controller.lastError, "directory");
    assert.equal(prefs.values["veil.vpn.blocked"], true);
    assert.ok(cancelled, "the download is stopped");
    assert.ok(sent < 2_000_000, `read ${sent} bytes`);
    assert.equal(tor.current.host, "127.0.0.1");
  } finally {
    closeAll(binder.servers);
  }
});

test("a server list that declares an oversized length is refused before reading it", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": true, "veil.vpn.directory": PUBLIC_DIRECTORY });
  const tor = torDouble();
  const binder = listenLoopback([]);
  let read = false;
  const controller = new VeilVpnController({
    prefs, tor, directoryTimeoutMs: 5_000,
    fetch: async () => ({ ok: true, headers: new Headers({ "content-length": "50000000" }),
                          body: null, text: async () => { read = true; return "{}"; } }),
    listen: spec => binder.listen(spec),
    connect: async () => { throw new Error("no"); },
  });
  try {
    await controller.start();
    assert.equal(controller.lastError, "directory");
    assert.equal(read, false);
  } finally {
    closeAll(binder.servers);
  }
});

test("only public unicast IPv4 addresses count as a VPN node's address", () => {
  for (const ip of ["185.220.101.4", "8.8.8.8", "198.17.255.255", "198.20.0.1", "203.0.114.1", "192.0.1.1"]) {
    assert.equal(vpn.isPublicIpv4(ip), true, ip);
  }
  for (const ip of ["10.0.0.1", "127.0.0.1", "172.16.0.1", "192.168.1.1", "169.254.1.1", "100.64.0.1", "0.1.2.3",
                    "224.0.0.1", "255.255.255.255", "192.0.0.8", "192.0.2.10", "198.18.0.1", "198.19.255.254",
                    "198.51.100.7", "203.0.113.9", "not-an-ip"]) {
    assert.equal(vpn.isPublicIpv4(ip), false, ip);
  }
});

test("a cut-short or empty SOCKS address from the wire is bad-destination, never a RangeError", () => {
  const bad = [
    Uint8Array.of(3),                 // domain type with no length byte
    Uint8Array.of(3, 0, 0, 80),       // empty name
    Uint8Array.of(3, 3, 0x61, 0x62),  // name and port cut short
    Uint8Array.of(1, 1, 2, 3, 4, 0, 0), // port 0
  ];
  for (const bytes of bad) {
    assert.throws(() => tunnel.decodeSocksAddr(bytes), e => e instanceof tunnel.VpnError && e.code === "bad-destination",
                  `bytes ${[...bytes]}`);
  }
  const ok = tunnel.decodeSocksAddr(tunnel.encodeSocksAddr("example.com", 443));
  assert.deepEqual(ok, { host: "example.com", port: 443, length: 1 + 1 + 11 + 2 });
});

test("an HTTP CONNECT reply whose header ends exactly at the 8 KiB limit is accepted; one byte more is refused", async () => {
  const replyOf = size => {
    const head = "HTTP/1.1 200 Connection established\r\nX-Pad: ";
    const pad = "a".repeat(size - head.length - 4);
    return new TextEncoder().encode(head + pad + "\r\n\r\n");
  };
  const readerOf = bytes => {
    let sent = false;
    return tunnel.buffered({ readSome: async () => (sent ? null : (sent = true, bytes)) });
  };
  assert.equal(replyOf(8192).length, 8192);
  await tunnel.readHttpConnect(readerOf(replyOf(8192)));
  await assert.rejects(tunnel.readHttpConnect(readerOf(replyOf(8193))), e => e.code === "proxy-rejected");
});

test("a node connection that completes after the bridge closed is closed unused (nothing reaches the node after New Identity)", async () => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const upstream = { writes: [], closed: false,
    async readSome() { await gate; return null; },
    async write(bytes) { this.writes.push(bytes); },
    close() { this.closed = true; } };
  let connecting;
  const connected = new Promise(resolve => { connecting = resolve; });
  const connect = async () => { connecting(); await gate; return upstream; };
  const binder = listenLoopback([]);
  const bridge = await startBridge({
    node: { transport: "http-connect", host: "127.0.0.1", port: 9, tls: false, username: "veil", password: "x" },
    listen: spec => binder.listen(spec),
    connect,
  });
  try {
    const socket = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(socket, "connect");
    const conn = wrap(socket);
    const reader = buffered(conn);
    await conn.write(Uint8Array.of(5, 1, 0));
    await reader.exact(2);
    const name = text.encode("after.example");
    await conn.write(tunnel.concat(Uint8Array.of(5, 1, 0, 3, name.length), name, Uint8Array.of(1, 187)));
    await connected;                                  // the bridge is dialing the node
    bridge.close();                                   // New Identity
    release();
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(upstream.writes.length, 0);
    assert.equal(upstream.closed, true);
    assert.equal(bridge.openConnections, 0);
  } finally {
    bridge.close();
    closeAll(binder.servers);
  }
});

test("the directory row the tunnel can dial wins over one listed first without an address", () => {
  const key = Buffer.alloc(32, 7).toString("base64");
  const read = name => ({ "veil.vpn.password": key, "veil.vpn.username": "veil" }[name]);
  // The first (preferred-transport) row has no address; the second one is usable.
  const directory = parseServerList({
    servers: [
      { host: "vpn-fra1.infinitumveilvpn.app", modes: ["shadowsocks-2022"] },
      { host: "vpn-use2.infinitumveilvpn.app", address: "45.67.89.10", modes: ["proxy"] },
    ],
  });
  const plan = planEndpoint({ read, directory });
  assert.equal(plan.transport, "http-connect");
  assert.equal(plan.host, "45.67.89.10");
  // A private address is not dialable either; the public row is taken.
  const mixed = parseServerList({
    servers: [
      { host: "vpn-fra1.infinitumveilvpn.app", address: "10.0.0.5", modes: ["shadowsocks-2022"] },
      { host: "vpn-use2.infinitumveilvpn.app", address: "45.67.89.11", modes: ["shadowsocks-2022"] },
    ],
  });
  assert.equal(planEndpoint({ read, directory: mixed }).host, "45.67.89.11");
  // A pinned transport still wins; with no usable row of it the error stays need-address.
  assert.throws(() => planEndpoint({
    read: name => ({ "veil.vpn.transport": "shadowsocks-2022", "veil.vpn.password": key }[name]),
    directory,
  }), err => err.code === "need-address");
  // No usable row at all: the same error as before.
  const none = parseServerList({ servers: [{ host: "vpn-fra1.infinitumveilvpn.app", modes: ["shadowsocks-2022"] }] });
  assert.throws(() => planEndpoint({ read, directory: none }), err => err.code === "need-address");
});

test("a Shadowsocks 2022 reply that echoes another salt, is out of time, or was altered is refused", async () => {
  const key = new Uint8Array(32);
  crypto.getRandomValues(key);
  const salt = new Uint8Array(32);
  crypto.getRandomValues(salt);
  const serverSalt = new Uint8Array(32);
  crypto.getRandomValues(serverSalt);
  const now = () => 1_700_000_000_000;
  const readerOf = bytes => {
    let buf = bytes;
    return {
      async exact(n) {
        if (buf.length < n) throw new VpnError("eof");
        const out = buf.slice(0, n);
        buf = buf.slice(n);
        return out;
      },
    };
  };
  const reply = async (opts = {}) => (await encodeServerHandshake({
    key, clientSalt: salt, serverSalt, payload: text.encode("ok"), now, ...opts,
  })).bytes;

  // Another session's salt echoed back: a replayed or misrouted reply.
  const otherSalt = salt.slice();
  otherSalt[0] ^= 1;
  await assert.rejects(readServerHandshake(readerOf(await reply({ clientSalt: otherSalt })), key, salt, now),
    err => err.code === "bad-header");
  // A reply stamped more than 30 seconds away from the local clock.
  await assert.rejects(readServerHandshake(readerOf(await reply({ now: () => now() - 31_000 })), key, salt, now),
    err => err.code === "bad-timestamp");
  await assert.rejects(readServerHandshake(readerOf(await reply({ now: () => now() + 31_000 })), key, salt, now),
    err => err.code === "bad-timestamp");
  // One flipped bit anywhere after the salt fails authentication.
  const altered = await reply();
  altered[40] ^= 1;
  await assert.rejects(readServerHandshake(readerOf(altered), key, salt, now), err => err.code === "auth");
  // The wrong key cannot open it either.
  const wrongKey = key.slice();
  wrongKey[0] ^= 1;
  await assert.rejects(readServerHandshake(readerOf(await reply()), wrongKey, salt, now), err => err.code === "auth");
  // Within the window it opens.
  const opened = await readServerHandshake(readerOf(await reply({ now: () => now() - 29_000 })), key, salt, now);
  assert.equal(new TextDecoder().decode(opened.initial), "ok");
});

test("a Shadowsocks 2022 request out of time, or with neither padding nor payload, is refused by the reader", async () => {
  const key = new Uint8Array(16);
  crypto.getRandomValues(key);
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const now = () => 1_700_000_000_000;
  const readerOf = bytes => {
    let buf = bytes;
    return {
      async exact(n) {
        if (buf.length < n) throw new VpnError("eof");
        const out = buf.slice(0, n);
        buf = buf.slice(n);
        return out;
      },
    };
  };
  const stale = await encodeClientHandshake({ key, salt, host: "guard.example", port: 443, now: () => now() - 60_000 });
  await assert.rejects(readClientHandshake(readerOf(stale.bytes), key, now), err => err.code === "bad-timestamp");
  const bare = await encodeClientHandshake({ key, salt, host: "guard.example", port: 443, padding: 0, now });
  await assert.rejects(readClientHandshake(readerOf(bare.bytes), key, now), err => err.code === "bad-padding");
  await assert.rejects(encodeClientHandshake({ key, salt, host: "guard.example", port: 443, padding: 901, now }),
    err => err.code === "bad-padding");
  // The default padding is never zero when there is no payload.
  for (let i = 0; i < 50; i++) {
    const ok = await encodeClientHandshake({ key, salt, host: "guard.example", port: 443, now });
    const req = await readClientHandshake(readerOf(ok.bytes), key, now);
    assert.equal(req.host, "guard.example");
  }
});

test("an HTTP CONNECT reply with a megabyte behind it is read quickly, and the bytes after it are kept", async () => {
  // The reply is read a byte at a time; each read used to copy everything
  // buffered behind it (8 KB of header x 1 MB = gigabytes copied, ~10 s).
  const body = new Uint8Array(1 << 20).map((_, i) => i & 0xff);
  const head = new TextEncoder().encode("HTTP/1.1 200 Connection established\r\nX: " + "a".repeat(8000) + "\r\n\r\n");
  const all = tunnel.concat(head, body);
  let sent = false;
  const reader = buffered({ async readSome() { if (sent) return null; sent = true; return all; } });
  const started = Date.now();
  await tunnel.readHttpConnect(reader);
  assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`);
  assert.deepEqual(reader.take(), body);
});

test("Tor's own proxy setting survives a session that ended with the VPN's proxy still in place", async () => {
  // Session 1: the tunnel comes up over the user's own upstream proxy setting.
  const original = { host: "198.51.100.20", port: 3128, type: 2, username: "", password: "" };
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": true, "veil.vpn.server": "127.0.0.1", "veil.vpn.port": 9 });
  const tor = torDouble();
  tor.current = original;
  const binder = listenLoopback([]);
  const first = new VeilVpnController({ prefs, tor, allowLoopback: true, listen: spec => binder.listen(spec),
                                        connect: async () => { throw new VpnError("tunnel-down"); } });
  try {
    first.start();
    await first.noteCredential({ username: "veil", password: "from-login" });
    assert.equal(first.activated, true);
    assert.equal(tor.current.host, "127.0.0.1");
    assert.deepEqual(vpn.decodeSavedTor(prefs.values["veil.vpn.saved_proxy"]), original);
  } finally {
    closeAll(binder.servers);
  }
  // The browser is killed here: TorSettings still holds the VPN's dead port.
  // Session 2, VPN turned off: Tor gets the user's setting back, not that port.
  prefs.values["veil.vpn.enabled"] = false;
  const second = new VeilVpnController({ prefs, tor, listen: async () => { throw new Error("no"); },
                                         connect: async () => { throw new Error("no"); } });
  await second.start();
  assert.deepEqual(tor.current, original);
  assert.equal(prefs.values["veil.vpn.saved_proxy"], "");
  // Session 3: nothing left to restore, nothing written.
  const writes = prefs.writes.length;
  const third = new VeilVpnController({ prefs, tor, listen: async () => { throw new Error("no"); },
                                        connect: async () => { throw new Error("no"); } });
  await third.start();
  assert.equal(prefs.writes.length, writes);
  assert.deepEqual(tor.current, original);
});

test("a saved Tor proxy pref that is damaged is ignored", () => {
  for (const bad of [undefined, "", "{", "[]", "1", "null", '{"host":"h","port":80}', '{"proxy":1}',
                     '{"proxy":{"host":"","port":1}}', '{"proxy":{"host":"a","port":0}}', '{"proxy":{"host":"a","port":"80"}}']) {
    assert.equal(vpn.decodeSavedTor(bad), undefined, String(bad));
  }
  assert.equal(vpn.decodeSavedTor('{"proxy":null}'), null);
  assert.deepEqual(vpn.decodeSavedTor('{"proxy":{"host":"h","port":80}}'), { host: "h", port: 80, type: 1, username: "", password: "" });
});

// A controller whose node is never dialed: bringing the bridge up only listens.
function idleController(prefs, tor, extra = {}) {
  let port = 40000;
  return new VeilVpnController({
    prefs, tor,
    listen: async () => ({ port: ++port, close() {} }),
    connect: async () => { throw new Error("not dialed"); },
    ...extra,
  });
}

const MANUAL_NODE = {
  "veil.vpn.enabled": true,
  "veil.vpn.server": "vpn-use2.infinitumveilvpn.app",
  "veil.vpn.address": "45.67.89.10",
  "veil.vpn.username": "veil",
  "veil.vpn.password": "secret",
};

test("turning the VPN off after a restart restores the user's own proxy, not VEIL's old bridge", async () => {
  const own = { host: "10.1.1.1", port: 1080, type: 1, username: "", password: "" };
  const prefs = memPrefs({ ...LEAK_SAFE, ...MANUAL_NODE });
  const tor = torDouble();
  tor.current = own;
  await idleController(prefs, tor).start();
  assert.equal(tor.current.host, "127.0.0.1");
  // Restart: Tor's setting and the prefs persist, the controller does not.
  const second = idleController(prefs, tor);
  await second.start();
  prefs.set("veil.vpn.enabled", false);
  await second.chain;
  assert.deepEqual(tor.current, own);
  assert.equal(prefs.values["veil.vpn.saved_proxy"], "");
});

test("a restart with the VPN already turned off restores the saved proxy too", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, ...MANUAL_NODE });
  const tor = torDouble();
  await idleController(prefs, tor).start();
  prefs.values["veil.vpn.enabled"] = false;
  await idleController(prefs, tor).start();
  assert.equal(tor.current, null);          // there was no proxy before the VPN
});

test("when the server list can't be fetched, the one that worked last time brings the tunnel up", async () => {
  const servers = { servers: [{ id: "use2-1", address: "45.67.89.10", modes: ["proxy"] }] };
  const prefs = memPrefs({ ...LEAK_SAFE, "veil.vpn.enabled": true, "veil.vpn.directory": PUBLIC_DIRECTORY,
                           "veil.vpn.username": "veil", "veil.vpn.password": "secret" });
  const tor = torDouble();
  const first = idleController(prefs, tor, { fetch: async () => new Response(JSON.stringify(servers)) });
  await first.start();
  assert.equal(first.lastError, null);
  const offline = async () => { throw new Error("offline"); };
  const second = idleController(prefs, tor, { fetch: offline });
  await second.start();
  assert.equal(second.lastError, null);
  assert.notEqual(prefs.values["veil.vpn.blocked"], true);
  // A list saved for another directory address is not used.
  prefs.values["veil.vpn.directory"] = "https://other.infinitumveilvpn.app/v1/servers";
  const third = idleController(prefs, tor, { fetch: offline });
  await third.start();
  assert.equal(third.lastError, "directory");
});

test("putting a leak setting right brings the VPN back without a restart", async () => {
  const prefs = memPrefs({ ...LEAK_SAFE, ...MANUAL_NODE, "network.dns.disablePrefetch": false });
  const controller = idleController(prefs, torDouble());
  await controller.start();
  assert.equal(controller.lastError, "leak");
  prefs.set("network.dns.disablePrefetch", true);
  await controller.chain;
  assert.equal(controller.lastError, null);
  assert.equal(prefs.values["veil.vpn.blocked"], false);
  prefs.set("media.peerconnection.enabled", true);
  await controller.chain;
  assert.equal(controller.lastError, "leak");
});

test("a directory transport object keeps its own method; an unpublished one leaves the user's", () => {
  const row = transports => parseServerList({ servers: [{ host: "vpn-use2.infinitumveilvpn.app", address: "45.67.89.10", transports }] });
  const published = row([{ protocol: "shadowsocks-2022", method: "2022-blake3-aes-128-gcm", port: 16080 }]);
  assert.equal(published[0].method, "2022-blake3-aes-128-gcm");
  assert.equal(row([{ mode: "shadowsocks-2022", method: "2022-blake3-aes-128-gcm" }])[0].method, "2022-blake3-aes-128-gcm");
  const key = Buffer.alloc(16, 3).toString("base64");
  const plan = planEndpoint({
    read: name => ({ "veil.vpn.password": key, "veil.vpn.method": "2022-blake3-aes-128-gcm" }[name]),
    directory: row(["shadowsocks-2022"]),
  });
  assert.equal(plan.method, "2022-blake3-aes-128-gcm");
});

test("a TLS node dial connects to the published address and checks the certificate by name, with no DNS", async () => {
  let sink = null;
  const dials = [];
  const transport = {
    setEventSink(s) { sink = s; },
    openInputStream() {
      queueMicrotask(() => sink.onTransportStatus(null, "connected"));
      return { QueryInterface: () => ({ asyncWait() {} }) };
    },
    openOutputStream() { return { QueryInterface: () => ({}) }; },
    close() {},
  };
  const saved = { Cc: globalThis.Cc, Ci: globalThis.Ci, Cr: globalThis.Cr, Services: globalThis.Services };
  globalThis.Ci = { nsISocketTransport: { STATUS_CONNECTED_TO: "connected" }, nsITimer: { TYPE_ONE_SHOT: 0 } };
  globalThis.Cr = { NS_OK: 0, NS_ERROR_ABORT: 1 };
  globalThis.Services = { tm: { currentThread: {} } };
  globalThis.Cc = {
    "@mozilla.org/network/socket-transport-service;1": { getService: () => ({
      QueryInterface: () => ({ createRoutedTransport: (...args) => { dials.push(args); return transport; } }),
    }) },
    "@mozilla.org/binaryinputstream;1": { createInstance: () => ({ setInputStream() {} }) },
    "@mozilla.org/timer;1": { createInstance: () => ({ initWithCallback() {}, cancel() {} }) },
  };
  try {
    const conn = await vpn.firefoxConnect({ host: "45.67.89.10", port: 443, tls: true, servername: "vpn.example.test" });
    assert.deepEqual(dials, [[["ssl"], "vpn.example.test", 443, "45.67.89.10", 443, null, null]]);
    conn.close();
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("a node dial opens the streams before waiting, or Gecko never starts connecting", async () => {
  let sink = null;
  const opened = [];
  const connected = () => queueMicrotask(() => sink.onTransportStatus(null, "connected"));
  const transport = {
    setEventSink(s) { sink = s; },
    openInputStream() { opened.push("in"); connected(); return { QueryInterface: () => ({ asyncWait() {} }) }; },
    openOutputStream() { opened.push("out"); return { QueryInterface: () => ({}) }; },
    close() {},
  };
  const saved = { Cc: globalThis.Cc, Ci: globalThis.Ci, Cr: globalThis.Cr, Services: globalThis.Services };
  globalThis.Ci = { nsISocketTransport: { STATUS_CONNECTED_TO: "connected" }, nsITimer: { TYPE_ONE_SHOT: 0 } };
  globalThis.Cr = { NS_OK: 0, NS_ERROR_ABORT: 1 };
  globalThis.Services = { tm: { currentThread: {} } };
  let timeout = null;
  globalThis.Cc = {
    "@mozilla.org/network/socket-transport-service;1": { getService: () => ({ createTransport: () => transport }) },
    "@mozilla.org/binaryinputstream;1": { createInstance: () => ({ setInputStream() {} }) },
    // The timeout fires on the next turn unless the connection came first.
    "@mozilla.org/timer;1": { createInstance: () => ({
      initWithCallback(fn) { timeout = setTimeout(fn, 50); },
      cancel() { clearTimeout(timeout); },
    }) },
  };
  try {
    const conn = await vpn.firefoxConnect({ host: "45.67.89.10", port: 16080, tls: false });
    assert.deepEqual(opened, ["in", "out"]);
    conn.close();
  } finally {
    Object.assign(globalThis, saved);
  }
});

test("a leak setting broken again while a retry waits on the server list keeps VEIL offline", async () => {
  const prefs = memPrefs({
    ...LEAK_SAFE, ...MANUAL_NODE, "media.peerconnection.enabled": true,
    "veil.vpn.directory": PUBLIC_DIRECTORY,
  });
  const requests = [];
  let fail;
  const controller = idleController(prefs, torDouble(), {
    fetch: (url, init) => { requests.push(init); return new Promise((_, reject) => { fail = reject; }); },
    directoryTimeoutMs: 100,
  });
  await controller.start();
  assert.equal(controller.lastError, "leak");
  prefs.write("media.peerconnection.enabled", false);          // fixed: a retry starts
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(fail, "the retry is waiting on the server list");
  prefs.write("media.peerconnection.enabled", true);           // and broken again meanwhile
  fail(new Error("offline"));
  await controller.chain;
  assert.equal(controller.lastError, "leak");
  assert.equal(prefs.values["veil.vpn.blocked"], true);
  assert.equal(controller.bridge, null);
  assert.equal(requests[0].credentials, "omit");
  assert.equal(requests[0].cache, "no-store");
});

test("dropping a bridge's sessions closes them and leaves it listening", async () => {
  const binder = listenLoopback([]);
  const bridge = await startBridge({
    node: { transport: "http-connect", host: "127.0.0.1", port: 9, tls: false, username: "veil", password: "x" },
    listen: spec => binder.listen(spec),
    connect: async () => { throw new Error("not dialed"); },
  });
  try {
    const first = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(first, "connect");
    await new Promise(resolve => setTimeout(resolve, 20));
    assert.equal(bridge.openConnections, 1);
    const ended = once(first, "close");
    first.resume();
    bridge.dropSessions();
    await ended;
    assert.equal(bridge.openConnections, 0);
    const second = net.connect({ host: "127.0.0.1", port: bridge.port });
    await once(second, "connect");
    second.destroy();
  } finally {
    bridge.close();
    closeAll(binder.servers);
  }
});
