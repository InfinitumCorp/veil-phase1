# Wiring VEIL into Tor Browser

The patches are generated, not hand-edited: `veil-browser/tools/cut_patches.py`
applies each change to a tor-browser tree at the pinned commit, commits it with
VEIL trailers and writes the series with `git format-patch`. Every edit to an
upstream file is anchored on exact text, so a rebase that moves something stops
with the file and anchor instead of guessing. Cutting is byte-reproducible, and
`veil-qa/tests/test_bootstrap_e2e.py` fails if the committed series is stale.

    make patches      # needs VEIL_UPSTREAM_SUBSET and VEIL_UPSTREAM_TBB (see below)

Cut against tor-browser `a78fdb0765d143721ca0a9587ae738c0f9694df2`
(tag `tor-browser-153.8.0esr-16.0-1-build2`, Tor Browser 16.0.3 / Firefox ESR 153.8.0).

## Series (veil-browser/patches/pending, awaiting review)

| # | Tag | What it does | Upstream files touched |
| --- | --- | --- | --- |
| 0001 | branding | VEIL names, vendor, URLs and icons in `browser/branding/tb-release` (tor-browser-build builds `tb-<channel>`) | branding only; icons from `veil-browser/branding/make_branding.py` |
| 0002 | chrome | `browser/components/veil` (start page, sign-in, side panel); `about:veil-home` replaces `about:tor` as home/new tab | `browser/components/moz.build`, `about/AboutRedirector.cpp`, `about/components.conf`, `app/profile/000-tor-browser.js`, `DesktopActorRegistry.sys.mjs`, `toolkit/modules/RemotePageAccessManager.sys.mjs`, `BrowserGlue.sys.mjs`, `base/content/browser-init.js`, `navigator-toolbox.inc.xhtml`, `browser.xhtml`; and every place Tor Browser treats `about:tor` as the start page: `browser.js`, `browser-places.js`, `utilityOverlay.js`, `BrowserContentHandler.sys.mjs`, `torconnect/TorConnect{Child,Parent}.sys.mjs` |
| 0003 | network | Anonymity guard, started first in `_beforeUIStartup` | `BrowserGlue.sys.mjs` |
| 0004 | network | `TOR_PROVIDER=none` no longer turns Tor off; mock provider only under test automation | `tor-launcher/TorProviderBuilder.sys.mjs`, `TorLauncherUtil.sys.mjs` |
| 0005 | update | VEIL's MAR certificates replace Tor's in `toolkit/mozapps/update/updater` (release, nightly) and alpha gets its own pair in `moz.build` | `updater/moz.build`, `release_*.der`, `nightly_aurora_level3_*.der`, new `alpha_*.der`. **Not cut yet**: `cut_patches.py` cuts it as soon as the six certificates from VEIL's key ceremony are in `veil-update/certs` (see its README); the subset already carries these files |
| 0006 | chrome | `@scalvs` / `@cndctr` address-bar commands | `urlbar/UrlbarProvidersManager.sys.mjs` (`localProviderModules`) |
| 0007 | network | Optional VEIL VPN in front of Tor, off unless `veil.vpn.enabled` | `000-tor-browser.js` (one default pref), `browser/components/veil` modules. No chrome |
| 0008 | chrome | Optional top-level ad and tracker blocking from local, hash-pinned geo lists, off unless `veil.geosite.extraBlocking` | `browser/components/veil` only (modules, `content/geo/geo-lock.json`). No chrome, no default pref |
| 0009 | chrome | Usage for Infinitum HRVST while signed in (`VeilHRVST`); idle until the registry names `hrvst.endpoint`. Lines mentioning HRVST in `VeilBrowser` and `AboutVeilHomeParent` are kept out of 0002-0008 by `module_text` | `browser/components/veil` only (modules, `moz.build`). No chrome, no pref |

`veil-build/patches/pending/0001` makes tor-browser-build build the VEIL branch
(by commit, from `rbm.local.conf` written by bootstrap.sh) with VEIL's update URL
and MAR channel IDs; without it, the build would produce stock Tor Browser.
`veil-build/patches/pending/0002` [content] adds the pinned v2fly geosite list
(URL and SHA-256 from `veil-browser/data/geo/geo-lock.json`) as an rbm input file
of the browser project and installs it as `veil-geo/geosite.dat` beside the
binary, where `VeilGeoNavigation` reads it when `veil.geosite.extraBlocking` is on.

## Layout inside the tree

- Modules are `moz-src:///browser/components/veil/*.sys.mjs` (`MOZ_SRC_FILES`).
- Chrome content is `chrome://browser/content/veil/` (`jar.mn`): `home/`, `shared/`,
  `icons/`, `veil-browser.css`, and `generated/registry.{js,json}`, which bootstrap.sh
  writes from the signed registry and commits on the VEIL branch. The build fails
  without them, so an unsigned registry can't ship.
