// SCALVS.ai — Infinitum's research assistant, in VEIL's side panel.
//
// Ask anything; "@scalvs ..." in VEIL's address bar opens the panel with the
// question already asked. Sign-in (Cumulus://ID) is optional: SCALVS.ai works
// anonymously and keeps no conversation history on the server.
//
// Answers come from a language model. Set ANTHROPIC_API_KEY to connect one
// (SCALVS_MODEL picks the model). Without a key, SCALVS.ai says so plainly
// instead of making answers up.
import crypto from "node:crypto";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { json, readBody, listen, runMain } from "../../infinitum-common/http.mjs";
import { createInfinitumApp } from "../../infinitum-common/app-server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MAX_MESSAGES = 20;
const MAX_CHARS = 4000;
const RATE = { windowMs: 60_000, max: 20 };
// A stalled model call must not hold the request (and, for /CNDCTR/, its
// scheduler) open forever. /CNDCTR/ waits a little longer than this.
export const MODEL_TIMEOUT_MS = 90_000;

export const SYSTEM_PROMPT =
  "You are SCALVS.ai, Infinitum Corporation's research assistant, running in the side panel of the VEIL " +
  "browser. VEIL routes everything over Tor; never ask for or guess the user's identity or location. " +
  "Answer clearly and briefly, say when you are unsure, and point to sources the user can check.";

/** Validate a conversation from the page. Returns {messages} or {error}. */
export function cleanMessages(input) {
  if (!Array.isArray(input) || !input.length) return { error: "Ask a question." };
  const messages = input.slice(-MAX_MESSAGES).map(m => ({
    role: m && m.role === "assistant" ? "assistant" : "user",
    // Text only: String() of an object such as {"toString": 1} throws (a 500).
    content: (typeof m?.content === "string" ? m.content : "").slice(0, MAX_CHARS),
  })).filter(m => m.content.trim());
  if (!messages.length || messages.at(-1).role !== "user") return { error: "Ask a question." };
  while (messages.length && messages[0].role !== "user") messages.shift();
  return { messages };
}

