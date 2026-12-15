#!/bin/sh
# Maintainers, once (and again to renew or repair; it is idempotent): sets up
# what hosted plugins need, in this checkout and on GitHub (`gh`, logged in
# with admin rights on the repo):
#
#   1. the registry's release key: its secret OUTSIDE the repository
#      (HOSTED_KEY, default ~/.atomd/keys/hosted.secret; made with
#      `nsh keygen` when missing), its public part in keys/hosted.pub;
#   2. certs/hosted.cert: atomd's root certifies that key once for every
#      plugin (`dev.atomd.plugin.*`; ATOMD_ROOT_SECRET, default
#      ~/.atomd/keys/plugin-root.secret), again when missing, for another
#      key, or within 30 days of its end;
#   3. the labels the hosted workflows and maintainers set;
#   4. the environment `hosted-release`, only for the default branch, with
#      the secret HOSTED_RELEASE_KEY (the key's secret file);
#   5. Actions: a write token that may create and approve pull requests.
#
# Then commit keys/hosted.pub and certs/hosted.cert. What it cannot do
# (branch protection, mirror secrets) it prints at the end.
#
#   scripts/hosted/setup.sh [--dry-run]
#
# --dry-run changes nothing: it prints what it would do (it still reads
# GitHub with `gh`).
set -eu
dry=
[ "${1:-}" = --dry-run ] && dry=1
[ $# -eq 0 ] || [ -n "$dry" ] || { echo "usage: scripts/hosted/setup.sh [--dry-run]"; exit 2; }

cd "$(dirname "$0")/../.."
key="${HOSTED_KEY:-$HOME/.atomd/keys/hosted.secret}"
root="${ATOMD_ROOT_SECRET:-$HOME/.atomd/keys/plugin-root.secret}"
env=hosted-release
todo=""
note() { todo="$todo
  - $*"; }
# A change: printed in a dry run, run otherwise.
act() {
  if [ -n "$dry" ]; then echo "would: $*"; else echo "+ $*"; "$@"; fi
}

for tool in gh node nsh; do
  command -v "$tool" > /dev/null || { echo "needs $tool on PATH"; exit 1; }
done
repo=$(gh repo view --json nameWithOwner --jq .nameWithOwner)
branch=$(gh repo view --json defaultBranchRef --jq .defaultBranchRef.name)
echo "registry: $repo (default branch $branch)"

# --- 1. The release key ------------------------------------------------------
base="${key%.secret}"
[ "$base.secret" = "$key" ] || { echo "HOSTED_KEY must name a .secret file: $key"; exit 1; }
case "$(cd "$(dirname "$key")" 2> /dev/null && pwd)/" in
  "$(pwd)/"*) echo "$key is inside this repository: keep the secret outside it"; exit 1 ;;
esac
if [ ! -f "$key" ]; then
  if [ -f keys/hosted.pub ]; then
    echo "keys/hosted.pub is there but its secret $key is not."
    echo "Point HOSTED_KEY at it, or remove keys/hosted.pub and certs/hosted.cert to make a new key (revoke the old one: scripts/revoke.sh --key <id>)."
    exit 1
  fi
  act mkdir -p "$(dirname "$key")"
  act nsh keygen "$base"
  if [ -n "$dry" ]; then echo "would: cp $base.pub keys/hosted.pub"; else chmod 600 "$key"; fi
fi
if [ -f "$base.pub" ]; then
  if ! cmp -s "$base.pub" keys/hosted.pub 2> /dev/null; then
    [ ! -f keys/hosted.pub ] || { echo "keys/hosted.pub is not $base.pub: point HOSTED_KEY at the key the registry uses"; exit 1; }
    act cp "$base.pub" keys/hosted.pub
  fi
elif [ -f "$key" ]; then
  echo "no $base.pub beside $key"; exit 1
fi

# --- 2. Its certificate, for every plugin --------------------------------------
# Why certs/hosted.cert must be made again, or nothing.
stale=$(node -e '
  const fs = require("fs");
  const [cert, pub] = process.argv.slice(1);
  if (!fs.existsSync(cert)) { console.log("missing"); process.exit(0); }
  if (!fs.existsSync(pub)) process.exit(0);
  const body = JSON.parse(Buffer.from(JSON.parse(fs.readFileSync(cert, "utf8")).body, "base64").toString("utf8"));
  if (body.key !== fs.readFileSync(pub, "utf8").trim()) console.log("for another key");
  else if (JSON.stringify(body.apps) !== JSON.stringify(["dev.atomd.plugin.*"])) console.log(`for ${body.apps.join(", ")}`);
  else if (body.notAfter < Date.now() / 1000 + 30 * 86400) console.log(`ends ${new Date(body.notAfter * 1000).toISOString().slice(0, 10)}`);
' certs/hosted.cert "${base}.pub")
if [ -n "$stale" ]; then
  echo "certs/hosted.cert: $stale"
  [ -f "$root" ] || [ -n "$dry" ] || { echo "no root secret at $root (ATOMD_ROOT_SECRET)"; exit 1; }
  act nsh certify --root "$root" --key keys/hosted.pub --apps 'dev.atomd.plugin.*' --days 365 -o certs/hosted.cert
else
  echo "certs/hosted.cert: current"
fi

# --- 3. Labels -----------------------------------------------------------------
label() { act gh label create "$1" --repo "$repo" --color "$2" --description "$3" --force; }
label checks-failed d73a4a "Hosted plugin: its build, tests or the registry's rules failed"
label needs-review fbca04 "Hosted plugin: a maintainer reads it (a first version, new or risky permissions)"
label auto-approved 0e8a16 "Hosted plugin: an update with nothing new to review, merged by CI"
label approved 0e8a16 "A maintainer approved it"
label changes-requested e99695 "A maintainer asks for changes"
label rejected b60205 "A maintainer rejected it"

# --- 4. The environment and its secret -------------------------------------------
act gh api --silent -X PUT "repos/$repo/environments/$env" \
  -F "deployment_branch_policy[protected_branches]=false" \
  -F "deployment_branch_policy[custom_branch_policies]=true"
policies=$(gh api "repos/$repo/environments/$env/deployment-branch-policies" --jq '[.branch_policies[] | .name] | join(" ")' 2> /dev/null) || policies=""
case " $policies " in
  *" $branch "*) echo "environment $env: only $branch" ;;
  *) act gh api --silent -X POST "repos/$repo/environments/$env/deployment-branch-policies" -f "name=$branch" -f type=branch ;;
