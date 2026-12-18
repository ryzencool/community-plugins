#!/bin/sh
# Publishes what sign.sh made: this repo's GitHub release `<id>@<version>`
# (manifest.json, plugin.nshpkg, and components.nshpkg where the plugin
# draws in atomd's engine), then plugins.json's entry naming that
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
  [ -f "$out/components.nshpkg" ] && cp "$out/components.nshpkg" "$dest/"
else
  files="$out/manifest.json $out/plugin.nshpkg"
  [ -f "$out/components.nshpkg" ] && files="$files $out/components.nshpkg"
  # shellcheck disable=SC2086
  gh release create "$id@$version" $files \
    --title "$id $version" \
    --notes "Built from hosted/$id (source digest $digest) with the official atomd-build and signed with the registry's release key."
fi
node "$here/entry.mjs" "$id" --version "$version" "$@"
echo "released $id $version"
