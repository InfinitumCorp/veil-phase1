// Runs the whole VEIL demo on this machine:
//   Cumulus://ID      http://localhost:8400
//   SCALVS.ai         http://localhost:8401
//   /CNDCTR/          http://localhost:8402
//   VEIL prototype    http://localhost:8410   <- open this
//
//   node veil-prototype/run-demo.mjs        (or: make demo)
//
// Development settings only: plain http on localhost, secrets generated
// into the demo data folder, and framing allowed for the prototype.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listen, persistentSecret } from "../infinitum-common/http.mjs";
import { createCumulusID } from "../cumulus-id/server.mjs";
import { createScalvs } from "../apps/scalvs/server.mjs";
import { createConductor } from "../apps/cndctr/server.mjs";
import { createPrototype } from "./server.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SITE = "https://infinitum-corporation.vercel.app/products";   // products without a local demo

const DEMO_KEYS = ["cid", "scalvs", "cndctr", "veil"];

/** Check publicUrls before anything starts: a missing or mistyped key was a
 * TypeError deep inside start-up, and a value with a path or query would be
 * glued into every redirect and CSP source. Returns origins without a slash. */
export function checkPublicUrls(publicUrls) {
  if (!publicUrls || typeof publicUrls !== "object" || Array.isArray(publicUrls)) {
    throw new Error(`DEMO_PUBLIC_URLS must be an object with ${DEMO_KEYS.join(", ")}`);
  }
  const extra = Object.keys(publicUrls).filter(k => !DEMO_KEYS.includes(k));
  if (extra.length) throw new Error(`DEMO_PUBLIC_URLS has unknown keys: ${extra.join(", ")}`);
  const out = {};
  for (const k of DEMO_KEYS) {
    let u = null;
    try { u = new URL(publicUrls[k]); } catch { /* reported below */ }
    if (typeof publicUrls[k] !== "string" || !u || !/^https?:$/.test(u.protocol) || u.username || u.password
        || u.pathname !== "/" || u.search || u.hash) {
      throw new Error(`DEMO_PUBLIC_URLS.${k} must be an http(s) origin such as https://example.com, got ${JSON.stringify(publicUrls[k])}`);
    }
    out[k] = u.origin;
  }
  return out;
}

