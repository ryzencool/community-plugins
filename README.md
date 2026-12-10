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

## Mirror in mainland China

`scripts/mirror.mjs` (the Mirror workflow, on every push to `main` and every 30 minutes) copies
`plugins.json`, `revocations.json` and each plugin's latest release to
`https://qns3.chatgo.pro/atomd/plugins`, which atomd reads first. Nothing to do as a plugin author:
push a tag as usual and the mirror picks the release up. The workflow needs the `MIRROR_S3_*`
secrets (Qiniu Kodo over S3).

## Maintainers

- `scripts/certify.sh <id>`: certify a reviewed key (365 days). Renew the same way.
- `scripts/revoke.sh --key <key id>` / `--package <sha256>`: stop a key or a package from loading.
- The root secret never goes into this repository or CI.
