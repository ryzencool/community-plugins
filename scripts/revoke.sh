#!/bin/sh
# Maintainers only: adds release keys or packages to revocations.json.
#   scripts/revoke.sh --key <key id> | --package <sha256> [...]
# `nsh verify plugin.nshpkg` prints a package's sha256 and key id.
set -eu
root="${ATOMD_ROOT_SECRET:-$HOME/.atomd/keys/plugin-root.secret}"
nsh revoke --root "$root" --extend revocations.json "$@" -o revocations.json
echo "Commit revocations.json: atomd picks it up at its next launch."
