#!/usr/bin/env bash
# Fork and pin upstream Tor Browser sources, then apply the VEIL patch series.
#
# Run on a build machine with network access. Idempotent: re-running resets
# the VEIL branches to the verified tags and applies the series again.
#
#   ./veil-build/bootstrap.sh [--work-dir DIR] [--skip-verify] [--pending]
#
# --skip-verify and --pending are for local experiments only; release builds
# never use them. --pending applies the patch series still awaiting review
# (veil-browser/patches/pending, veil-build/patches/pending).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WORK_DIR="${WORK_DIR:-$ROOT/work}"
VERIFY=1
PENDING=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --work-dir)
      [[ $# -ge 2 && -n "$2" ]] || { echo "--work-dir needs a directory" >&2; exit 2; }
      WORK_DIR="$2"; shift 2 ;;
    --skip-verify) VERIFY=0; shift ;;
    --pending) PENDING=1; shift ;;
    -h|--help) sed -n '2,10p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
done

# shellcheck source=veil.conf
source "$HERE/veil.conf"

die() { echo "bootstrap: $*" >&2; exit 1; }

[[ "$TOR_BROWSER_TAG" != CHANGE-ME* ]] \
  || die "TOR_BROWSER_TAG is not confirmed in veil.conf; run scripts/resolve_upstream.py"
[[ "$TOR_BROWSER_BUILD_TAG" != CHANGE-ME* ]] \
  || die "TOR_BROWSER_BUILD_TAG is not confirmed in veil.conf; run scripts/resolve_upstream.py"
if [[ $VERIFY -eq 1 && -z "${UPSTREAM_SIGNER_FPRS// }" ]]; then
  die "UPSTREAM_SIGNER_FPRS is empty in veil.conf; add the Tor Project signing key fingerprints"
fi
# Full fingerprints only (gpg prints them in upper case). A short key id could
# never match below anyway; say so instead of blaming the upstream tag.
SIGNERS=()
for signer in $UPSTREAM_SIGNER_FPRS; do
  signer="${signer^^}"
  [[ "$signer" =~ ^([0-9A-F]{40}|[0-9A-F]{64})$ ]] \
    || die "UPSTREAM_SIGNER_FPRS: '$signer' is not a full 40-character (or 64-character v5) fingerprint"
  SIGNERS+=("$signer")
done

for tool in git python3; do
  command -v "$tool" >/dev/null || die "missing tool: $tool"
done

mkdir -p "$WORK_DIR"
# rbm.local.conf hands this path to rbm, which runs inside tor-browser-build:
# it must be absolute, and fit in a single-quoted YAML string.
WORK_DIR="$(cd "$WORK_DIR" && pwd)"
[[ "$WORK_DIR" != *"'"* && "$WORK_DIR" != *$'\n'* ]] \
  || die "the work directory path must not contain a quote or a newline: $WORK_DIR"
echo "==> work directory: $WORK_DIR"
# The pin of an earlier run no longer describes these trees once they are reset
# below. If this run fails, build.sh must find none and refuse to build.
rm -f -- "$WORK_DIR/pin.lock"

