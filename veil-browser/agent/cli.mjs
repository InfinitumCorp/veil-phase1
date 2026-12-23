#!/usr/bin/env node
// CLI entrypoint for VEIL://Browser headless AI-agent MCP mode.
// Usage: veil-browser mcp [--allow-loopback] [--tor] [--proxy <url>] [--timeout <ms>]

import { VeilMcpServer, SERVER_INFO } from "./mcp-server.mjs";

const USAGE = `VEIL://Browser Agent CLI v${SERVER_INFO.version}

Usage:
  veil-browser mcp [options]   Start the MCP JSON-RPC 2.0 stdio server

Options:
  --tor                        Route requests through local Tor SOCKS5h (127.0.0.1:9050)
  --proxy <url>                Route requests through a SOCKS5/SOCKS5h/HTTP proxy (or VEIL_PROXY)
  --allow-loopback             Permit 127.0.0.1 / ::1 / localhost targets (for local testing)
  --timeout <ms>               Request timeout in milliseconds (default: 15000)
  -h, --help                   Show this help message
  -v, --version                Show version
`;

export function parseCliArgs(argv) {
  const args = argv.slice();
  if (args.length === 0 || args.includes("-h") || args.includes("--help")) {
    return { command: "help" };
  }
  if (args.includes("-v") || args.includes("--version")) {
    return { command: "version" };
  }
  const command = args.shift();
  if (command !== "mcp") {
    throw new Error(`unknown command "${command}" (expected "mcp")`);
  }
  const options = {
    tor: false,
    proxy: null,
    allowLoopback: false,
    timeoutMs: 15000,
  };
  while (args.length > 0) {
    const flag = args.shift();
    if (flag === "--tor") {
      options.tor = true;
    } else if (flag === "--allow-loopback") {
      options.allowLoopback = true;
    } else if (flag === "--proxy") {
      const val = args.shift();
      if (!val) throw new Error("--proxy requires a URL argument");
      options.proxy = val;
    } else if (flag === "--timeout") {
      const val = Number(args.shift());
      if (!Number.isFinite(val) || val <= 0) throw new Error("--timeout requires a positive number in ms");
      options.timeoutMs = val;
    } else {
      throw new Error(`unknown option "${flag}"`);
    }
  }
  return { command: "mcp", options };
}

function main() {
  let parsed;
  try {
    parsed = parseCliArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`veil-browser: ${err.message}\n`);
    process.exit(1);
  }

  if (parsed.command === "help") {
    process.stdout.write(USAGE);
    return;
  }
  if (parsed.command === "version") {
    process.stdout.write(`${SERVER_INFO.name} ${SERVER_INFO.version}\n`);
    return;
  }

  const server = new VeilMcpServer(parsed.options);
  server.serveStdio(process.stdin, process.stdout);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main();
}
