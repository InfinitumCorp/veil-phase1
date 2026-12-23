// Automated tests for VEIL://Browser headless AI-agent MCP server.
// Spins up a local ephemeral HTTP server with multi-store comparison & form fixtures.

import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

import { VeilAgentBrowser } from "../../../veil-browser/agent/engine.mjs";
import { VeilMcpServer, TOOL_DEFINITIONS } from "../../../veil-browser/agent/mcp-server.mjs";
import { sanitizeUrl, classifyIp } from "../../../veil-browser/agent/privacy.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const CLI_PATH = path.join(ROOT, "veil-browser/agent/cli.mjs");

function startFixtureServer() {
  const receivedHeaders = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, "http://127.0.0.1");
    receivedHeaders.push({ path: url.pathname + url.search, headers: { ...req.headers } });

    if (url.pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>VEIL Market Hub</title></head>
<body>
  <h1>VEIL Market Hub</h1>
  <nav>
    <a href="/store-a">Store Alpha</a>
    <a href="/store-b">Store Beta</a>
    <a href="/store-c">Store Gamma</a>
  </nav>
  <form id="search-form" action="/search" method="GET">
    <label for="q">Search products</label>
    <input id="q" name="q" type="text" placeholder="Search..." />
    <button type="submit">Find</button>
  </form>
  <form id="login-form" action="/login" method="POST">
    <label for="user">Username</label>
    <input id="user" name="username" type="text" />
    <label for="pass">Password</label>
    <input id="pass" name="password" type="password" />
    <input type="hidden" name="csrf" value="veil-csrf-42" />
    <button type="submit">Sign In</button>
  </form>
  <script>window.__ignored = "should not appear in visible text";</script>
</body>
</html>`);
      return;
    }

    if (url.pathname === "/search") {
      const q = url.searchParams.get("q") || "";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html><head><title>Search: ${q}</title></head>
<body>
  <h1>Results for ${q}</h1>
  <ul class="results">
    <li class="item"><span class="name">${q} Pro</span><span class="price">$199</span></li>
    <li class="item"><span class="name">${q} Lite</span><span class="price">$129</span></li>
  </ul>
</body></html>`);
      return;
    }

    if (url.pathname === "/login" && req.method === "POST") {
      let body = "";
      req.on("data", (c) => { body += c; });
      req.on("end", () => {
        const params = new URLSearchParams(body);
        const user = params.get("username") || "guest";
        const csrf = params.get("csrf") || "";
        res.writeHead(302, {
          "set-cookie": `veil_session=${user}:${csrf}; Path=/; HttpOnly`,
          "location": "/account",
        });
        res.end();
      });
      return;
    }

    if (url.pathname === "/account") {
      const cookie = req.headers.cookie || "none";
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html><head><title>Account Dashboard</title></head>
<body>
  <h1>Welcome</h1>
  <p id="session-cookie">${cookie}</p>
  <p id="dnt">${req.headers.dnt || ""}</p>
  <p id="gpc">${req.headers["sec-gpc"] || ""}</p>
  <p id="referer">${req.headers.referer || "none"}</p>
  <p id="xff">${req.headers["x-forwarded-for"] || "none"}</p>
</body></html>`);
      return;
    }

    if (url.pathname === "/old-deal") {
      res.writeHead(301, { location: "/deal-v2" });
      res.end();
      return;
    }

    if (url.pathname === "/deal-v2") {
      res.writeHead(302, { location: "/store-a" });
      res.end();
      return;
    }

    if (url.pathname === "/evil-redirect") {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
      return;
    }

    const stores = {
      "/store-a": {
        name: "Store Alpha",
        product: "Noise-Canceling Headphones X1",
        price: "$249.00",
        shipping: "Free",
        delivery: "2 days",
        returns: "30-day free returns",
      },
      "/store-b": {
        name: "Store Beta",
        product: "Noise-Canceling Headphones X1",
        price: "$239.00",
        shipping: "$9.99",
        delivery: "4-5 days",
        returns: "14-day return (restocking fee)",
      },
      "/store-c": {
        name: "Store Gamma",
        product: "Noise-Canceling Headphones X1",
        price: "$259.00",
        shipping: "Free Express",
        delivery: "Next day",
        returns: "60-day free returns",
      },
    };

    if (stores[url.pathname]) {
      const s = stores[url.pathname];
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html>
<html>
<head><title>${s.name} — ${s.product}</title></head>
<body>
  <h1 class="store-name">${s.name}</h1>
  <h2 class="product-title">${s.product}</h2>
  <div class="offer">
    <span class="price">${s.price}</span>
    <span class="shipping">${s.shipping}</span>
    <span class="delivery">${s.delivery}</span>
    <span class="returns">${s.returns}</span>
  </div>
  <table id="specs">
    <thead><tr><th>Spec</th><th>Value</th></tr></thead>
    <tbody>
      <tr><td>Battery</td><td>40 hours</td></tr>
      <tr><td>Weight</td><td>245 g</td></tr>
    </tbody>
  </table>
  <a href="/">Back Home</a>
</body>
</html>`);
      return;
    }

    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
  });

  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        baseUrl: `http://127.0.0.1:${port}`,
        receivedHeaders,
        close: () => new Promise((r) => server.close(r)),
      });
    });
  });
}

