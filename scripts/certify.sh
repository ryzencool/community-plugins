#!/bin/sh
# Maintainers only: certifies a reviewed plugin's release key for its id.
#   scripts/certify.sh <id> [days]
# Needs the root secret (ATOMD_ROOT_SECRET, default ~/.atomd/keys/plugin-root.secret).
set -eu
id="$1"; days="${2:-365}"
root="${ATOMD_ROOT_SECRET:-$HOME/.atomd/keys/plugin-root.secret}"
[ -f "keys/$id.pub" ] || { echo "no keys/$id.pub"; exit 1; }
nsh certify --root "$root" --key "keys/$id.pub" --apps "dev.atomd.plugin.$id" --days "$days" -o "certs/$id.cert"
echo "Commit certs/$id.cert and send its contents to the author (secret ATOMD_RELEASE_CERT)."
