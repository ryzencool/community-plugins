#!/bin/sh
# Maintainers only: certifies a reviewed plugin's own release key for its id
# (a plugin released from its own repo).
#   scripts/certify.sh <id> [days]
# Needs the root secret (ATOMD_ROOT_SECRET, default ~/.atomd/keys/plugin-root.secret).
# Hosted plugins (hosted/<id>/) need nothing here: the registry's release key
# is certified once for every plugin (scripts/hosted/setup.sh,
# certs/hosted.cert), and merging a hosted plugin's pull request approves it.
set -eu
id="$1"; days="${2:-365}"
root="${ATOMD_ROOT_SECRET:-$HOME/.atomd/keys/plugin-root.secret}"
# keys/hosted.pub and certs/hosted.cert are the registry's own.
[ "$id" != hosted ] || { echo "\`hosted\` is reserved for the registry's release key"; exit 1; }
# One id is either hosted here or released from its own repo, never both:
# a key of its own never signs a hosted plugin.
if [ -d "hosted/$id" ] || node -e 'process.exit(require("./plugins.json").some((p) => p.id === process.argv[1] && p.hosted) ? 0 : 1)' "$id"; then
  echo "$id is hosted here (hosted/$id): it is signed with the registry's key, not certified on its own"
  exit 1
fi
[ -f "keys/$id.pub" ] || { echo "no keys/$id.pub"; exit 1; }
# Two ids: the plugin's package, and the components part it may ship
# (`<id>.components`, an NSH extension of atomd, signed as a package of
# its own). A plugin without one simply never signs for the second.
nsh certify --root "$root" --key "keys/$id.pub" \
  --apps "dev.atomd.plugin.$id" --apps "dev.atomd.plugin.$id.components" \
  --days "$days" -o "certs/$id.cert"
echo "Commit certs/$id.cert and send its contents to the author (secret ATOMD_RELEASE_CERT)."
