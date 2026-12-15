#!/bin/sh
# Publishes what sign.sh made: this repo's GitHub release `<id>@<version>`
# (manifest.json, plugin.nshpkg), then plugins.json's entry naming that
# version (entry.mjs), so atomd lists it only once its release is there.
# With RELEASE_DIR, a folder registry instead of GitHub (tests, dry runs):
# <RELEASE_DIR>/hosted/<id>/releases/<version>/.
#   scripts/hosted/release.sh <id> <out> [--owner <login>]
set -eu
id="$1"; out="$2"; shift 2
here=$(cd "$(dirname "$0")" && pwd)
out=$(cd "$out" && pwd)
version=$(node -p 'require(process.argv[1]).version' "$out/release.json")
digest=$(node -p 'require(process.argv[1]).digest' "$out/release.json")
if [ -n "${RELEASE_DIR:-}" ]; then
  dest="$RELEASE_DIR/hosted/$id/releases/$version"
  mkdir -p "$dest"
  cp "$out/manifest.json" "$out/plugin.nshpkg" "$dest/"
else
  gh release create "$id@$version" "$out/manifest.json" "$out/plugin.nshpkg" \
    --title "$id $version" \
    --notes "Built from hosted/$id (source digest $digest) with the official atomd-build and signed with the registry's release key."
fi
node "$here/entry.mjs" "$id" --version "$version" "$@"
echo "released $id $version"