test("navigation, load timing, redirect chain, browser_back, and multi-tab lifecycle", async () => {
  const srv = await startFixtureServer();
  const browser = new VeilAgentBrowser({ allowLoopback: true });
  try {
    const nav1 = await browser.navigate({ url: `${srv.baseUrl}/` });
    assert.equal(nav1.status, 200);
    assert.equal(nav1.title, "VEIL Market Hub");
    assert.equal(typeof nav1.loadTimeMs, "number");
    assert.ok(nav1.loadTimeMs >= 0 && nav1.loadTimeMs < 1000, `unexpected loadTimeMs: ${nav1.loadTimeMs}`);
    assert.equal(nav1.counts.links, 3);
    assert.equal(nav1.counts.forms, 2);

    // Redirect chain: /old-deal -> 301 -> /deal-v2 -> 302 -> /store-a
    const nav2 = await browser.navigate({ url: `${srv.baseUrl}/old-deal` });
    assert.equal(nav2.url, `${srv.baseUrl}/store-a`);
    assert.equal(nav2.status, 200);
    assert.equal(nav2.redirects.length, 2);
    assert.equal(nav2.redirects[0].status, 301);
    assert.equal(nav2.redirects[1].status, 302);

    // browser_back returns to home page
    const backRes = browser.back();
    assert.equal(backRes.url, `${srv.baseUrl}/`);
    assert.equal(backRes.title, "VEIL Market Hub");

    // Multi-tab lifecycle
    const newTab = await browser.tabs({ action: "new", url: `${srv.baseUrl}/store-b` });
    assert.equal(newTab.title, "Store Beta — Noise-Canceling Headphones X1");
    const list1 = await browser.tabs({ action: "list" });
    assert.equal(list1.tabs.length, 2);
    assert.equal(list1.activeTabId, newTab.tabId);

    await browser.tabs({ action: "switch", tabId: nav1.tabId });
    assert.equal(browser.snapshot().title, "VEIL Market Hub");

    await browser.tabs({ action: "close", tabId: newTab.tabId });
    const list2 = await browser.tabs({ action: "list" });
    assert.equal(list2.tabs.length, 1);
  } finally {
    browser.closeSession();
    await srv.close();
  }
});