/** Ask the model. Returns {reply} or {notice} (no model connected). */
export async function askModel(messages, { apiKey, model, fetchImpl = fetch, timeoutMs = MODEL_TIMEOUT_MS }) {
  if (!apiKey) {
    return { notice: "SCALVS.ai isn't connected to a model on this server yet, so it can't answer. " +
                     "An administrator can connect one by setting ANTHROPIC_API_KEY." };
  }
  const unavailable = msg => Object.assign(new Error(msg), { status: 502 });
  // One deadline for the whole exchange: the signal also aborts a body that stops arriving.
  const signal = AbortSignal.timeout(timeoutMs);
  let r;
  try {
    r = await fetchImpl("https://api.anthropic.com/v1/messages", {
      method: "POST", signal,
      headers: { "content-type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
      body: JSON.stringify({ model, max_tokens: 1024, system: SYSTEM_PROMPT, messages }),
    });
  } catch {
    throw unavailable("The model service couldn't be reached.");
  }
  if (!r.ok) throw unavailable(`The model service returned an error (${r.status}).`);
  let data;
  try { data = await r.json(); } catch { throw unavailable("The model service sent an unreadable answer."); }
  // Valid JSON of the wrong shape ("null", an error object, a null block) is
  // still an unreadable answer, not a TypeError (500).
  if (!data || typeof data !== "object") throw unavailable("The model service sent an unreadable answer.");
  const blocks = Array.isArray(data.content) ? data.content : [];
  const reply = blocks.filter(b => b?.type === "text" && typeof b.text === "string").map(b => b.text).join("\n").trim();
  return { reply: reply || "(No answer.)" };
}

/** Constant-time comparison of a presented service token with the configured one. */
export function tokenMatches(given, expected) {
  if (!expected || typeof given !== "string") return false;
  const a = crypto.createHash("sha256").update(given).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

/**
 * Sliding-window limiter: at most `max` accepted requests per key in any
 * `windowMs`. Refused requests are not recorded, so a client that keeps
 * flooding holds at most `max` timestamps (not one per request, which made
 * every further request slower) and is let in again once its window clears.
 */
export function createRateLimiter({ windowMs, max }, now = Date.now) {
  const hits = new Map();
  let lastSweep = now();
  const limited = key => {
    const t = now();
    if (t - lastSweep > windowMs) {                    // forget clients idle for a whole window
      lastSweep = t;
      for (const [k, list] of hits) if (!list.some(h => t - h < windowMs)) hits.delete(k);
    }
    const list = (hits.get(key) || []).filter(h => t - h < windowMs);
    hits.set(key, list);
    if (list.length >= max) return true;
    list.push(t);
    return false;
  };
  limited.tracked = key => (hits.get(key) || []).length;
  limited.keys = () => hits.size;
  return limited;
}

/**
 * The rate-limit bucket for a request. Signed-in users and /CNDCTR/ have their
 * own buckets; anonymous people are told apart by address. Behind a reverse
 * proxy every connection comes from the proxy, so with `trustProxy` the address
 * the proxy appended to X-Forwarded-For (the last entry; earlier ones are
 * whatever the client sent) is used instead. Off by default: without a proxy
 * that header is the client's own claim and would let it pick a fresh bucket
 * per request. Keys are prefixed so a user id can never share an address's
 * bucket (or the service's).
 *
 * /CNDCTR/ asks for many people with one service token, so it names the person
 * in X-On-Behalf-Of (their Cumulus://ID subject) and each person keeps their
 * own bucket, shared with their own questions. The header only counts with a
 * valid service token; without one it is ignored.
 */
export function clientKey(req, { user, fromService, trustProxy = false }) {
  if (fromService) {
    const onBehalfOf = req.headers?.["x-on-behalf-of"];
    return typeof onBehalfOf === "string" && onBehalfOf && onBehalfOf.length <= 256 ? `user:${onBehalfOf}` : "service";
  }
  if (user && typeof user.sub === "string" && user.sub) return `user:${user.sub}`;
  let addr = req.socket?.remoteAddress || "";
  if (trustProxy) {
    const forwarded = String(req.headers?.["x-forwarded-for"] || "").split(",").map(s => s.trim()).filter(Boolean);
    if (forwarded.length) addr = forwarded.at(-1);
  }
  return `addr:${addressBucket(addr) || "unknown"}`;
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

export function createScalvs({ publicUrl, issuer, clientSecret, dataDir, frameAncestors,
                               apiKey = process.env.ANTHROPIC_API_KEY, model = process.env.SCALVS_MODEL || "claude-sonnet-5-5",
                               serviceToken = process.env.SCALVS_SERVICE_TOKEN || "", fetchImpl = fetch,
                               trustProxy = process.env.SCALVS_TRUST_PROXY === "1" }) {
  const limited = createRateLimiter(RATE);

  return createInfinitumApp({
    name: "scalvs", publicUrl, issuer, clientId: "scalvs", clientSecret, dataDir, frameAncestors,
    staticDir: path.join(HERE, "static"), fetchImpl,
    routes: ({ auth }) => [
      { method: "GET", path: "/api/status", handler: (req, res) => json(res, 200, { model: apiKey ? model : null }) },
      { method: "POST", path: "/api/ask", handler: async (req, res, ctx) => {
        // JSON only: browsers can't send this cross-site without CORS, which we never grant.
        if (!String(req.headers["content-type"] || "").startsWith("application/json")) return json(res, 415, { error: "Send JSON." });
        const fromService = tokenMatches(req.headers["x-service-token"], serviceToken);   // /CNDCTR/ asking on a user's behalf
        const who = clientKey(req, { user: auth.user(ctx), fromService, trustProxy });
        if (limited(who)) return json(res, 429, { error: "Too many questions. Wait a minute and try again." });
        // Errors are JSON with the reason: the panel and /CNDCTR/ show `error`,
        // and a plain-text body left them with only "Request failed (502)".
        let body;
        try { body = await readBody(req); } catch (err) {
          if (!err.status || err.status >= 500) throw err;
          return json(res, err.status, { error: err.status === 413 ? "That question is too long." : "Send a JSON object." });
        }
        const { messages, error } = cleanMessages(body.messages);
        if (error) return json(res, 400, { error });
        let answer;
        try { answer = await askModel(messages, { apiKey, model, fetchImpl }); } catch (err) {
          if (err.status !== 502) throw err;
          return json(res, 502, { error: err.message });
        }
        json(res, 200, answer);
      } },
    ],
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runMain("scalvs", async () => {
    const port = Number(process.env.SCALVS_PORT || 8401);
    const { server } = createScalvs({
      publicUrl: process.env.SCALVS_URL || `http://localhost:${port}`, issuer: process.env.CID_ISSUER || "http://localhost:8400",
      clientSecret: process.env.SCALVS_CLIENT_SECRET, dataDir: process.env.SCALVS_DATA || path.join(HERE, "data"),
      frameAncestors: process.env.FRAME_ANCESTORS || "'none'",
    });
    console.log(`SCALVS.ai on port ${await listen(server, port)}`);
  });
}
