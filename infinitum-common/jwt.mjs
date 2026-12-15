// RS256 JSON Web Tokens with Node's crypto. Used by Cumulus://ID to sign ID
// tokens and by Infinitum apps to verify them.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { createDurably, syncDir } from "./http.mjs";

// The `events` of a logout token (OpenID Connect Back-Channel Logout 1.0): the
// standard one, and Infinitum's own for "this account no longer exists".
export const LOGOUT_EVENT = "http://schemas.openid.net/event/backchannel-logout";
export const DELETED_EVENT = "urn:infinitum:event:account-deleted";
// How many times the account's sessions have been ended (a password change),
// in ID tokens and logout tokens: a session with a lower number is over.
export const SESSION_EPOCH = "urn:infinitum:session_epoch";

const b64 = obj => Buffer.from(JSON.stringify(obj)).toString("base64url");

/** Load the signing key from dataDir, creating a 2048-bit RSA key the first time. */
export function loadSigningKey(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, "signing-key.pem");
  let pem;
  try {
    pem = fs.readFileSync(file, "utf8");
    // A key restored from a backup may be group/world readable: tighten it to
    // 0600 (best effort; a read-only or foreign-owned file must still load).
    try {
      if (process.platform !== "win32" && (fs.statSync(file).mode & 0o077)) fs.chmodSync(file, 0o600);
    } catch { /* keep running with the existing key */ }
  } catch (err) {
    // Only a missing key is created. Any other read error (permissions, a
    // disk fault) must stop start-up: replacing the key would sign everyone
    // out and invalidate every token it ever issued.
    if (err.code !== "ENOENT") throw err;
    const { privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    // Written to a temporary file first: a crash mid-write must not leave a
    // half key that stops Cumulus://ID from starting. Linked into place, not
    // renamed, so a key another process created meanwhile is kept and used.
    const tmp = `${file}.${process.pid}.tmp`;
    // Fresh tmp only: `mode` applies on creation, so a stale 0644 tmp left by
    // a crashed process with the same pid must not receive the private key.
    fs.rmSync(tmp, { force: true });
    createDurably(tmp, privateKey.export({ type: "pkcs8", format: "pem" }));
    try {
      try {
        fs.linkSync(tmp, file);
      } catch (linkErr) {
        // A file system without hard links: copy, still never over a key.
        if (linkErr.code === "EEXIST") throw linkErr;
        fs.copyFileSync(tmp, file, fs.constants.COPYFILE_EXCL);
      }
    } catch (err2) {
      if (err2.code !== "EEXIST") throw err2;
    } finally {
      fs.rmSync(tmp, { force: true });
    }
    syncDir(dataDir);
    pem = fs.readFileSync(file, "utf8");
  }
  const privateKey = crypto.createPrivateKey(pem);
  const publicKey = crypto.createPublicKey(privateKey);
  const jwk = publicKey.export({ format: "jwk" });
  const kid = crypto.createHash("sha256").update(jwk.n).digest("base64url").slice(0, 16);
  return { privateKey, publicKey, kid, jwk: { ...jwk, kid, alg: "RS256", use: "sig" } };
}

export function signJwt(payload, { privateKey, kid }) {
  const head = b64({ alg: "RS256", typ: "JWT", kid });
  const body = b64(payload);
  const sig = crypto.sign("RSA-SHA256", Buffer.from(`${head}.${body}`), privateKey).toString("base64url");
  return `${head}.${body}.${sig}`;
}

export function decodeJwt(token) {
  const parts = String(token).split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  // Header and claims must be JSON objects: "null", a number or an array
  // would surface later as a TypeError message instead of a clear refusal.
  const part = s => {
    let v;
    try { v = JSON.parse(Buffer.from(s, "base64url").toString()); } catch { throw new Error("malformed token"); }
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error("malformed token");
    return v;
  };
  return {
    header: part(parts[0]),
    payload: part(parts[1]),
    signed: `${parts[0]}.${parts[1]}`,
    signature: Buffer.from(parts[2], "base64url"),
  };
}

/**
 * Verify an RS256 token against a JWKS ({keys:[...]}) and check claims.
 * Throws on any problem; returns the payload.
 */
export function verifyJwt(token, jwks, { issuer, audience, nonce, nowS = Math.floor(Date.now() / 1000), skewS = 120 }) {
  const { header, payload, signed, signature } = decodeJwt(token);
  if (header.alg !== "RS256") throw new Error("unexpected algorithm");
  const keys = Array.isArray(jwks?.keys) ? jwks.keys : [];
  const jwk = keys.find(k => k && typeof k === "object" && k.kid === header.kid);
  if (!jwk) throw new Error("unknown signing key");
  // RS256 only ever verifies with an RSA key: an EC or symmetric entry under
  // the same kid must not be used with whatever algorithm it implies, nor an
  // encryption key (use "enc", RFC 7517 4.2) for signatures.
  if (jwk.kty !== "RSA" || (jwk.alg !== undefined && jwk.alg !== "RS256")
      || (jwk.use !== undefined && jwk.use !== "sig")) throw new Error("unusable signing key");
  const key = crypto.createPublicKey({ key: jwk, format: "jwk" });
  if (!crypto.verify("RSA-SHA256", Buffer.from(signed), key, signature)) throw new Error("bad signature");
  if (payload.iss !== issuer) throw new Error("wrong issuer");
  const aud = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!aud.includes(audience)) throw new Error("wrong audience");
  // OIDC Core 3.1.3.7: a token for several audiences names the one it was
  // issued to in azp, and an azp naming another client is refused (as VEIL's
  // own client, VeilCumulusID.checkClaims, does).
  if ((aud.length > 1 || payload.azp !== undefined) && payload.azp !== audience) throw new Error("wrong authorized party");
  if (typeof payload.exp !== "number" || payload.exp + skewS < nowS) throw new Error("expired");
  if (payload.nbf !== undefined && (typeof payload.nbf !== "number" || payload.nbf - skewS > nowS)) throw new Error("not yet valid");
  if (nonce !== undefined && payload.nonce !== nonce) throw new Error("nonce mismatch");
  return payload;
}
