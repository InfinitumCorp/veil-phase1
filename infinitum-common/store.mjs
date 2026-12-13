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

/** Reads a 64-byte master key from hex or base64/base64url text. null = unset.
 *
 * Surrounding whitespace is ignored (keys read from files or secret mounts
 * usually end in a newline). Refused, without ever echoing the value:
 * non-text, whitespace-only or internal whitespace, non-canonical base64
 * (stray low bits: two spellings would name one key), wrong length, and an
 * all-zero key (a placeholder, not a secret). */
export function parseMasterKey(raw) {
  if (raw == null || raw === "") return null;
  const bad = () => new Error("INF512_MASTER_KEY must be 64 bytes as hex (128 chars) or base64");
  if (typeof raw !== "string") throw bad();
  const text = raw.trim();
  let k = null;
  if (HEX.test(text)) {
    k = Buffer.from(text, "hex");
  } else {
    const norm = text.replace(/-/g, "+").replace(/_/g, "/");
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(norm)) {
      const b = Buffer.from(norm, "base64");
      if (b.toString("base64").replace(/=+$/, "") === norm.replace(/=+$/, "")) k = b;
    }
  }
  if (!k || k.length !== 64) throw bad();
  if (k.every(x => x === 0)) {
    throw new Error("INF512_MASTER_KEY is all zero bytes: generate a random key");
  }
  return new Uint8Array(k);
}

// What seal() writes: the GCM header (INF5, v1, AES-256-GCM, HKDF-SHA-512,
// no flags), then salt, nonce and tag around at least an empty ciphertext.
const GCM_HEADER = [0x49, 0x4e, 0x46, 0x35, 0x01, 0x01, 0x01, 0x00];
const GCM_MIN_LEN = 8 + 32 + 12 + 16;

/** True when text is an envelope seal() could have written: canonical base64
 * (or base64url) of a whole GCM envelope. Anything looser (any text whose
 * bytes start "INF5", which Buffer's lenient base64 finds in more than one
 * might expect) would treat plaintext stored before a key was set as sealed,
 * and that value could never be read again. */
export function looksEnvelope(value) {
  if (typeof value !== "string") return false;
  const norm = value.replace(/-/g, "+").replace(/_/g, "/");
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(norm)) return false;
  const b = Buffer.from(norm, "base64");
  if (b.toString("base64").replace(/=+$/, "") !== norm.replace(/=+$/, "")) return false;
  return b.length >= GCM_MIN_LEN && GCM_HEADER.every((x, i) => b[i] === x);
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
      if (!looksEnvelope(stored)) return stored; // legacy plaintext
      // Sealed, but this environment has no key (unset or lost after values
      // were sealed): the same as a wrong key. Passing the ciphertext through
      // as if it were the value would, for example, make Cumulus://ID's email
      // lookup miss every sealed account and let a second account take its
      // email, and /CNDCTR/ run tasks with base64 for text.
      if (!MASTER) {
        throw Object.assign(new Error(`[inf512] sealed value but INF512_MASTER_KEY is not set (${product}/${purpose}/${recordId})`),
          { code: "INF512_OPEN" });
      }
      try {
        return new TextDecoder().decode(
          openGcm(MASTER, infoOf(purpose, recordId),
            new Uint8Array(Buffer.from(stored.replace(/-/g, "+").replace(/_/g, "/"), "base64"))));
      } catch {
        // Wrong key for this environment can't be told apart from corruption;
        // surface it rather than silently serving nothing.
        // code: callers must not mistake it for a damaged record and drop it
        // (a wrong key in the environment would then delete every sealed value).
        throw Object.assign(new Error(`[inf512] cannot open sealed value (${product}/${purpose}/${recordId})`),
          { code: "INF512_OPEN" });
      }
    },
  };
}
