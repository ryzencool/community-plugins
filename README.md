# atomd community plugins

The registry atomd reads in **Settings → Plugins → Community plugins**.

| File | What |
| --- | --- |
| `plugins.json` | The plugins: `id`, `name`, `author`, `description`, `repo`; optionally `platforms` and `icon` (the logo's path in the repo, as `manifest.json`'s `icon`: a square PNG, JPEG, WebP or SVG of 256 KB at most) |
| `keys/<id>.pub` | Each plugin's release key (public part) |
| `certs/<id>.cert` | The certificate atomd's root gave that key, for `dev.atomd.plugin.<id>` only |
| `revocations.json` | Release keys and packages atomd refuses to load (signed by the root) |
| `root.pub` | atomd's plugin root public key |

To submit a plugin, follow [Publish your plugin](https://app.dinoai.fun/docs/atomd/dev/publish/release/).

## How a submission goes

1. You open a pull request adding your entry and `keys/<id>.pub`. CI checks the entry, your
   repository's `manifest.json` and `nsh.json`, and lists the capabilities you declare.
2. A maintainer reviews the code and capabilities
   ([guidelines](https://app.dinoai.fun/docs/atomd/dev/publish/review/)).
3. Once approved, a maintainer adds `certs/<id>.cert` to the pull request
   (`scripts/certify.sh <id>`) and labels it `ready-to-merge`.
4. You put the certificate in your repository's secrets and push a tag. Your release workflow signs
   and publishes `manifest.json` and `plugin.nshpkg`.
5. CI verifies the signed package against `root.pub`, and the pull request is merged.

Later versions need no pull request: push a tag. A version that declares new capabilities asks
users to approve them again.

## Hosted plugins

A plugin can also live here instead of in a repository of its own: its source under
`hosted/<id>/`, built, signed and released by this repository. atomd sends it
(`atomd plugin publish`, or Settings → Plugins → Publish to the marketplace, or its AI after
asking): a pull request from the author's fork, branch `atomd-publish/<id>`, changing only
`hosted/<id>/`.

1. **Hosted check** (`pull_request`, no secrets): installs the pinned tools (`scripts/hosted/tools.json`),
   runs `atomd plugin check`, then `atomd-build` build, type check and tests.
2. **Hosted review** (`workflow_run`, never runs the plugin's code): the registry's rules, a newer
   version, the owner (whoever sent the first version), the source digest against the one atomd
   showed. Labels `checks-failed`, `needs-review` (a first version, new permissions, network, files,
   processes, other plugins, atomd's commands) or `auto-approved` (merged at once).
   Maintainers use `approved`, `changes-requested`, `rejected`.
3. **Hosted publish** (`main`, environment `hosted-release`): for each plugin whose
   `hosted/<id>/manifest.json` is newer than its entry and that has `certs/<id>.cert`, rebuilds it with
   the official `atomd-build`, signs it with the registry's release key (`keys/hosted.pub`, secret
   `HOSTED_RELEASE_KEY`), verifies it as atomd does, creates the release `<id>@<version>`, then sets
   its entry: `{id, name, author, description, hosted: {version, owner}}`.

Approving a first version = certifying the registry's key for that id: `scripts/certify.sh <id>`
(copies `keys/hosted.pub` to `keys/<id>.pub`), commit `certs/<id>.cert` to `main`.
`node scripts/hosted/review.mjs --local hosted/<id> --id <id> --author <login>` runs the review offline.

## Mirror in mainland China

`scripts/mirror.mjs` (the Mirror workflow, on every push to `main` and every 30 minutes) copies
`plugins.json`, `revocations.json`, each plugin's latest release and hosted plugins' files to
`https://qns3.chatgo.pro/atomd/plugins`, which atomd reads first. Nothing to do as a plugin author:
push a tag as usual and the mirror picks the release up. The workflow needs the `MIRROR_S3_*`
secrets (Qiniu Kodo over S3).

## Maintainers

- `scripts/certify.sh <id>`: certify a reviewed key (365 days). Renew the same way.
- `scripts/revoke.sh --key <key id>` / `--package <sha256>`: stop a key or a package from loading.
- The root secret never goes into this repository or CI.
