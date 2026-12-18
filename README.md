# atomd community plugins

The registry atomd reads in **Settings → Plugins → Community plugins**.

| File | What |
| --- | --- |
| `plugins.json` | The plugins: `id`, `name`, `author`, `description`, `repo`; optionally `platforms` and `icon` (the logo's path in the repo, as `manifest.json`'s `icon`: a square PNG, JPEG, WebP or SVG of 256 KB at most) |
| `keys/<id>.pub` | Each plugin's release key (public part) |
| `certs/<id>.cert` | The certificate atomd's root gave that key, for `dev.atomd.plugin.<id>` only |
| `hosted/<id>/` | A hosted plugin's source (below) |
| `keys/hosted.pub`, `certs/hosted.cert` | The registry's own release key, certified once for every plugin (`dev.atomd.plugin.*`): it signs hosted plugins only |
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
   and publishes `manifest.json` and `plugin.nshpkg`, and `components.nshpkg` as well when the
   plugin draws in atomd's own engine (`components` in its manifest): that part is a package of its
   own, signed for `dev.atomd.plugin.<id>.components`, which the certificate also covers.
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
2. **Hosted review** (`workflow_run`, never runs the plugin's code): the registry's rules, an id not
   released from its own repo, a newer version, the owner (whoever sent the first version), the
   source digest against the one atomd showed. Labels `checks-failed`, `needs-review` (a first
   version, new permissions, network, files, processes, other plugins, atomd's commands) or
   `auto-approved` (merged at once). Maintainers use `approved`, `changes-requested`, `rejected`.
3. **Hosted publish** (`main`, environment `hosted-release`): for each plugin whose
   `hosted/<id>/manifest.json` is newer than its entry, rebuilds it with the official `atomd-build`,
   signs it with the registry's release key (`keys/hosted.pub`, `certs/hosted.cert`, secret
   `HOSTED_RELEASE_KEY`), verifies it as atomd does, creates the release `<id>@<version>`, then
   sets its entry: `{id, name, author, description, hosted: {version, owner}}`.

**Approving a first version = merging its pull request** (it is labelled `needs-review`). Nothing
is certified per plugin.

One id is either hosted here or released from its own repository, never both: validate, review,
`pending.mjs` and `sign.sh` refuse a hosted id that has an entry with `repo`, `keys/<id>.pub` or
`certs/<id>.cert`, and `certify.sh` refuses a hosted id. atomd enforces the same: a plugin listed
with `repo` installs only from a package signed by a key certified for it by name, a hosted one only
from the registry's key, and an installed plugin is never replaced by a package of the other signer.

`node scripts/hosted/review.mjs --local hosted/<id> --id <id> --author <login>` runs the review offline.

### Setup (once)

```sh
scripts/hosted/setup.sh --dry-run   # what it would do
scripts/hosted/setup.sh
git add keys/hosted.pub certs/hosted.cert && git commit -m "Hosted plugins: the registry's release key"
```

With `gh` logged in as a repository admin, and atomd's root secret at
`~/.atomd/keys/plugin-root.secret` (`ATOMD_ROOT_SECRET`), it makes the release key (secret in
`~/.atomd/keys/hosted.secret`, `HOSTED_KEY`, never in this repository), certifies it into
`certs/hosted.cert`, creates the labels, the `hosted-release` environment (default branch only) with
its `HOSTED_RELEASE_KEY` secret, and lets Actions write and open or approve pull requests. It prints
what it cannot do (branch protection). Run it again to renew the certificate (within 30 days of its
end) or repair anything.

The tool pins in `scripts/hosted/tools.json` are written by atomd's release scripts
(`scripts/hosted/pin-tools.mjs`), never by hand.

## Mirror in mainland China

`scripts/mirror.mjs` (the Mirror workflow, on every push to `main` and every 30 minutes) copies
`plugins.json`, `revocations.json`, each plugin's latest release and hosted plugins' files to
`https://qns3.chatgo.pro/atomd/plugins`, which atomd reads first. Nothing to do as a plugin author:
push a tag as usual and the mirror picks the release up. The workflow needs the `MIRROR_S3_*`
secrets (Qiniu Kodo over S3).

## Maintainers

- `scripts/certify.sh <id>`: certify a reviewed plugin's own key (365 days). Renew the same way.
  Not for hosted plugins.
- `scripts/hosted/setup.sh`: the hosted plugins' key, certificate, labels, environment and secret.
- `scripts/revoke.sh --key <key id>` / `--package <sha256>`: stop a key or a package from loading.
- The root secret never goes into this repository or CI.
