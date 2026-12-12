#!/usr/bin/env bash
# Build one VEIL target with tor-browser-build after bootstrap.sh has run.
#
#   ./veil-build/build.sh <target> [release|alpha|nightly]
#
# Targets follow tor-browser-build naming, e.g. linux-x86_64, linux-aarch64,
# windows-x86_64, macos. The heavy lifting (pinned toolchains, containers,
# no network after source fetch) is tor-browser-build's own; this wrapper
# only selects the channel and collects artifacts with their hashes.
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/.." && pwd)"
WORK_DIR="${WORK_DIR:-$ROOT/work}"
TARGET="${1:?usage: build.sh <target> [channel]}"
CHANNEL="${2:-release}"

case "$CHANNEL" in release|alpha|nightly) ;; *) echo "bad channel: $CHANNEL" >&2; exit 2 ;; esac
# The target names a directory under work/out and a make target: plain names only.
[[ "$TARGET" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo "bad target: $TARGET" >&2; exit 2; }
[[ -f "$WORK_DIR/pin.lock" ]] || { echo "run bootstrap.sh first" >&2; exit 1; }

TBB="$WORK_DIR/tor-browser-build"
OUT="$WORK_DIR/out/$CHANNEL/$TARGET"

echo "==> building $TARGET on channel $CHANNEL"
# tor-browser-build exposes make targets per channel and platform; the exact
# target name is checked against `make help` so a renamed target fails loudly.
MAKE_TARGET="$CHANNEL-$TARGET"
# The listing is read whole first: piped into grep -q, make could die of
# SIGPIPE once grep had its match, and pipefail turned that into "no target".
# A name matches only whole (grep -w counts "-" as a word break, so "linux"
# matched "release-linux-x86_64").
MAKE_HELP="$(make -C "$TBB" help 2>/dev/null || true)"
if ! [[ " $(tr -s '[:space:]' ' ' <<<"$MAKE_HELP") " == *" $MAKE_TARGET "* ]]; then
  echo "tor-browser-build has no target '$MAKE_TARGET'; check 'make -C $TBB help'" >&2
  exit 1
fi
# Artifacts are told apart by a stamp taken just before this build, not by
# pin.lock: every target built since bootstrap is newer than pin.lock, so a
# second target would otherwise collect (and hash) the first one's artifacts.
STAMP="$(mktemp "$WORK_DIR/.build-stamp.XXXXXX")"
trap 'rm -f -- "$STAMP"' EXIT
make -C "$TBB" "$MAKE_TARGET"

echo "==> collecting artifacts"
# Start from an empty directory: leftovers of an earlier run (old artifacts,
# its pin.lock and sha256sums.txt) would otherwise be hashed as artifacts and
# make two builders' sums differ (Gate 1).
rm -rf -- "$OUT"
mkdir -p "$OUT"
mapfile -d '' built < <(find "$TBB/$CHANNEL" -type f -newer "$STAMP" -print0)
# Artifacts are collected flat: two with the same file name in different
# folders would overwrite each other, and the file system's listing order
# would pick which one gets hashed. Stop instead. The names sha256sums.txt
# and pin.lock are this script's own.
dups="$(for f in "${built[@]}"; do printf '%s\n' "${f##*/}"; done | LC_ALL=C sort | uniq -d)"
if [[ -n "$dups" ]]; then
  echo "this build wrote several artifacts with the same name; collecting them flat would lose some:" >&2
  sed 's/^/  /' <<<"$dups" >&2
  exit 1
fi
for f in "${built[@]}"; do
  case "${f##*/}" in
    sha256sums.txt|pin.lock) echo "this build wrote an artifact named ${f##*/}, which build.sh writes itself: $f" >&2; exit 1 ;;
  esac
done
if (( ${#built[@]} )); then cp -t "$OUT" -- "${built[@]}"; fi
shopt -s nullglob
artifacts=("$OUT"/*)
if (( ${#artifacts[@]} == 0 )); then
  echo "this build wrote no artifacts under $TBB/$CHANNEL (if make had nothing to rebuild, move the old output out of $TBB/$CHANNEL and run again)" >&2
  exit 1
fi
( cd "$OUT" && LC_ALL=C sha256sum -- * > sha256sums.txt.tmp && mv sha256sums.txt.tmp sha256sums.txt )
cp "$WORK_DIR/pin.lock" "$OUT/pin.lock"
# Which build this is: release_manifest.py refuses to sign a nightly (or
# another platform's) files as something else.
printf 'channel=%s\ntarget=%s\n' "$CHANNEL" "$TARGET" >> "$OUT/pin.lock"
echo "==> artifacts and hashes in $OUT"
