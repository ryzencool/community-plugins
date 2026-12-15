#!/bin/sh
# Builds hosted plugin <id> (build.sh; no tests here: they ran before the
# merge, and no plugin code runs where the key is), then packages and signs
# it with the registry's release key and the certificate atomd's root gave
# that key for this id, and verifies it as atomd will. Writes
# <out>/manifest.json, <out>/plugin.nshpkg and <out>/release.json.
#   scripts/hosted/sign.sh <id> <out>
# Env: HOSTED_RELEASE_KEY (the key's `.secret` contents) or
# HOSTED_RELEASE_KEY_FILE (its path); ATOMD_BUILD; `nsh` on PATH, the
# version atomd embeds (tools.json); ROOT_PUB names another root (tests),
# default root.pub.
set -eu
id="$1"; out="$2"
here=$(cd "$(dirname "$0")" && pwd)
registry=$(pwd)
cert="$registry/certs/$id.cert"
root="${ROOT_PUB:-$registry/root.pub}"
[ -f "$cert" ] || { echo "no certs/$id.cert: a maintainer certifies the registry's key for $id first (scripts/certify.sh $id keys/hosted.pub)"; exit 1; }
work=$(mktemp -d)
trap 'rm -r -f "$work"' EXIT
"$here/build.sh" "$id" "$work/build"
key="${HOSTED_RELEASE_KEY_FILE:-}"
if [ -z "$key" ]; then
  : "${HOSTED_RELEASE_KEY:?set HOSTED_RELEASE_KEY or HOSTED_RELEASE_KEY_FILE}"
  key="$work/release.secret"
  (umask 077; printf '%s' "$HOSTED_RELEASE_KEY" > "$key")
fi
mkdir -p "$out"
out=$(cd "$out" && pwd)
(cd "$work/build/plugin" && nsh publish . --key "$key" --cert "$cert" -o "$out/plugin.nshpkg")
cp "hosted/$id/manifest.json" "$out/manifest.json"
version=$(node -p 'require(process.argv[1]).version' "$registry/hosted/$id/manifest.json")
verified=$(nsh verify "$out/plugin.nshpkg" --root "$root" --revocations "$registry/revocations.json")
case "$verified" in
  *"dev.atomd.plugin.$id $version "*) ;;
  *) echo "the package is not dev.atomd.plugin.$id $version: $verified"; exit 1 ;;
esac
digest=$(node "$here/digest.mjs" "hosted/$id")
package=$(node -e 'console.log(require("crypto").createHash("sha256").update(require("fs").readFileSync(process.argv[1])).digest("hex"))' "$out/plugin.nshpkg")
printf '{"id":"%s","version":"%s","digest":"%s","package":"%s"}\n' "$id" "$version" "$digest" "$package" > "$out/release.json"
echo "signed $id $version: $verified"
