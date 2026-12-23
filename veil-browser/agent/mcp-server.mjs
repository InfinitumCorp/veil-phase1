// MCP (Model Context Protocol) JSON-RPC 2.0 stdio server for VEIL://Browser.
// Exposes lightweight headless agent browsing tools over stdio for Claude Desktop,
// OpenClaw, and any MCP-compatible AI client.

import { VeilAgentBrowser } from "./engine.mjs";

export const MCP_PROTOCOL_VERSION = "2024-11-05";
export const SERVER_INFO = {
  name: "veil-browser",
  version: "1.0.0",
};

export const TOOL_DEFINITIONS = [
  {
    name: "browser_navigate",
    description: "Navigate to a URL in the lightweight privacy-first headless VEIL://Browser engine. Returns final URL, HTTP status, page title, and load time in ms.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Target http:// or https:// URL" },
        tabId: { type: "string", description: "Optional tab ID (defaults to active tab)" },
        timeoutMs: { type: "number", description: "Optional request timeout in milliseconds" },
      },
      required: ["url"],
    },
  },
  {
    name: "browser_snapshot",
    description: "Return a compact, agent-readable structured snapshot of the current page: title, headings, links, buttons, inputs, forms, tables, and clean text with stable element refs (e1, e2, ...).",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "Optional tab ID" },
        maxTextLength: { type: "number", description: "Max characters of readable text to return (default 8000)" },
      },
    },
  },
  {
    name: "browser_click",
    description: "Click an element by stable ref (e.g. 'e1') or CSS selector. Follows links, toggles checkboxes/radios, or submits forms.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref from browser_snapshot (e.g. 'e3')" },
        selector: { type: "string", description: "CSS selector (used if ref is omitted)" },
        tabId: { type: "string", description: "Optional tab ID" },
      },
    },
  },
  {
    name: "browser_fill",
    description: "Set the value of an input, textarea, or select element by ref or CSS selector.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref from browser_snapshot" },
        selector: { type: "string", description: "CSS selector (used if ref is omitted)" },
        value: { type: "string", description: "Value to set" },
        tabId: { type: "string", description: "Optional tab ID" },
      },
      required: ["value"],
    },
  },
  {
    name: "browser_type",
    description: "Type text into an input or textarea by ref or CSS selector (set append: true to keep existing text).",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Element ref from browser_snapshot" },
        selector: { type: "string", description: "CSS selector (used if ref is omitted)" },
        text: { type: "string", description: "Text to type (alias for value)" },
        value: { type: "string", description: "Value to type" },
        append: { type: "boolean", description: "Append to existing value instead of replacing" },
        tabId: { type: "string", description: "Optional tab ID" },
      },
    },
  },
  {
    name: "browser_extract",
    description: "Extract structured data from the current page or compare multiple URLs into a unified table using CSS selectors, field maps, or HTML table parsing.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "Optional URL to navigate to before extracting" },
        urls: {
          type: "array",
          description: "Optional list of URLs (strings or { label, url }) to fetch and extract into a multi-site comparison table",
          items: { type: ["string", "object"] },
        },
        selector: { type: "string", description: "CSS selector for items or elements to extract" },
        fields: {
          type: "object",
          description: "Map of output field names to CSS selectors (or { selector, attr, all })",
        },
        tableIndex: { type: "number", description: "Zero-based index of a specific HTML <table> to extract" },
        tabId: { type: "string", description: "Optional tab ID" },
      },
    },
  },
  {
    name: "browser_eval",
    description: "Evaluate JavaScript in a strictly isolated V8 sandbox (no host process/fs/require access) with read-only access to the current page DOM and snapshot.",
    inputSchema: {
      type: "object",
      properties: {
        script: { type: "string", description: "JavaScript expression or function body to evaluate" },
        timeoutMs: { type: "number", description: "Execution timeout in ms (default 1000, max 5000)" },
        tabId: { type: "string", description: "Optional tab ID" },
      },
      required: ["script"],
    },
  },
  {
    name: "browser_back",
    description: "Navigate back one step in the active tab's history.",
    inputSchema: {
      type: "object",
      properties: {
        tabId: { type: "string", description: "Optional tab ID" },
      },
    },
  },
  {
    name: "browser_tabs",
    description: "Manage ephemeral browser tabs (list, new, switch, close).",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "new", "switch", "close"], description: "Tab action (default 'list')" },
        tabId: { type: "string", description: "Target tab ID for switch/close" },
        url: { type: "string", description: "Optional URL to open when action is 'new'" },
      },
    },
  },
  {
    name: "browser_close_session",
    description: "Close all ephemeral tabs and wipe in-memory history and cookies with zero disk residue.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

export class VeilMcpServer {
  constructor(options = {}) {
    this.browser = options.browser || new VeilAgentBrowser(options);
  }

  async handleRequest(msg) {
    if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
      return {
        jsonrpc: "2.0",
        id: msg?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request" },
      };
    }

    const { id, method, params = {} } = msg;
    const isNotification = id === undefined;

    if (method === "notifications/initialized" || method === "notifications/cancelled") {
      return null;
    }

    try {
      let result;
      if (method === "initialize") {
        result = {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        };
      } else if (method === "ping") {
        result = {};
      } else if (method === "tools/list") {
        result = { tools: TOOL_DEFINITIONS };
      } else if (method === "tools/call") {
        result = await this.#callTool(params?.name, params?.arguments || {});
      } else {
        if (isNotification) return null;
        return {
          jsonrpc: "2.0",
          id,
          error: { code: -32601, message: `Method not found: ${method}` },
        };
      }

      if (isNotification) return null;
      return { jsonrpc: "2.0", id, result };
    } catch (err) {
      if (isNotification) return null;
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32603, message: err?.message || String(err) },
      };
    }
  }

  async #callTool(name, args) {
    try {
      let data;
      switch (name) {
        case "browser_navigate":
          data = await this.browser.navigate(args);
          break;
        case "browser_snapshot":
          data = this.browser.snapshot(args);
          break;
        case "browser_click":
          data = await this.browser.click(args);
          break;
        case "browser_fill":
          data = this.browser.fill(args);
          break;
        case "browser_type":
          data = this.browser.fill({
            ...args,
            value: args.value ?? args.text ?? "",
            append: Boolean(args.append),
          });
          break;
        case "browser_extract":
          data = await this.browser.extract(args);
          break;
        case "browser_eval":
          data = this.browser.eval(args);
          break;
        case "browser_back":
          data = this.browser.back(args);
          break;
        case "browser_tabs":
          data = await this.browser.tabs(args);
          break;
        case "browser_close_session":
          data = this.browser.closeSession();
          break;
        default:
          return {
            content: [{ type: "text", text: JSON.stringify({ error: `Unknown tool: ${name}` }) }],
            isError: true,
          };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(data, null, 2) }],
        isError: false,
      };
    } catch (err) {
      return {
        content: [{ type: "text", text: JSON.stringify({ error: err?.message || String(err) }) }],
        isError: true,
      };
    }
  }

  serveStdio(input = process.stdin, output = process.stdout) {
    let buffer = Buffer.alloc(0);
    let queue = Promise.resolve();

    const writeMessage = (payload, useContentLength) => {
      const json = JSON.stringify(payload);
      if (useContentLength) {
        output.write(`Content-Length: ${Buffer.byteLength(json, "utf8")}\r\n\r\n${json}`);
      } else {
        output.write(`${json}\n`);
      }
    };

    const enqueue = (rawJson, useContentLength) => {
      queue = queue.then(async () => {
        let msg;
        try {
          msg = JSON.parse(rawJson);
        } catch {
          writeMessage({
            jsonrpc: "2.0",
            id: null,
            error: { code: -32700, message: "Parse error: invalid JSON" },
          }, useContentLength);
          return;
        }
        const reply = await this.handleRequest(msg);
        if (reply !== null) {
          writeMessage(reply, useContentLength);
        }
      });
    };

    const drain = () => {
      while (buffer.length > 0) {
        // Support both Content-Length framed and newline-delimited JSON-RPC stdio
        const asStr = buffer.toString("utf8", 0, Math.min(buffer.length, 64));
        if (/^Content-Length:/i.test(asStr)) {
          const sep = buffer.indexOf("\r\n\r\n");
          if (sep === -1) return;
          const headerText = buffer.toString("utf8", 0, sep);
          const m = /Content-Length:\s*(\d+)/i.exec(headerText);
          if (!m) {
            buffer = buffer.subarray(sep + 4);
            continue;
          }
          const bodyLen = Number(m[1]);
          const totalLen = sep + 4 + bodyLen;
          if (buffer.length < totalLen) return;
          const body = buffer.toString("utf8", sep + 4, totalLen);
          buffer = buffer.subarray(totalLen);
          enqueue(body, true);
        } else {
          const nl = buffer.indexOf(0x0a);
          if (nl === -1) return;
          const line = buffer.toString("utf8", 0, nl).trim();
          buffer = buffer.subarray(nl + 1);
          if (line) enqueue(line, false);
        }
      }
    };

    input.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)]);
      drain();
    });

    const shutdown = () => {
      this.browser.closeSession();
    };
    input.on("end", () => {
      queue.finally(shutdown);
    });
    process.once("SIGINT", () => { shutdown(); process.exit(0); });
    process.once("SIGTERM", () => { shutdown(); process.exit(0); });
  }
}
