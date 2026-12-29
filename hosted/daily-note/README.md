# Daily Note

Open today's daily note in Atomd with one shortcut, creating it automatically in a dated folder.

## Features

- Press `Alt+5` (or run the command **Open today's daily note**) to open today's note.
- If the note does not exist yet, it is created as an empty Markdown file; existing content is never overwritten.
- Notes are stored under `<folder>/<year>/<month>/YYYY-MM-DD.md`, e.g. `daily note/2026/12/2026-12-29.md`.
- The folder is configurable in **Settings → Community Plugins → Daily Note** (default: `daily note`).
- The keybinding can be changed in **Settings → Keybindings**.

## Permissions

- `atomd.settings.get` — read the configured daily note folder.
- `atomd.vault.stat` — check whether today's note already exists.
- `atomd.vault.create` — create today's note (and its year/month folders) when missing.
- `atomd.workspace.openFile` — open the note in the editor.
- `atomd.view.render` — required by the Atomd runtime for plugin surfaces.

No network access, no file system access outside the vault, no external programs are used.

## Privacy

Everything runs locally. No data leaves your device.

## License

[MIT](LICENSE)
