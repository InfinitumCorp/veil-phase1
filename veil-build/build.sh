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
[[ -f "$WORK_DIR/pin.lock" ]] || { echo "run bootstrap.sh first" >&2; exit 1; }

TBB="$WORK_DIR/tor-browser-build"
OUT="$WORK_DIR/out/$CHANNEL/$TARGET"
PROJECT=torbrowser
# projects/release/config publishes to <projectname>/<channel>/<signed
# status>/<version>-<build>/ under tor-browser-build, with subfolders. rbm
# fills it from its cache (out/), keeping each file's original timestamp,
# so "newer than" cannot tell this build's files from old ones. Instead the
# publish folder is emptied first; after make, all of it is this build's.
RELEASE_DIR="$TBB/$PROJECT/$CHANNEL"

echo "==> building $TARGET on channel $CHANNEL"
# tor-browser-build names its targets <project>-<channel>-<platform>, e.g.
# torbrowser-release-linux-x86_64 (it has no `make help`). The target is
# checked against its Makefile so a renamed target fails loudly instead of
# building something else.
MAKE_TARGET="$PROJECT-$CHANNEL-$TARGET"
if ! grep -q "^${MAKE_TARGET}:" "$TBB/Makefile"; then
  echo "tor-browser-build has no target '$MAKE_TARGET'; see the targets in $TBB/Makefile" >&2
  exit 1
fi
rm -rf "$RELEASE_DIR"
make -C "$TBB" "$MAKE_TARGET"

echo "==> collecting artifacts"
[[ -d "$RELEASE_DIR" ]] || { echo "no build output in $RELEASE_DIR" >&2; exit 1; }
rm -rf "$OUT"
mkdir -p "$OUT"
# Keep the relative paths: subfolders may hold files with the same names.
( cd "$RELEASE_DIR" && find . -type f -exec cp --parents -t "$OUT" {} + )
[[ -n "$(ls -A "$OUT")" ]] || { echo "the build produced no files in $RELEASE_DIR" >&2; exit 1; }
( cd "$OUT" && find . -type f -printf '%P\0' | LC_ALL=C sort -z | xargs -0 sha256sum -- > "$OUT.sha256sums" )
mv "$OUT.sha256sums" "$OUT/sha256sums.txt"
cp "$WORK_DIR/pin.lock" "$OUT/pin.lock"
echo "==> artifacts and hashes in $OUT"