// publicUrls: { cid, scalvs, cndctr, veil } when the demo is served from public
// https addresses (for example a Vercel Sandbox); otherwise http://localhost.
export async function startDemo({ dataDir = path.join(HERE, ".demo-data"), ports = {}, host = "localhost", quiet = false,
                                  publicUrls = null } = {}) {
  const p = { cid: 8400, scalvs: 8401, cndctr: 8402, veil: 8410, ...ports };
  const origins = publicUrls ? checkPublicUrls(publicUrls) : null;
  const url = k => (origins ? origins[k] : `http://${host}:${p[k]}`);
  const secret = name => persistentSecret(path.join(dataDir, "secrets"), name);
  const scalvsSecret = secret("scalvs-client"), cndctrSecret = secret("cndctr-client"), serviceToken = secret("scalvs-service");

  const cid = createCumulusID({
    issuer: url("cid"), dataDir: path.join(dataDir, "cumulus-id"), demoBanner: true,
    // VEIL's tabs and the apps in its panel both frame Cumulus://ID in the prototype.
    frameAncestors: `${url("veil")} ${url("scalvs")} ${url("cndctr")}`,
    clients: [
      { client_id: "veil-browser", name: "VEIL", type: "public", redirect_uris: [`${url("veil")}/veil/callback`], allowed_origins: [url("veil")] },
      { client_id: "scalvs", name: "SCALVS.ai", type: "confidential", secret: scalvsSecret, redirect_uris: [`${url("scalvs")}/auth/callback`],
        backchannel_logout_uri: `${url("scalvs")}/auth/backchannel-logout` },
      { client_id: "cndctr", name: "/CNDCTR/", type: "confidential", secret: cndctrSecret, redirect_uris: [`${url("cndctr")}/auth/callback`],
        backchannel_logout_uri: `${url("cndctr")}/auth/backchannel-logout` },
    ],
  });
  const scalvs = createScalvs({ publicUrl: url("scalvs"), issuer: url("cid"), clientSecret: scalvsSecret,
    dataDir: path.join(dataDir, "scalvs"), frameAncestors: url("veil"), serviceToken });
  const cndctr = createConductor({ publicUrl: url("cndctr"), issuer: url("cid"), clientSecret: cndctrSecret,
    dataDir: path.join(dataDir, "cndctr"), frameAncestors: url("veil"), scalvsUrl: url("scalvs"), scalvsToken: serviceToken });

  // The dev app list: same shape as the signed registry, pointing at localhost.
  const registry = {
    schema: 1, version: 0,
    signin: { label: "Sign In", url: url("cid"), cid: {
      issuer: url("cid"), authorize_url: `${url("cid")}/authorize`, token_url: `${url("cid")}/token`,
      client_id: "veil-browser", redirect_uri: `${url("veil")}/veil/callback` } },
    apps: [
      { id: "cndctr", name: ":\\ARCHITECT\\™", summary: "AI coding & execution workspace", url: `${url("cndctr")}/`, panel: true },
      { id: "cumulus", name: "Cumulus://Cloud™", summary: "AI cloud, storage & data exchange", url: `${SITE}/cumulus-exchange` },
      { id: "mail", name: "Cumulus://Mail™", summary: "Email that comes with your cloud", url: `${SITE}/cumulus-exchange#mail` },
      { id: "fabric", name: "FabriC++™", summary: "Secure communications", url: `${SITE}/fabric`, footer: true },
      { id: "firm", name: "FIRM Wallet™", summary: "Token, wallet & exchange", url: `${SITE}/firm#wallet` },
      { id: "metatron", name: "METATRON¹⁰⁰™", summary: "Consumer command suite", url: `${SITE}/metatron` },
      { id: "scalvs", name: "SCALVS.ai™", summary: "AI workforce platform", url: `${url("scalvs")}/`, panel: true },
    ],
    mail: { label: "Mail", url: `${SITE}/cumulus-exchange#mail` },
  };
  const veil = createPrototype({ registry, frameSources: [url("cid"), url("scalvs"), url("cndctr")] });

  const servers = [cid.server, scalvs.server, cndctr.server, veil];
  const close = () => { cndctr.stop(); for (const s of servers) if (s.listening) s.close(); };
  try {
    await listen(cid.server, p.cid);
    await listen(scalvs.server, p.scalvs);
    await listen(cndctr.server, p.cndctr);
    await listen(veil, p.veil);
  } catch (err) {
    // A port already in use: stop what did start, so nothing half-runs.
    close();
    throw err;
  }
  if (!quiet) {
    console.log(`Cumulus://ID   ${url("cid")}`);
    console.log(`SCALVS.ai      ${url("scalvs")}${process.env.ANTHROPIC_API_KEY ? "" : "   (no model: set ANTHROPIC_API_KEY for real answers)"}`);
    console.log(`/CNDCTR/       ${url("cndctr")}`);
    console.log(`\nOpen VEIL:     ${url("veil")}\n`);
  }
  return {
    urls: { cid: url("cid"), scalvs: url("scalvs"), cndctr: url("cndctr"), veil: url("veil") },
    close,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // DEMO_PUBLIC_URLS='{"cid":"https://…","scalvs":"https://…","cndctr":"https://…","veil":"https://…"}'
  // A bad setting or a port in use is a one-line message, not a stack trace.
  try {
    let publicUrls = null;
    if (process.env.DEMO_PUBLIC_URLS) {
      try { publicUrls = JSON.parse(process.env.DEMO_PUBLIC_URLS); } catch {
        throw new Error("DEMO_PUBLIC_URLS is not valid JSON");
      }
    }
    await startDemo({ publicUrls, dataDir: process.env.DEMO_DATA || undefined });
  } catch (err) {
    console.error(`run-demo: ${err.code === "EADDRINUSE" ? `port ${err.port} is already in use` : err.message}`);
    process.exitCode = 1;
  }
}