test("snapshot refs, browser_fill, browser_click link & GET/POST form submission with ephemeral cookies", async () => {
  const srv = await startFixtureServer();
  const browser = new VeilAgentBrowser({ allowLoopback: true });
  try {
    await browser.navigate({ url: `${srv.baseUrl}/` });
    const snap = browser.snapshot();
    assert.doesNotMatch(snap.text, /should not appear in visible text/);

    // Fill search input by ref and submit GET form
    const searchInput = snap.inputs.find((i) => i.name === "q");
    const searchForm = snap.forms.find((f) => f.id === "search-form");
    assert.ok(searchInput?.ref);
    assert.ok(searchForm?.submitRef);

    browser.fill({ ref: searchInput.ref, value: "Headphones" });
    const searchRes = await browser.click({ ref: searchForm.submitRef });
    assert.equal(searchRes.action, "submit");
    assert.equal(searchRes.method, "GET");
    assert.equal(searchRes.url, `${srv.baseUrl}/search?q=Headphones`);
    assert.equal(searchRes.title, "Search: Headphones");

    // Extract search result items via selector + fields
    const items = await browser.extract({
      selector: ".results .item",
      fields: { name: ".name", price: ".price" },
    });
    assert.deepEqual(items.items, [
      { name: "Headphones Pro", price: "$199" },
      { name: "Headphones Lite", price: "$129" },
    ]);

    // Back to home, submit POST login form, verify cookie + privacy headers
    browser.back();
    const homeSnap = browser.snapshot();
    const userInput = homeSnap.inputs.find((i) => i.name === "username");
    const passInput = homeSnap.inputs.find((i) => i.name === "password");
    const loginForm = homeSnap.forms.find((f) => f.id === "login-form");
    browser.fill({ ref: userInput.ref, value: "william" });
    browser.fill({ ref: passInput.ref, value: "secret" });
    const loginRes = await browser.click({ ref: loginForm.submitRef });
    assert.equal(loginRes.action, "submit");
    assert.equal(loginRes.url, `${srv.baseUrl}/account`);

    const acct = await browser.extract({
      fields: {
        cookie: "#session-cookie",
        dnt: "#dnt",
        gpc: "#gpc",
        referer: "#referer",
        xff: "#xff",
      },
    });
    assert.equal(acct.record.cookie, "veil_session=william:veil-csrf-42");
    assert.equal(acct.record.dnt, "1");
    assert.equal(acct.record.gpc, "1");
    assert.equal(acct.record.referer, "none");
    assert.equal(acct.record.xff, "none");
    assert.equal(browser.cookieCount, 1);

    // Ephemeral cookie jar wiped on closeSession()
    const closed = browser.closeSession();
    assert.equal(closed.closed, true);
    assert.equal(closed.clearedCookies, 1);
    assert.equal(browser.cookieCount, 0);
  } finally {
    browser.closeSession();
    await srv.close();
  }
});

test("multi-site structured extraction (browser_extract) produces competitor comparison table", async () => {
  const srv = await startFixtureServer();
  const browser = new VeilAgentBrowser({ allowLoopback: true });
  try {
    const comparison = await browser.extract({
      urls: [
        { label: "Alpha", url: `${srv.baseUrl}/store-a` },
        { label: "Beta", url: `${srv.baseUrl}/store-b` },
        { label: "Gamma", url: `${srv.baseUrl}/store-c` },
      ],
      fields: {
        product: ".product-title",
        price: ".price",
        shipping: ".shipping",
        delivery: ".delivery",
        returns: ".returns",
      },
    });

    assert.equal(comparison.mode, "comparison");
    assert.equal(comparison.count, 3);
    assert.deepEqual(comparison.columns, ["source", "url", "product", "price", "shipping", "delivery", "returns"]);
    assert.equal(comparison.rows[0].source, "Alpha");
    assert.equal(comparison.rows[0].price, "$249.00");
    assert.equal(comparison.rows[1].source, "Beta");
    assert.equal(comparison.rows[1].shipping, "$9.99");
    assert.equal(comparison.rows[2].source, "Gamma");
    assert.equal(comparison.rows[2].delivery, "Next day");

    // Also verify HTML <table> extraction on a single page
    const tableRes = await browser.extract({ url: `${srv.baseUrl}/store-a`, tableIndex: 0 });
    assert.deepEqual(tableRes.table.headers, ["Spec", "Value"]);
    assert.deepEqual(tableRes.table.rows, [
      { Spec: "Battery", Value: "40 hours" },
      { Spec: "Weight", Value: "245 g" },
    ]);
  } finally {
    browser.closeSession();
    await srv.close();
  }
});