# Verify upstream tags against VEIL's own copy of the signers' public keys
# (veil-build/keys/*.gpg, taken from tor-browser-build's keyring/), in a
# keyring used for nothing else.
if [[ $VERIFY -eq 1 ]]; then
  command -v gpg >/dev/null || die "missing tool: gpg"
  export GNUPGHOME="$WORK_DIR/.gnupg-upstream"
  # Git for Windows: keep GNUPGHOME as a POSIX path when bash starts git.exe,
  # or the MSYS gpg that git runs can't find this keyring. No-op elsewhere.
  export MSYS2_ENV_CONV_EXCL="GNUPGHOME${MSYS2_ENV_CONV_EXCL:+;$MSYS2_ENV_CONV_EXCL}"
  # mkdir -m fails on Git for Windows; chmod after works everywhere.
  rm -rf "$GNUPGHOME"; mkdir -p "$GNUPGHOME"; chmod 700 "$GNUPGHOME"
  shopt -s nullglob
  keys=("$HERE"/keys/*.gpg)
  shopt -u nullglob
  [[ ${#keys[@]} -gt 0 ]] || die "no upstream signer keys in veil-build/keys"
  gpg --batch --quiet --import "${keys[@]}" 2>/dev/null || die "could not import upstream signer keys"
fi

clone_pinned() {
  local url="$1" tag="$2" dir="$3" branch="$4"
  if [[ ! -d "$dir/.git" ]]; then
    echo "==> cloning $url"
    git -c core.hooksPath=/dev/null clone --no-checkout "$url" "$dir"
  fi
  echo "==> fetching tag $tag"
  git -C "$dir" fetch --force origin "refs/tags/$tag:refs/tags/$tag"

  if [[ $VERIFY -eq 1 ]]; then
    echo "==> verifying signature on $tag"
    local status signer ok=0
    status="$(git -C "$dir" verify-tag --raw "$tag" 2>&1)" \
      || die "signature check failed for $tag"
    for signer in "${SIGNERS[@]}"; do
      # VALIDSIG lists the signing subkey first and the primary key last;
      # accept the tag if either matches an allowed fingerprint. Only real
      # gpg status lines count.
      if grep -Eq "^\[GNUPG:\] VALIDSIG (.* )?${signer}( |\$)" <<<"$status"; then
        ok=1
      fi
    done
    [[ $ok -eq 1 ]] || die "$tag is not signed by an allowed upstream key"
    # The signature covers the name inside the tag object, not the ref it was
    # fetched as: an older signed release re-published as refs/tags/$tag
    # would pass the check above. The signed name must be the pinned one.
    local named
    named="$(git -C "$dir" cat-file tag "refs/tags/$tag" | awk '/^$/ { exit } /^tag / { print substr($0, 5); exit }')"
    [[ "$named" == "$tag" ]] \
      || die "refs/tags/$tag holds a signed tag named '$named'; refusing a tag published under another name"
  fi

  # Always start the VEIL branch from the verified tag, so re-running
  # bootstrap gives the same result instead of applying patches twice.
  # No post-checkout hook of the builder's own may edit the verified tree.
  git -C "$dir" -c core.hooksPath=/dev/null checkout --quiet --force -B "$branch" "refs/tags/$tag"
  git -C "$dir" clean --quiet -fdx
}

clone_pinned "$TOR_BROWSER_BUILD_URL" "$TOR_BROWSER_BUILD_TAG" \
  "$WORK_DIR/tor-browser-build" "$VEIL_BUILD_BRANCH"
clone_pinned "$TOR_BROWSER_URL" "$TOR_BROWSER_TAG" \
  "$WORK_DIR/tor-browser" "$VEIL_BROWSER_BRANCH"

BROWSER_PATCHES="$ROOT/veil-browser/patches"
BUILD_PATCHES="$ROOT/veil-build/patches"
APPLY_FLAGS=()
if [[ $PENDING -eq 1 ]]; then
  echo "==> WARNING: applying patch series that are still awaiting review"
  BROWSER_PATCHES="$BROWSER_PATCHES/pending"
  BUILD_PATCHES="$BUILD_PATCHES/pending"
  APPLY_FLAGS=(--pending)
fi
# No hooks of the builder's own (a commit-msg hook adding a Change-Id line would
# change the VEIL commit id that pin.lock records and compare_builds checks).
GIT_ID=(-c user.name="VEIL bootstrap" -c user.email=bootstrap@veil.invalid -c commit.gpgSign=false
        -c core.hooksPath=/dev/null -c i18n.commitEncoding=UTF-8)
# git am records a committer; don't depend on the build machine's git config.
export GIT_COMMITTER_NAME="VEIL bootstrap" GIT_COMMITTER_EMAIL="bootstrap@veil.invalid"

echo "==> applying VEIL patch series to tor-browser"
python3 "$ROOT/veil-browser/tools/veil_patches.py" apply "${APPLY_FLAGS[@]}" \
  "$BROWSER_PATCHES" "$WORK_DIR/tor-browser"
# An empty or partly reviewed series applies cleanly. pin.lock would then say
# "reviewed" for a browser that never takes itself offline when Tor is bypassed.
[[ -f "$WORK_DIR/tor-browser/browser/components/veil/VeilAnonymityGuard.sys.mjs" ]] \
  || die "the patch series did not add VEIL's anonymity guard (the reviewed series is incomplete; --pending applies the series awaiting review)"

grep -q 'there is no way to run without Tor' \
  "$WORK_DIR/tor-browser/toolkit/components/tor-launcher/TorProviderBuilder.sys.mjs" 2>/dev/null \
  || die "the patch series did not remove TOR_PROVIDER=none (the reviewed series is incomplete; --pending applies the series awaiting review)"

if [[ -d "$BUILD_PATCHES" ]]; then
  echo "==> applying VEIL patch series to tor-browser-build"
  python3 "$ROOT/veil-browser/tools/veil_patches.py" apply "${APPLY_FLAGS[@]}" \
    "$BUILD_PATCHES" "$WORK_DIR/tor-browser-build"
fi
# Without that series (or with an empty one) tor-browser-build ignores
# rbm.local.conf and builds stock Tor Browser, with Tor's update server.
grep -q veil_browser_commit "$WORK_DIR/tor-browser-build/projects/firefox/config" 2>/dev/null \
  || die "the patch series did not point tor-browser-build at VEIL's browser (the reviewed build series is incomplete; --pending applies the series awaiting review)"

# The app registry ships only if its signature verifies. tor-browser-build
# builds from git, so the generated files are committed on the VEIL branch.
GENERATED="$WORK_DIR/tor-browser/browser/components/veil/content/generated"
if [[ -d "$(dirname "$GENERATED")" ]]; then
  echo "==> verifying and bundling the signed app registry"
  python3 "$ROOT/veil-chrome/tools/registry_tool.py" build \
    "$ROOT/veil-chrome/registry/registry.json" "$ROOT/veil-chrome/registry/keys" \
    "$GENERATED/registry.js" || die "the app registry is not signed by a VEIL key; sign it first"
  git -C "$WORK_DIR/tor-browser" add -f "$GENERATED/registry.js" "$GENERATED/registry.json"
  # Dated like the commit below it, time zone included, so every builder records
  # the same VEIL commit id. (A date without its zone takes the builder's own.)
  REGISTRY_DATE="$(git -C "$WORK_DIR/tor-browser" log -1 --format=%cd --date=raw HEAD)"
  # The author too: a builder's own GIT_AUTHOR_NAME/EMAIL would beat user.name.
  GIT_AUTHOR_NAME="VEIL bootstrap" GIT_AUTHOR_EMAIL="bootstrap@veil.invalid" \
  GIT_AUTHOR_DATE="$REGISTRY_DATE" GIT_COMMITTER_DATE="$REGISTRY_DATE" \
    git -C "$WORK_DIR/tor-browser" "${GIT_ID[@]}" commit -q --no-verify -m "VEIL app registry (verified, generated by bootstrap.sh)"
fi

# Tell tor-browser-build which VEIL commit to build (patch 0001 in veil-build/patches).
VEIL_BROWSER_COMMIT="$(git -C "$WORK_DIR/tor-browser" rev-parse HEAD)"
cat > "$WORK_DIR/tor-browser-build/rbm.local.conf" <<CONF
# Written by veil-build/bootstrap.sh. Do not edit.
var:
  veil_browser_git_url: '$WORK_DIR/tor-browser'
  veil_browser_commit: '$VEIL_BROWSER_COMMIT'
CONF

# Record exactly what was checked out, for the release manifest.
{
  echo "tor_browser_version=$TOR_BROWSER_VERSION"
  echo "tor_browser_esr=$TOR_BROWSER_ESR"
  echo "tor_browser_build_tag=$TOR_BROWSER_BUILD_TAG"
  echo "tor_browser_build_commit=$(git -C "$WORK_DIR/tor-browser-build" rev-parse "refs/tags/$TOR_BROWSER_BUILD_TAG^{commit}")"
  echo "tor_browser_tag=$TOR_BROWSER_TAG"
  echo "tor_browser_commit=$(git -C "$WORK_DIR/tor-browser" rev-parse "refs/tags/$TOR_BROWSER_TAG^{commit}")"
  echo "veil_browser_head=$VEIL_BROWSER_COMMIT"
  echo "veil_build_head=$(git -C "$WORK_DIR/tor-browser-build" rev-parse HEAD)"
  echo "veil_patches=$([[ $PENDING -eq 1 ]] && echo pending-review || echo reviewed)"
  echo "upstream_verified=$([[ $VERIFY -eq 1 ]] && echo yes || echo no)"
} > "$WORK_DIR/pin.lock"

echo "==> done. Pin recorded in $WORK_DIR/pin.lock"