esac
for other in $policies; do
  [ "$other" = "$branch" ] || note "environment $env also allows branch $other: remove it unless intended (Settings → Environments)"
done
if [ -n "$dry" ]; then
  echo "would: gh secret set HOSTED_RELEASE_KEY --env $env --repo $repo < $key"
else
  echo "+ gh secret set HOSTED_RELEASE_KEY --env $env --repo $repo < $key"
  gh secret set HOSTED_RELEASE_KEY --env "$env" --repo "$repo" < "$key"
fi

# --- 5. Actions' token -----------------------------------------------------------
act gh api --silent -X PUT "repos/$repo/actions/permissions/workflow" \
  -f default_workflow_permissions=write -F can_approve_pull_request_reviews=true

# --- What it cannot do -------------------------------------------------------------
if protection=$(gh api "repos/$repo/branches/$branch/protection" 2> /dev/null); then
  found=$(echo "$protection" | node -e '
    const p = JSON.parse(require("fs").readFileSync(0, "utf8"));
    if (p.required_pull_request_reviews) console.log("it requires approving reviews: Hosted review merges updates that need no maintainer (auto-approved) with the Actions token, and Hosted publish pushes plugins.json; let github-actions[bot] bypass them, or merge those by hand");
    if (p.required_status_checks?.contexts?.length) console.log(`it requires the checks ${p.required_status_checks.contexts.join(", ")}: Hosted publish pushes plugins.json directly; let github-actions[bot] bypass them`);
    if (p.restrictions) console.log("pushes are restricted: allow github-actions[bot] (Hosted publish pushes plugins.json)");
  ')
  while IFS= read -r line; do
    [ -z "$line" ] || note "branch protection of $branch: $line"
  done <<END
$found
END
else
  note "$branch has no branch protection (or it cannot be read): protect it with required reviews so that only a maintainer's merge approves a hosted plugin's first version, and let github-actions[bot] bypass them (Hosted review merges auto-approved updates; Hosted publish pushes plugins.json)"
fi
secrets=$(gh secret list --repo "$repo" --json name --jq '.[].name' 2> /dev/null || true)
for s in MIRROR_S3_ENDPOINT MIRROR_S3_BUCKET MIRROR_S3_ACCESS_KEY_ID MIRROR_S3_SECRET_ACCESS_KEY MIRROR_S3_REGION; do
  case " $(echo $secrets) " in *" $s "*) ;; *) note "repository secret $s is not set (the Mirror workflow needs it)" ;; esac
done
grep -q '"url": ""' scripts/hosted/tools.json && note "scripts/hosted/tools.json pins no atomd yet: atomd's next macOS release (desktop/scripts/publish-update.sh) pins it; until then Hosted check fails"
note "atomd's GitHub sign-in: an OAuth App with device flow enabled (scope public_repo); its client id goes into atomd's crates/atomd-plugin-host/src/plugins/publish.rs CLIENT_ID"

echo
if [ -z "$dry" ]; then
  git status --short keys/hosted.pub certs/hosted.cert
  echo "Commit keys/hosted.pub and certs/hosted.cert to $branch."
fi
echo "By hand:$todo"