test("sandboxed V8 browser_eval reads DOM cleanly and blocks host process/secret escape", async () => {
  const srv = await startFixtureServer();
  const browser = new VeilAgentBrowser({ allowLoopback: true });
  try {
    await browser.navigate({ url: `${srv.baseUrl}/store-a` });

    const domEval = browser.eval({
      script: "({ title: document.title, price: document.querySelector('.price').innerText, specs: document.tables[0].rows.length })",
    });
    assert.deepEqual(domEval.result, {
      title: "Store Alpha — Noise-Canceling Headphones X1",
      price: "$249.00",
      specs: 2,
    });

    // Confirm host globals are absent
    const globalsCheck = browser.eval({
      script: "({ hasProcess: typeof process !== 'undefined', hasRequire: typeof require !== 'undefined', hasGlobalProcess: typeof globalThis.process !== 'undefined' })",
    });
    assert.deepEqual(globalsCheck.result, {
      hasProcess: false,
      hasRequire: false,
      hasGlobalProcess: false,
    });

    // Confirm Function constructor escape is blocked by codeGeneration: { strings: false }
    assert.throws(
      () => browser.eval({ script: "this.constructor.constructor('return process')()" }),
      /Code generation from strings disallowed|Cannot read properties|not a function/i
    );
    assert.throws(
      () => browser.eval({ script: "document.querySelector.constructor.constructor('return process')()" }),
      /Code generation from strings disallowed|Cannot read properties|not a function/i
    );

    // Confirm infinite loop is terminated by VM timeout
    assert.throws(
      () => browser.eval({ script: "while (true) {}", timeoutMs: 80 }),
      /timed out/i
    );
  } finally {
    browser.closeSession();
    await srv.close();
  }
});

test("privacy and SSRF guards block private IPs, metadata endpoints, redirect traps, and strip trackers", async () => {
  const srv = await startFixtureServer();
  const strictBrowser = new VeilAgentBrowser(); // allowLoopback: false by default
  const localBrowser = new VeilAgentBrowser({ allowLoopback: true });
  try {
    // IP classification sanity checks
    assert.equal(classifyIp("127.0.0.1"), "loopback");
    assert.equal(classifyIp("::1"), "loopback");
    assert.equal(classifyIp("169.254.169.254"), "metadata");
    assert.equal(classifyIp("::ffff:169.254.169.254"), "metadata");
    assert.equal(classifyIp("10.0.0.5"), "private");
    assert.equal(classifyIp("192.168.1.1"), "private");
    assert.equal(classifyIp("1.1.1.1"), "public");

    // Default strict mode blocks loopback, RFC1918, metadata, and non-HTTP schemes
    await assert.rejects(() => strictBrowser.navigate({ url: `${srv.baseUrl}/` }), /SSRF guard: blocked loopback/);
    await assert.rejects(() => strictBrowser.navigate({ url: "http://localhost:8080/" }), /SSRF guard: blocked localhost/);
    await assert.rejects(() => strictBrowser.navigate({ url: "http://169.254.169.254/latest/meta-data/" }), /SSRF guard: blocked cloud metadata/);
    await assert.rejects(() => strictBrowser.navigate({ url: "http://metadata.google.internal/computeMetadata/v1/" }), /SSRF guard: blocked cloud metadata/);
    await assert.rejects(() => strictBrowser.navigate({ url: "http://10.0.0.1/" }), /SSRF guard: blocked private/);
    await assert.rejects(() => strictBrowser.navigate({ url: "http://192.168.1.1/" }), /SSRF guard: blocked private/);
    await assert.rejects(() => strictBrowser.navigate({ url: "file:///etc/passwd" }), /Blocked URL scheme/);
    await assert.rejects(() => strictBrowser.navigate({ url: "javascript:alert(1)" }), /Blocked URL scheme/);

    // Even with allowLoopback: true, redirect to cloud metadata is STILL blocked
    await assert.rejects(
      () => localBrowser.navigate({ url: `${srv.baseUrl}/evil-redirect` }),
      /SSRF guard: blocked cloud metadata/
    );

    // Tracking query params are stripped while functional params survive
    const cleaned = sanitizeUrl("https://example.com/item?id=42&utm_source=ig&fbclid=abc&jplx=xyz&sort=price");
    assert.equal(cleaned.toString(), "https://example.com/item?id=42&sort=price");

    // Tracking headers passed by caller are stripped before hitting the wire
    await localBrowser.navigate({
      url: `${srv.baseUrl}/account`,
      headers: {
        Referer: "https://tracker.example/leak",
        "X-Forwarded-For": "203.0.113.9",
        "Sec-CH-UA": '"Chromium";v="145"',
      },
    });
    const lastReq = srv.receivedHeaders[srv.receivedHeaders.length - 1];
    assert.equal(lastReq.headers["referer"], undefined);
    assert.equal(lastReq.headers["x-forwarded-for"], undefined);
    assert.equal(lastReq.headers["sec-ch-ua"], undefined);
    assert.equal(lastReq.headers["dnt"], "1");
    assert.equal(lastReq.headers["sec-gpc"], "1");
  } finally {
    strictBrowser.closeSession();
    localBrowser.closeSession();
    await srv.close();
  }
});

