# Vendored upstream: InfinitumCorp/infinitum-crypto

- Repo: `InfinitumCorp/infinitum-crypto`, branch `feat/inf512-v1`
- Upstream commit: **6d7b7751354059ee594cf3635e9cdf07780da371** ("Add README and SECURITY-ENCRYPTION.md")
- Vendored into `third_party/inf512-v1/`:
  - `src/format.ts`, `src/node.ts`, `src/web.ts`, `src/index.ts` — byte-identical to upstream
  - `vectors/inf512-v1.json` — byte-identical to upstream (frozen known-answer vectors)
  - `README.md`, `SECURITY-ENCRYPTION.md` — byte-identical to upstream
  - `dist/*.js` — compiled from those exact sources; the sources stay untouched.

## Why dist is committed alongside src

veil-phase1's Node services (`cumulus-id`, `apps/cndctr`, `infinitum-common`) run plain Node ESM
with no TypeScript toolchain and no third-party npm dependencies. The compiled `.js` files are
produced from the vendored sources exactly as built here:

```
tsc --target es2022 --module nodenext --moduleResolution nodenext --strict --skipLibCheck \
  --types node src/index.ts src/web.ts        # tsc 5.6, @types/node@24 for types only
```

(The `.d.ts` files are emitted too but are not committed — plain JS consumers don't read them.)

To update: copy newer files from upstream, re-run the same command, and update this SHA.
Do not edit vendored sources by hand; the vectors are the contract.

## Apple (Swift) reference

The Swift reference sources live in the upstream repo under `ios/Sources/Inf5/`
(`Inf5.swift` = GCM/HKDF/HMAC via CryptoKit, `Xts.swift` = XTS via CommonCrypto).
For this repo they are ported into `apps/apple/VeilLogic/Sources/VeilLogic/Inf5.swift`
and `Inf5Xts.swift`, adapted to package imports only; behavior is checked against the
same frozen vectors by `VeilLogicTests`. The upstream Swift files stay byte-unmodified
in `InfinitumCorp/infinitum-crypto`.
