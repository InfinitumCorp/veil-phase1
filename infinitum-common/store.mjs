// inf512-v1 encryption at rest for Infinitum app stores (512-bit key material:
// AES-256-GCM envelopes, HKDF-SHA-512 subkeys). See SECURITY-ENCRYPTION.md.
//
// What is encrypted, and how:
//
//   jsonStore files (users.json in cumulus-id, accounts.json in /CNDCTR/)
//     Each persisted value is sealed as an AES-256-GCM envelope from
//     third_party/inf512-v1, stored as base64 text in place of the plaintext.
//     The envelope's HKDF info binds what the value belongs to
//     (`inf512-v1|<product>|<purpose>|<record-id>`), so moving an envelope to
//     another record fails authentication. Records keep a stable `rec` id so
//     their info strings survive renames.
//
// Master key: INF512_MASTER_KEY, 64 bytes as hex (128 chars) or base64/base64url,
// one per environment (per user/org/device once deployed on hosts). Never logged,
// never committed. Without the variable NOTHING changes: values persist exactly
// as before, and one warning is logged. Values written before a key was set
// stay plaintext and are read as they are; only values written under a key
// are sealed.
import { sealGcm, openGcm } from "../third_party/inf512-v1/dist/index.js";

const HEX = /^[0-9a-fA-F]{128}$/;

/** Reads a 64-byte master key from hex or base64/base64url text. null = unset. */
export function parseMasterKey(raw) {
  if (raw == null || raw === "") return null;
  let k;
  if (HEX.test(raw)) {
    k = Buffer.from(raw, "hex");
  } else {
    const norm = raw.replace(/-/g, "+").replace(/_/g, "/");
    k = /^[A-Za-z0-9+/]+={0,2}$/.test(norm) ? Buffer.from(norm, "base64") : null;
  }
  if (!k || k.length !== 64) {
    throw new Error("INF512_MASTER_KEY must be 64 bytes as hex (128 chars) or base64");
  }
  return new Uint8Array(k);
}

/** True when bytes look like an INF5 envelope ("INF5" magic). */
export function looksEnvelope(value) {
  if (typeof value !== "string" || value.length < 12) return false;
  let b;
  try {
    b = Buffer.from(value.replace(/-/g, "+").replace(/_/g, "/"), "base64");
  } catch { return false; }
  return b.length >= 8 && b[0] === 0x49 && b[1] === 0x4e && b[2] === 0x46 && b[3] === 0x35;
}

/**
 * A value codec that seals strings as GCM envelopes and opens them again.
 *   purpose      free label, e.g. "account-name" — goes into the info string
 *   recordId(v)  id the value belongs to, bound into the info string
 * Plaintext written by older versions passes through unchanged on open
 * (unless it happens to look like an envelope). With no master key everything
 * is identity.
 */
export function createAtRest({ env = k => process.env[k], product, log = console } = {}) {
  const MASTER = (() => {
    try {
      const raw = env("INF512_MASTER_KEY");
      const k = parseMasterKey(raw);
      if (!k) log.warn?.("[inf512] INF512_MASTER_KEY is not set: store values are kept as plaintext");
      return k;
    } catch (err) {
      throw Object.assign(new Error(`[inf512] ${err.message}`), { cause: err });
    }
  })();

  const infoOf = (purpose, recordId) => {
    for (const part of [product, purpose, String(recordId)]) {
      if (part.includes("|")) throw new Error("info components must not contain '|'");
    }
    return `inf512-v1|${product}|${purpose}|${recordId}`;
  };

  return {
    masterConfigured: !!MASTER,

    seal(purpose, recordId, value) {
      if (!MASTER || value == null) return value;
      // Always sealed, even text that merely looks like an envelope: callers
      // pass the plaintext a person typed, and a lookalike stored as-is could
      // never be opened again (its owner's note, task or name would break).
      return Buffer.from(
        sealGcm(MASTER, infoOf(purpose, recordId),
          new TextEncoder().encode(String(value)))).toString("base64");
    },

    open(purpose, recordId, stored) {
      if (stored == null) return stored;
      if (!MASTER || !looksEnvelope(stored)) return stored; // legacy plaintext
      try {
        return new TextDecoder().decode(
          openGcm(MASTER, infoOf(purpose, recordId),
            new Uint8Array(Buffer.from(stored.replace(/-/g, "+").replace(/_/g, "/"), "base64"))));
      } catch {
        // Wrong key for this environment can't be told apart from corruption;
        // surface it rather than silently serving nothing.
        throw new Error(`[inf512] cannot open sealed value (${product}/${purpose}/${recordId})`);
      }
    },
  };
}