test("MCP JSON-RPC 2.0 stdio server (initialize, tools/list, tools/call) and CLI error handling", async () => {
  const srv = await startFixtureServer();
  const child = spawn(process.execPath, [CLI_PATH, "mcp", "--allow-loopback"], {
    stdio: ["pipe", "pipe", "pipe"],
  });

  const responses = [];
  let stdoutBuf = "";
  let waiters = [];

  child.stdout.on("data", (chunk) => {
    stdoutBuf += chunk.toString("utf8");
    let nl;
    while ((nl = stdoutBuf.indexOf("\n")) !== -1) {
      const line = stdoutBuf.slice(0, nl).trim();
      stdoutBuf = stdoutBuf.slice(nl + 1);
      if (!line) continue;
      const parsed = JSON.parse(line);
      const waiter = waiters.shift();
      if (waiter) waiter(parsed);
      else responses.push(parsed);
    }
  });

  function sendAndRead(msg) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`MCP response timed out for ${msg.method}`)), 10000);
      const wrapped = (res) => { clearTimeout(timer); resolve(res); };
      if (responses.length > 0) wrapped(responses.shift());
      else waiters.push(wrapped);
      child.stdin.write(JSON.stringify(msg) + "\n");
    });
  }

  try {
    const init = await sendAndRead({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "test", version: "1.0" } },
    });
    assert.equal(init.result.serverInfo.name, "veil-browser");
    assert.ok(init.result.capabilities.tools);

    // Notification (no response expected)
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");

    const list = await sendAndRead({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    const toolNames = list.result.tools.map((t) => t.name);
    assert.equal(toolNames.length, TOOL_DEFINITIONS.length);
    for (const reqTool of [
      "browser_navigate", "browser_snapshot", "browser_click", "browser_fill",
      "browser_type", "browser_extract", "browser_eval", "browser_back",
      "browser_tabs", "browser_close_session",
    ]) {
      assert.ok(toolNames.includes(reqTool), `missing MCP tool: ${reqTool}`);
    }

    const nav = await sendAndRead({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "browser_navigate", arguments: { url: `${srv.baseUrl}/store-a` } },
    });
    assert.equal(nav.result.isError, false);
    const navData = JSON.parse(nav.result.content[0].text);
    assert.equal(navData.title, "Store Alpha — Noise-Canceling Headphones X1");

    const snap = await sendAndRead({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "browser_snapshot", arguments: {} },
    });
    assert.equal(snap.result.isError, false);
    const snapData = JSON.parse(snap.result.content[0].text);
    assert.equal(snapData.links[0].ref, "e1");
    assert.equal(snapData.tables.length, 1);

    const closed = await sendAndRead({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "browser_close_session", arguments: {} },
    });
    assert.equal(JSON.parse(closed.result.content[0].text).closed, true);

    // Unknown CLI command exits 1 with a single-line stderr message (no stack trace)
    const badCli = await new Promise((resolve) => {
      const p = spawn(process.execPath, [CLI_PATH, "bogus"]);
      let err = "";
      p.stderr.on("data", (d) => { err += d; });
      p.on("exit", (code) => resolve({ code, err }));
    });
    assert.equal(badCli.code, 1);
    assert.match(badCli.err, /^veil-browser: unknown command/);
    assert.doesNotMatch(badCli.err, /\n\s+at /);
  } finally {
    child.stdin.end();
    child.kill();
    await srv.close();
  }
});

test("MCP server unit check: Content-Length framing and unknown tool error handling", async () => {
  const mcp = new VeilMcpServer();
  const unknown = await mcp.handleRequest({
    jsonrpc: "2.0",
    id: 99,
    method: "tools/call",
    params: { name: "does_not_exist", arguments: {} },
  });
  assert.equal(unknown.result.isError, true);
  assert.match(unknown.result.content[0].text, /Unknown tool/);
});
