# VEIL Browser — progress

Branch `build/veil-browser-12h`. Newest first. Each entry says what changed and how it was checked.

## 2 December 2026 (Europe/Moscow)

### State of the checks

| Check | Result on DESKTOP-TUMOL3M (Windows 10, Python 3.14, Node 26) |
| --- | --- |
| `pytest veil-qa/tests` | 107 passed, 3 skipped (the three `test_bootstrap_e2e` tests need `VEIL_UPSTREAM_SUBSET` / `VEIL_UPSTREAM_TBB`) |
| Patch lint, reviewed series (`veil_patches.py lint veil-browser/patches`) | passes (0 reviewed patches yet) |
| Patch lint, pending series (`--pending`) | 7 patches (0001–0004, 0006–0008), all awaiting review |
| `bash -n` on `bootstrap.sh`, `build.sh` | passes |
| `apple-logic` (Swift VeilLogic) | not run here: no Swift toolchain on Windows. Runs in the Apple workflow and on Linux CI |
| Chrome-driven tests (start page, collector, prototype end to end) | pass with Chrome 158 |

Running the checks on Windows without `make`:

```sh
python veil-browser/tools/veil_patches.py lint veil-browser/patches
python veil-browser/tools/veil_patches.py lint --pending veil-browser/patches/pending
python -m pytest -q veil-qa/tests
```

### Done this session

1. **Windows build hosts produce the same bytes as Linux.** Every text read
   and write in VEIL's Python (registry signing, release manifests, patch
   cutting, branding, geo fetch) now names UTF-8 and LF. Before, a Russian
   Windows host signed "SCALVS.ai™" as cp1251 mojibake and wrote CRLF.
   `veil-qa/tests/test_portability.py` enforces it (AST scan) and signs and
   verifies a registry with non-ASCII names.
2. **`.gitattributes` keeps LF on every checkout**, so `core.autocrlf=true`
   no longer turns patches, shell scripts and the signed registry into CRLF.
3. **The QA suites run on Windows.** JS suites import by file URL; bash and
   gpg come from Git for Windows with MSYS paths (`veil-qa/tests/_platform.py`);
   gpg's test home is short enough for the agent socket (also safer on Linux);
   Chrome is found in its standard install paths or `$VEIL_QA_CHROME`.
4. **Patch 0008: optional ad and tracker blocking is now real.** Before, only
   the list parser existed; nothing read `veil.geosite.extraBlocking`.
   - `veil-browser/src/VeilGeoBlock.sys.mjs`: loads `geosite.dat` only when the
     setting is `true`, only if its SHA-256 matches `geo-lock.json`; keeps only
     the ad categories; blocks only top-level http(s) navigations. 15 Node tests.
   - `veil-browser/src/glue/VeilGeoNavigation.sys.mjs`: pref observer, reads
     `<profile>/veil-geo/geosite.dat` or `<install>/veil-geo/geosite.dat`, and
     cancels the document load in `http-on-modify-request` before it is sent.
   - `veil-browser/patches/pending/0008-*.patch`, cut by `cut_patches.p0008`
     on the VEIL component rebuilt from 0001–0007. Touches no upstream file,
     no chrome UI, no default pref.
5. **CI**: `ci.yml` cancels superseded runs and pins Node 22 (README minimum).

### Still open (needs something this host does not have)

- **Full recut of `patches/pending`** against the tor-browser tree
  (`make patches` with `VEIL_UPSTREAM_SUBSET`/`VEIL_UPSTREAM_TBB`). 0007 and
  0008 were cut without it; a full recut sets the `[PATCH n/7]` subjects and
  makes `test_committed_patches_match_a_fresh_cut` pass.
- **0005 [update]**: VEIL's MAR certificates replace Tor's. Needs the key
  ceremony; no certificate is invented here.
- **Reviews**: every pending patch needs its `Reviewed-by:` trailers
  (two for `network`) before it moves to the reviewed series.
- **Reproducible build** (`veil-build/build.sh`, `compare_builds.py`) runs on
  VEIL's Linux build hardware, not on this Windows PC.
- On a full build, check: `urlbar/metrics.yaml` provider names, other
  hard-coded `about:tor` references, side-panel layout in ESR 153.
- Packaging the pinned `geosite.dat` into the install's `veil-geo/` folder is a
  build-pipeline step (the file is fetched by `fetch_geo.py`, never committed).
