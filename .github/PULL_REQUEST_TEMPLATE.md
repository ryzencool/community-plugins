<!-- One plugin per pull request. Read https://app.dinoai.fun/docs/atomd/dev/publish/release/ first. -->

## Plugin

- Repository: https://github.com/<owner>/<repo>
- What it does (one or two sentences):

## Checklist

- [ ] My entry is the last one in `plugins.json`, with `id`, `name`, `author`, `description`, `repo`, matching my `manifest.json`.
- [ ] I added my release key's public key as `keys/<id>.pub` (never the `.secret`).
- [ ] `nsh.json` id is `dev.atomd.plugin.<id>`; its version equals `manifest.json`'s.
- [ ] The repository is public, has a license and a README saying what the plugin does.
- [ ] Every capability is needed, and the README says why for each `process`, `fs` and `network` entry.
- [ ] The code is not obfuscated, and it sends no data anywhere the README does not mention.
- [ ] I read the [review guidelines](https://app.dinoai.fun/docs/atomd/dev/publish/review/).
