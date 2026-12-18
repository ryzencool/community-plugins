#!/bin/sh
# Builds hosted plugin <id> in a copy (never in the checkout) with the
# official atomd-build: its panels, its components part (the code that draws
# in atomd's own engine), the type check, and with --test its tests. What is
# left in <work>/plugin is what `nsh publish` packages.
#   scripts/hosted/build.sh <id> <work> [--test]
# <work> must not exist yet. Needs ATOMD_BUILD (install-tools.mjs) and node.
set -eu
id="$1"; work="$2"; tests="${3:-}"
src="hosted/$id"
[ -f "$src/manifest.json" ] || { echo "no $src/manifest.json"; exit 1; }
[ -e "$work" ] && { echo "$work exists: give a new folder"; exit 1; }
: "${ATOMD_BUILD:?set ATOMD_BUILD (node scripts/hosted/install-tools.mjs)}"
mkdir -p "$work"
cp -R "$src" "$work/plugin"
cd "$work/plugin"
log="$work/build.log"
run() {
  if ! "$ATOMD_BUILD" "$@" > "$log" 2>&1; then
    echo "atomd-build $*: failed"
    cat "$log"
    exit 1
  fi
}
# The panels atomd builds from their TSX source, each at its entry.
panels=$(node -e '
  const m = JSON.parse(require("fs").readFileSync("manifest.json", "utf8"));
  const c = m.contributes ?? {};
  for (const v of [...(c.views ?? []), ...(c.blocks ?? [])])
    if (v.kind === "app" && v.source && v.entry) console.log(v.source + " " + v.entry);
')
echo "$panels" | while read -r source entry; do
  [ -n "$source" ] || continue
  out=$(dirname "$entry")
  run build "./$source" --out "$out"
  if [ "$(basename "$entry")" != bundle.js ]; then
    mv "$out/bundle.js" "$entry"
    if [ -f "$out/bundle.js.map" ]; then mv "$out/bundle.js.map" "${entry%.js}.js.map"; fi
  fi
done
# The components part, where the plugin has one: its module, which sign.sh
# signs as a package of its own (`dev.atomd.plugin.<id>.components`).
components=$(node -e '
  const m = JSON.parse(require("fs").readFileSync("manifest.json", "utf8"));
  if (m.components) console.log(m.components.source + " " + m.components.entry);
')
if [ -n "$components" ]; then
  csource=${components%% *}
  centry=${components#* }
  run build "./$csource" --out "$(dirname "$centry")" --extension "dev.atomd.plugin.$id.components"
fi
run check .
if [ "$tests" = --test ]; then
  run test .
  grep '"type":"tested"' "$log" || true
fi
echo "built $id in $work/plugin"
