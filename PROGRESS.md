# VEIL Browser — progress

Branch `build/veil-browser-12h`. Newest first. Each entry says what changed and how it was checked.

## 2 December 2026 (Europe/Moscow)

### State of the checks

| Check | Result on DESKTOP-TUMOL3M (Windows 10, Python 3.14, Node 26) |
| --- | --- |
| `pytest veil-qa/tests` | 114 passed, 3 skipped (the three `test_bootstrap_e2e` tests need `VEIL_UPSTREAM_SUBSET` / `VEIL_UPSTREAM_TBB`) |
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

6. **Real recut of the pending series against upstream.** New
   `veil-browser/tools/fetch_upstream_subset.py` downloads the 43 upstream
   files the patches touch by their blob ids (GitLab API, no Firefox clone)
   and verifies each. Cutting on that subset fixed 0007 (its hunk header
   pointed at line 1 of `000-tor-browser.js` instead of line 60) and 0003
   (placeholder blob id); 0001-0008 now apply cleanly with `git am`.
   `cut_patches.py`/`cut_build_patches.py` re-check the tree out with LF and
   `import_upstream_subset.py` turns off autocrlf, so a Windows host cuts the
   same bytes. The tor-browser-build series matches a fresh cut.

7. **`about:tor` audit against upstream.** A sparse upstream checkout found six
   places Tor Browser treats `about:tor` as the start page or sends users to it
   (address-bar blanking, page icon, blank-page reuse, new-tab detection, the
   post-update page, and about:torconnect's fallbacks). Patch 0002 now treats
   `about:veil-home` the same, so updates no longer open Tor Browser's page.
8. **Anonymity guard covers two more bypasses.** Tor Browser's own prefs set
   `network.dns.disabled=true` and `network.http.http3.enable=false`; changing
   either now takes VEIL offline until restored (patch 0003, Node tests).

9. **VEIL VPN pre-flight matches the guard**: it will not dial while local DNS
   or HTTP/3 is on (patch 0007 recut).
10. **The geosite list ships with the browser.** New tor-browser-build patch
    `veil-build/patches/pending/0002` fetches `dlc.dat` as an rbm input file
    from the URL in `geo-lock.json`, checked against the lock's SHA-256 by
    rbm, and installs it as `veil-geo/geosite.dat` beside the binary
    (`Contents/Resources` on macOS), where `VeilGeoNavigation` reads it. The
    cutter reads the URL and hash from the lock, and a test keeps them equal.
    Both build patches apply to `tbb-16.0-build1` with `git am`.

### Still open (needs something this host does not have)

- **0001 regeneration** needs `rsvg-convert` (Linux build host, `make patches`);
  it was replayed from the committed patch, subject renumbered to 1/7.
- **`test_bootstrap_e2e.py`** needs a Linux host (rsvg-convert, POSIX
  `bootstrap.sh`); set `VEIL_UPSTREAM_SUBSET` and `VEIL_UPSTREAM_TBB` there.
- **0005 [update]**: VEIL's MAR certificates replace Tor's. Needs the key
  ceremony; no certificate is invented here.
- **Reviews**: every pending patch needs its `Reviewed-by:` trailers
  (two for `network`) before it moves to the reviewed series.
- **Reproducible build** (`veil-build/build.sh`, `compare_builds.py`) runs on
  VEIL's Linux build hardware, not on this Windows PC.
- On a running build, check the side panel next to Firefox's sidebar when that
  is moved to the right.
