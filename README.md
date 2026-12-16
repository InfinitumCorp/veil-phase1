# VEIL — Phase I: Browser Foundation

VEIL is Infinitum's Tor-first secure browser. This tree holds everything VEIL
owns for Phase I. The upstream code (Tor Browser and its build system) is
fetched and pinned by `veil-build/bootstrap.sh` on the build machines; it is
never vendored here.

| Directory | Becomes repository | Holds |
| --- | --- | --- |
| `veil-build/` | veil-build | Upstream pin, bootstrap, reproducibility check |
| `veil-browser/` | veil-browser | VEIL patches on top of tor-browser, the patch linter, and VEIL's browser modules (`src/`) |
| `veil-chrome/` | veil-chrome | The start page and the signed app list |
| `veil-update/` | veil-update | Update channels and signed release manifests |
| `veil-qa/` | veil-qa | Test suites run in CI and against built browsers |
| `veil-prototype/` | — | Clickable web version of the browser, for demos and testing |
| `apps/apple/` | — | Native macOS and iOS VEIL app (SwiftUI and WebKit) |
| `cumulus-id/` | cumulus-id | Cumulus://ID: sign-in for VEIL and every Infinitum app |
| `apps/scalvs/`, `apps/cndctr/` | scalvs, cndctr | SCALVS.ai and /CNDCTR/, which run in VEIL's side panel |
| `infinitum-common/` | infinitum-common | Shared server toolkit and "Sign in with Cumulus://ID" for apps |

## The rule everything here enforces

VEIL is always anonymous. It has one workspace, every connection goes over
Tor with no direct fallback, and `veil-browser/src/VeilAnonymityGuard.sys.mjs`
takes the browser offline if any setting would let traffic bypass Tor.
Sign In (top right of the start page) signs in with Cumulus://ID. It also
goes over Tor, so it never reveals the user's IP address or location.
Geo lists, when a maintainer has fetched them, stay on disk. They can tag
an address the browser already has, or block ad and tracker domains if the
user turns that setting on. They do not choose a route and they do not
resolve a name. The setting is off unless the user enables it.

To websites, VEIL must look identical to stock Tor Browser. VEIL features
live in browser chrome, never in anything web content can observe.

## Try it

```sh
make demo          # Cumulus://ID, SCALVS.ai, /CNDCTR/ and the VEIL prototype
                   # then open http://localhost:8410
```

Needs Node 22 or newer and nothing else. In the prototype:

- **Start page:** Mail, Apps (the consumer apps) and Sign In at the top right;
  /CNDCTR/ and SCALVS.ai along the bottom open in the side panel.
- **Address bar:** `@scalvs` or `@scalus` followed by a question, `@cndctr` or
  `@conductor` followed by a command ("every weekday at 9 remind me to …").
  Commands are never sent to a search engine or saved.
- **Sign In:** creates or uses a Cumulus://ID; the apps then sign in with one click.
- **Sign out:** Cumulus://ID asks for confirmation when another site sends the browser to `/logout`.
- **Forms:** Cumulus://ID refuses a sign-in, sign-up, password or sign-out form that the browser says came from another site or a sibling subdomain.
- **Address limits:** per address, 20 sign-ups an hour and 100 failed sign-ins in
  15 minutes (on top of 5 per email). Behind a reverse proxy set
  `CID_TRUST_PROXY=1` (only then), or everyone shares the proxy's limits.
- **https:** a service whose public address is https (`CID_ISSUER` for Cumulus://ID,
  `SCALVS_URL`, `CNDCTR_URL`) sends `Strict-Transport-Security` for a year, so
  browsers stop using plain http for that host name (all its ports). Its cookies are
  named `__Host-…`, so a sibling subdomain can't plant a session or form token.