- `about:veil-home` uses the same flags as `about:tor` (unprivileged content
  process); its actor uses `RemotePageChild`, limited by `RemotePageAccessManager`
  to the messages in `veil-chrome/src/shared/bridge.js` (cut_patches.py reads the
  list from there, so they can't drift).

## Confirmed on ESR 153 (tor-browser 16.0)

- New Identity: `window.NewIdentityButton.onCommand()`; observers get `new-identity-requested`.
- Tor status: `TorConnect.stageName` with `TorConnectStage` names (`Bootstrapped`, `Offline`, `FinalError`, ...).
- New circuit: `TorDomainIsolator.newCircuitForBrowser(browser)` (moz-src module).
- Address bar: `async isActive`, sync `getPriority`, `new UrlbarResult({type, source, heuristic, payload})`,
  `getViewTemplate`/`getViewUpdate`, `onEngagement(queryContext, controller, details)`; providers are
  listed in `localProviderModules` with `supportedSAPs`.

## Getting the upstream trees

The full tor-browser clone needs gitlab.torproject.org and a lot of disk.
Instead, fetch only the files the patches touch, by the git blob ids the
patches already name, and import them; both steps reject any file whose hash
doesn't match:

    make upstream-subset      # work/subset.tar, then work/subset

Point `VEIL_UPSTREAM_SUBSET` at `work/subset` and `VEIL_UPSTREAM_TBB` at a
tor-browser-build clone at the `TOR_BROWSER_BUILD_TAG` in `veil-build/veil.conf`,
then `make patches`.

Moving to a newer upstream release (after `make upstream-watch` reports one):

    python3 -I veil-browser/tools/fetch_upstream_subset.py work/subset.tar \n        --tag <new tor-browser tag> --rebase-onto work/tb-trees

fetches the same files at the new signed tag (blob ids from that tag's own
tree, about a minute of tree objects and no Firefox clone). Import it, recut,
and update `veil.conf` with `resolve_upstream.py`.

## Rebased onto Tor Browser 16.0.3 (2 December 2026)

- `upstream_watch.py` found 16.0.1, 16.0.2 and 16.0.3 past their 72-hour
  deadlines. Both 16.0.3 tags verify against `veil-build/keys` (Pier Angelo
  Vendrame's signing subkey of the already-trusted primary key).
- The subset was fetched at `tor-browser-153.8.0esr-16.0-1-build2` with
  `--rebase-onto`. Every anchor still matches; the only upstream change in
  a file VEIL touches is `DesktopActorRegistry.sys.mjs` (0002's pre-image id
  changed, the hunk did not). 0001 replays unchanged.
- `veil-build/patches/pending` was recut on `tbb-16.0.3-build1`; only
  context lines changed.

## Checked against upstream (2 December 2026, Tor Browser 16.0)

- The pending series was recut against the verified subset. 0002-0008 and
  `series` are byte-for-byte the cutter's output (that recut fixed a
  malformed hunk header in 0007 and a placeholder blob id in 0003), and the
  whole series applies with `git am`. 0001 was replayed from the committed
  patch because `rsvg-convert` was not on that host; a Linux build host
  regenerates it with `make patches`.
- `veil-build/patches/pending` matches a fresh `cut_build_patches.py` cut
  of tor-browser-build `tbb-16.0-build1`.
- A grep of upstream `browser/` and `toolkit/` for `about:tor` found six
  places that treat it as the start page or send users to it; 0002 now
  handles each for `about:veil-home`. The rest are Tor's own about:tor
  page code (`abouttor/`, its actor, new-tab preloading), which VEIL leaves
  registered and unused.
- Tor Browser sets `network.dns.disabled=true` and
  `network.http.http3.enable=false` to prevent proxy bypasses; the
  anonymity guard (0003) now fails closed if either is changed.
- `browser/components/urlbar/metrics.yaml` names providers only inside the
  `provider` field's description text; no schema or test enforces the list,
  so `VeilUrlbarProvider` needs no entry.
- `abouttor/HomepageOverride.sys.mjs` does not mention `about:tor`; it only
  sets `browser.startup.homepage` from `TOR_DEFAULT_HOMEPAGE` when the user
  has not set one, which still works with `about:veil-home` as the default.
- The side panel attaches to `hbox#browser`, which ESR 153 still has
  (`browser-box.inc.xhtml`: sidebar container and box, `#tabbrowser-tabbox`,
  the collapsed AI window box); VEIL's splitter and panel go last, to the
  right of the page area.

## Still to check on a running build

- How the panel looks next to Firefox's sidebar when that is moved to the
  right (`sidebar.position_start=false`).
