# VEIL://Browser Agent MCP Mode

Lightweight, privacy-first headless browser engine and **Model Context Protocol (MCP)** stdio server for AI agents (Claude Desktop, OpenClaw, and any MCP client) — zero Chrome/Chromium overhead and zero external npm dependencies.

## Features

- **Fast non-Chrome headless engine:** pure Node.js HTTP/HTTPS transport, resilient HTML/DOM parser, CSS selector engine, and compact agent snapshots with stable element refs (`e1`, `e2`, ...).
- **Privacy-first by default:**
  - Ephemeral in-memory sessions, tabs, history, and cookie jars — zero disk residue, wiped on `browser_close_session`.
  - Strips tracking headers (`Referer`, `X-Forwarded-For`, `Sec-CH-UA-*`, `X-Client-Data`) and tracking query parameters (`utm_*`, `fbclid`, `gclid`, `jplx`, etc.), sending `DNT: 1` and `Sec-GPC: 1`.
  - Strict SSRF guard enabled by default: blocks private/RFC1918/link-local/loopback IPs and cloud metadata endpoints (`169.254.169.254`, `metadata.google.internal`) on initial requests and every redirect hop, with DNS-rebinding protection. Pass `--allow-loopback` (or `VEIL_AGENT_ALLOW_LOOPBACK=1`) only for local dev/test servers.
  - Optional Tor / SOCKS5h remote-DNS routing (`--tor` or `VEIL_PROXY=socks5h://127.0.0.1:9050`) so DNS never leaks.
- **Sandboxed V8 JavaScript evaluation:** `browser_eval` runs inside an isolated `node:vm` context with `codeGeneration` disabled (`strings: false, wasm: false`) and zero host-realm references — host `process`, `require`, `fs`, and environment variables are unreachable.
- **Multi-site structured extraction:** `browser_extract` supports CSS field maps, HTML table extraction, and concurrent multi-URL comparison tables (e.g., comparing price, shipping, delivery, and return policies across stores).

## Quick Start

```bash
# Via CLI wrapper
./veil-browser/bin/veil-browser mcp

# Via Makefile
make mcp

# Route through local Tor SOCKS5h (127.0.0.1:9050)
./veil-browser/bin/veil-browser mcp --tor
```

## Claude Desktop / OpenClaw MCP Configuration

Add `veil-browser` to your `claude_desktop_config.json` or OpenClaw `mcpServers` config:

```json
{
  "mcpServers": {
    "veil-browser": {
      "command": "node",
      "args": ["/path/to/veil-phase1/veil-browser/agent/cli.mjs", "mcp"],
      "env": {
        "VEIL_TOR": "0"
      }
    }
  }
}
```

To route all agent browsing through Tor (`socks5h://127.0.0.1:9050`):

```json
{
  "mcpServers": {
    "veil-browser": {
      "command": "node",
      "args": ["/path/to/veil-phase1/veil-browser/agent/cli.mjs", "mcp", "--tor"]
    }
  }
}
```

## MCP Tools

| Tool | Purpose |
|------|---------|
| `browser_navigate` | Open an `http://` or `https://` URL; returns final URL, status, title, redirects, and load time in ms |
| `browser_snapshot` | Compact structured page summary: headings, links, buttons, inputs, forms, tables, and clean text with stable `e1`, `e2`, ... refs |
| `browser_click` | Click a link, toggle a checkbox/radio, or submit a form by `ref` or CSS `selector` |
| `browser_fill` / `browser_type` | Fill or append values in `<input>`, `<textarea>`, or `<select>` by `ref` or CSS `selector` |
| `browser_extract` | Extract structured records, HTML tables, or a multi-URL competitor comparison table |
| `browser_eval` | Run read-only JavaScript on the current DOM inside a strictly isolated V8 sandbox |
| `browser_back` | Step back in the active tab's history |
| `browser_tabs` | List, create (`new`), `switch`, or `close` ephemeral tabs |
| `browser_close_session` | Close all tabs and wipe ephemeral history and cookies |