- **Change password:** on the Cumulus://ID account page; it ends that account's other Cumulus://ID sessions and tokens. Apps with a `backchannel_logout_uri` (below) are told to sign the account out (retried for 13 hours while Cumulus://ID is in use; `/CNDCTR/` tasks keep running); other apps keep their session for up to 12 hours.
- **Delete account:** on the Cumulus://ID account page, confirmed with the password. It removes the
  name, email and password hash and ends that account's Cumulus://ID sessions and tokens. A client
  registered in `CID_CLIENTS` with a `backchannel_logout_uri` (for the Infinitum apps,
  `<app url>/auth/backchannel-logout`; `make demo` sets it) is sent a signed notice: the app signs the
  account out and /CNDCTR/ cancels its scheduled tasks (notes and activity are kept). An app that
  can't be reached is retried while Cumulus://ID is in use, for 7 days. Apps without the address
  are not told.
- **/CNDCTR/ times:** the time goes before the command ("in 20 minutes remind me to stretch") or right after "remind me" ("remind me in 20 minutes to stretch"). A time written at the end of a reminder is part of its text: it runs at once, and the reply suggests the command with the time first.
- **/CNDCTR/ restarts:** a scheduled question still waiting on SCALVS.ai is not asked again; the activity feed says it went unanswered.
- **/CNDCTR/ notes:** `notes` lists the newest 20 with numbers, `notes 2` the next 20, and `delete note 2` removes one. An account holds 200 notes; past that a new one is refused, not an old one erased (the activity feed's earlier "Saved note" line stays until it ages out).
- **SCALVS.ai** needs a model to answer: set `ANTHROPIC_API_KEY` before `make demo`.
  Without one it says so instead of answering. An answer that hits the length
  limit (4096 tokens, thinking included) is marked as cut off. Anonymous questions are limited
  per address (20 a minute); behind a reverse proxy set `SCALVS_TRUST_PROXY=1`
  so the address the proxy adds to `X-Forwarded-For` is used (only then: without
  a proxy that header is the client's own claim).
- **Data:** each service keeps its accounts and keys in its data folder
  (`CID_DATA`, `CNDCTR_DATA`, `SCALVS_DATA`; default `data/` next to each
  server, which git ignores). A damaged
  `users.json` / `accounts.json` (unreadable JSON, or a `users` / `accounts`
  table that isn't an object) stops the service with an error instead of
  being replaced by an empty one; restore it from a backup or move it aside.
- **Running an app server on its own** (`node apps/scalvs/server.mjs`, `apps/cndctr/server.mjs`):
  set its Cumulus://ID client secret (`SCALVS_CLIENT_SECRET`, `CNDCTR_CLIENT_SECRET`)
  first; without it the server refuses to start. `make demo` sets them for you.

The prototype runs on this machine without Tor. In VEIL, every connection goes over Tor.

## Quick start

```sh
# Run every test that does not need a built browser (Python 3, Node 22, pytest, Chrome for the browser tests)
make test

# On a build machine (needs network, Docker/Podman, ~150 GB disk):
python3 veil-build/scripts/resolve_upstream.py   # find the signed 16.0 tags; review signers
python3 veil-build/scripts/resolve_upstream.py --write --trust <FPR>...
./veil-build/bootstrap.sh            # fork + pin upstream, apply VEIL patches
./veil-build/bootstrap.sh --pending  # development: also apply the series awaiting review
./veil-build/build.sh linux-x86_64   # reproducible build via tor-browser-build
```

## Phase I gates (from the build plan)

1. Fork and reproduce — `veil-build/scripts/compare_builds.py` must report identical hashes from two builders.
2. Always anonymous — the anonymity guard tests, plus `veil-qa/browser/` leak and fingerprint suites, pass.
3. Start page — `veil-qa/tests/test_chrome.py` proves zero remote requests from the start page.
4. Updates — `veil-qa/tests/test_update.py` tamper and downgrade tests pass.
5. External audit and public beta.

The Tor Browser patches are generated by `veil-browser/tools/cut_patches.py`
(and `veil-build/tools/cut_build_patches.py` for tor-browser-build) against the
pinned upstream commit; the series awaiting review is in `veil-browser/patches/pending`.
`veil-browser/src/glue/PATCH-NOTES.md` explains what each patch changes.

Base: **Tor Browser 16.0 series (Firefox ESR 153)**, released October 29, 2026.
