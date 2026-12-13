// One-off: split atomd/plugins/themes (one "theme-pack") into one plugin
// folder per theme under ../atomd-plugins/theme-<id>, ready to become
// ryzencool/atomd-theme-<id>. Usage: node scripts/split-themes.mjs
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

const GH = join(homedir(), "Documents/GitHub");
const PACK = join(GH, "atomd/plugins/themes");
const OUT = join(GH, "atomd-plugins");
const MIN_ATOMD = "1.7.0";
const VERSION = "1.0.0";

const ABOUT = {
  macos: "Native macOS look: system blue, plain sidebar and the page set flush in the window.",
  arc: "Arc-style: a tinted violet window with the page and panes as rounded cards floating on it.",
  glass: "Translucent glass: the window shows through the sidebar, with soft cards and system blue.",
  linear: "Linear-style: cool greys, indigo accent and tight 8px cards.",
  notion: "Notion-style: warm off-white ground, brown-grey ink and a quiet blue accent.",
  brutalist: "Brutalist: hard black edges, square corners, orange on yellow.",
  rex: "Rex: the terminal's own look, a light grey window with rounded page cards.",
  quiet: "Quiet: no frames at all, the page fills the window edge to edge.",
};

const pack = JSON.parse(readFileSync(join(PACK, "manifest.json"), "utf8"));

const css = (v, fallback) => (typeof v === "string" && /^#[0-9a-f]{3,8}$/i.test(v) ? v : fallback);
const px = (v, d) => (v == null ? d : parseFloat(v) || 0);

function palette(vars, mode) {
  const m = vars[mode] || {};
  const t = vars.theme || {};
  const page = css(m.background, mode === "light" ? "#ffffff" : "#1e1e1e");
  const ink = css(m.foreground, mode === "light" ? "#1d1d1f" : "#f5f5f7");
  return {
    page,
    ink,
    accent: css(m.primary, "#0a84ff"),
    window: css(m["surface-window"], mode === "light" ? "#f2f2f4" : "#161618"),
    border: css(m.border, mode === "light" ? "#e5e5ea" : "#303034"),
    inset: px(t["page-inset"], 0),
    radius: px(t["page-radius"], 0),
    tabsOnWindow: t["tab-place"] === "window",
  };
}

// A drawing of the window frame in the theme's colours: sidebar, tab bar,
// page card with a few lines of text. Not a screenshot.
function preview(p, mode) {
  const W = 960, H = 600, side = 230, bar = 40;
  const x = side + p.inset, y = (p.tabsOnWindow ? bar : 0) + p.inset;
  const w = W - x - p.inset, h = H - y - p.inset;
  const line = (yy, ww, o = 0.16) =>
    `<rect x="${x + 48}" y="${yy}" width="${ww}" height="10" rx="5" fill="${p.ink}" fill-opacity="${o}"/>`;
  const item = (i, sel) =>
    `${sel ? `<rect x="12" y="${86 + i * 34}" width="${side - 24}" height="28" rx="7" fill="${p.accent}" fill-opacity="0.14"/>` : ""}` +
    `<rect x="26" y="${96 + i * 34}" width="${[110, 90, 130, 80, 100][i % 5]}" height="8" rx="4" fill="${sel ? p.accent : p.ink}" fill-opacity="${sel ? 0.9 : 0.35}"/>`;
  const tabY = p.tabsOnWindow ? 8 : y + 8;
  const tab = (tx, active) =>
    `<rect x="${tx}" y="${tabY}" width="150" height="26" rx="${Math.min(p.radius, 8)}" fill="${active ? p.page : p.ink}" fill-opacity="${active ? 1 : 0.05}"/>` +
    `<rect x="${tx + 16}" y="${tabY + 9}" width="90" height="8" rx="4" fill="${p.ink}" fill-opacity="${active ? 0.6 : 0.3}"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <rect width="${W}" height="${H}" fill="${p.window}"/>
  <circle cx="22" cy="22" r="6" fill="#ff5f57"/><circle cx="42" cy="22" r="6" fill="#febc2e"/><circle cx="62" cy="22" r="6" fill="#28c840"/>
  <rect x="20" y="52" width="${side - 40}" height="22" rx="6" fill="${p.ink}" fill-opacity="0.06"/>
  ${[0, 1, 2, 3, 4, 5, 6].map((i) => item(i, i === 1)).join("\n  ")}
  ${p.inset === 0 ? `<rect x="${side - 1}" y="0" width="1" height="${H}" fill="${p.border}"/>` : ""}
  <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${p.radius}" fill="${p.page}" stroke="${p.border}" stroke-opacity="${p.inset ? 0.9 : 0}"/>
  ${tab(x + (p.tabsOnWindow ? 0 : 10), true)}${tab(x + (p.tabsOnWindow ? 158 : 168), false)}
  <rect x="${x + 48}" y="${y + 80}" width="300" height="22" rx="6" fill="${p.ink}" fill-opacity="0.85"/>
  ${line(y + 130, 520)}${line(y + 152, 560)}${line(y + 174, 470)}${line(y + 196, 300)}
  <rect x="${x + 48}" y="${y + 236}" width="4" height="54" rx="2" fill="${p.accent}"/>
  ${line(y + 244, 400, 0.12).replace(`x="${x + 48}"`, `x="${x + 64}"`)}${line(y + 266, 330, 0.12).replace(`x="${x + 48}"`, `x="${x + 64}"`)}
  <rect x="${x + 48}" y="${y + 320}" width="96" height="10" rx="5" fill="${p.accent}" fill-opacity="0.9"/>
  ${line(y + 350, 540)}${line(y + 372, 410)}
</svg>
`;
}

function icon(l, d) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
  <rect width="256" height="256" fill="${l.window}"/>
  <path d="M0 256 L256 0 L256 256 Z" fill="${d.window}"/>
  <rect x="44" y="56" width="168" height="144" rx="${Math.min(l.radius * 2, 24)}" fill="${l.page}" stroke="${l.border}" stroke-width="4"/>
  <path d="M212 56 L212 ${56 + Math.min(l.radius * 2, 24)} L212 200 L${44} 200 Z" fill="${d.page}"/>
  <rect x="68" y="88" width="72" height="12" rx="6" fill="${l.ink}" fill-opacity="0.8"/>
  <rect x="68" y="114" width="104" height="10" rx="5" fill="${l.ink}" fill-opacity="0.2"/>
  <circle cx="172" cy="164" r="18" fill="${d.accent}"/>
</svg>
`;
}

const workflow = `# Signs and releases the theme when you push a tag equal to the version in
# manifest.json and nsh.json (e.g. \`1.0.1\`, no \`v\`).
#
# Repository secrets (Settings → Secrets and variables → Actions):
#   ATOMD_RELEASE_KEY   the contents of your release key's \`.secret\` file
#   ATOMD_RELEASE_CERT  the contents of the certificate atomd gave you
name: Release

on:
  push:
    tags: ["*"]
  pull_request:

permissions:
  contents: read

env:
  # The NSH runtime atomd embeds. A newer CLI stamps packages that older
  # atomd builds refuse to load.
  NSH_VERSION: v0.8.1

jobs:
  plugin:
    permissions:
      contents: write
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5

      - name: Check versions
        run: |
          m=$(jq -r .version manifest.json)
          n=$(jq -r .version nsh.json)
          id=$(jq -r .id manifest.json)
          app=$(jq -r .id nsh.json)
          [ "$m" = "$n" ] || { echo "manifest.json $m ≠ nsh.json $n"; exit 1; }
          [ "$app" = "dev.atomd.plugin.$id" ] || { echo "nsh.json id must be dev.atomd.plugin.$id"; exit 1; }
          if [ "$GITHUB_REF_TYPE" = tag ]; then
            [ "$GITHUB_REF_NAME" = "$m" ] || { echo "tag $GITHUB_REF_NAME ≠ manifest.json version $m"; exit 1; }
          fi
          for f in $(jq -r '.contributes.themes[].path' manifest.json); do
            jq -e '.atomdTheme == 2' "$f" > /dev/null || { echo "$f is not an atomdTheme 2 file"; exit 1; }
            grep -q "\\"./$f?url\\"" App.tsx || { echo "App.tsx must import ./$f?url"; exit 1; }
          done

      - name: Install NSH
        if: github.ref_type == 'tag'
        run: |
          curl -fsSL https://nsh.dev/install.sh | sh
          echo "$HOME/.nsh/bin" >> "$GITHUB_PATH"
          installed=$("$HOME/.nsh/bin/nsh" --version | cut -d ' ' -f 2)
          test "$installed" = "\${NSH_VERSION#v}"

      - name: Sign
        if: github.ref_type == 'tag'
        env:
          KEY: \${{ secrets.ATOMD_RELEASE_KEY }}
          CERT: \${{ secrets.ATOMD_RELEASE_CERT }}
        run: |
          umask 077
          printf '%s' "$KEY" > "$RUNNER_TEMP/release.secret"
          printf '%s' "$CERT" > "$RUNNER_TEMP/release.cert"
          nsh publish . --key "$RUNNER_TEMP/release.secret" --cert "$RUNNER_TEMP/release.cert" -o plugin.nshpkg
          rm -f "$RUNNER_TEMP/release.secret"
          nsh verify plugin.nshpkg

      - name: Release
        if: github.ref_type == 'tag'
        env:
          GH_TOKEN: \${{ github.token }}
        run: |
          gh release create "$GITHUB_REF_NAME" manifest.json plugin.nshpkg \\
            --title "$GITHUB_REF_NAME" --generate-notes
`;

const license = `MIT License

Copyright (c) 2026 atomd

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;

const json = (v) => JSON.stringify(v, null, 2) + "\n";
const entries = [];

for (const t of pack.contributes.themes) {
  const id = `theme-${t.id}`;
  const repo = `ryzencool/atomd-${id}`;
  const dir = join(OUT, id);
  const file = `themes/${t.id}.json`;
  const vars = JSON.parse(readFileSync(join(PACK, t.path), "utf8")).cssVars || {};
  const light = palette(vars, "light");
  const dark = palette(vars, "dark");
  const name = `${t.name} theme`;
  const about = ABOUT[t.id] || `The ${t.name} window theme for atomd.`;

  mkdirSync(join(dir, "themes"), { recursive: true });
  mkdirSync(join(dir, "previews"), { recursive: true });
  mkdirSync(join(dir, ".github/workflows"), { recursive: true });

  writeFileSync(join(dir, file), readFileSync(join(PACK, t.path)));
  // Hand-drawn icons replace this placeholder; keep them.
  if (!existsSync(join(dir, "icon.svg"))) writeFileSync(join(dir, "icon.svg"), icon(light, dark));
  for (const [mode, p] of [["light", light], ["dark", dark]]) {
    const svg = join(dir, "previews", `${mode}.svg`);
    writeFileSync(svg, preview(p, mode));
    execFileSync("magick", ["-background", "none", "-density", "144", svg, "-resize", "1920x", join(dir, "previews", `${mode}.png`)]);
  }

  writeFileSync(
    join(dir, "manifest.json"),
    json({
      id,
      name,
      version: VERSION,
      minAtomdVersion: MIN_ATOMD,
      description: about,
      author: "atomd",
      api: 1,
      contributes: { themes: [{ id: t.id, name: t.name, path: file }] },
      icon: "icon.svg",
      repo,
    }),
  );
  writeFileSync(
    join(dir, "nsh.json"),
    json({ name, id: `dev.atomd.plugin.${id}`, version: VERSION, build: 1, entry: "App.tsx", capabilities: { host: [] } }),
  );
  writeFileSync(
    join(dir, "App.tsx"),
    `// A theme runs no code: these imports put the manifest, the theme, the icon
// and the notices in the signed package.
import "./manifest.json?url";
import "./${file}?url";
import "./icon.svg?url";
import "./LICENSE?url";
`,
  );
  writeFileSync(join(dir, "LICENSE"), license);
  writeFileSync(join(dir, ".gitignore"), ".nsh/\ntarget/\n*.secret\n*.nshpkg\npreviews/*.svg\n");
  writeFileSync(join(dir, ".github/workflows/release.yml"), workflow);
  writeFileSync(
    join(dir, "README.md"),
    `# ${t.name} for atomd

${about}

![${t.name}, light](previews/light.png)

![${t.name}, dark](previews/dark.png)

## Install

In atomd, open **Settings → Community plugins**, find **${name}** and choose **Install**. Then pick **${t.name}** under **Settings → Appearance → Theme**. It follows the system's light and dark mode.

A theme only changes colours and the window frame (sidebar, tab bar, page cards). It runs no code and asks for no permissions.

## Manual installation

1. Download \`plugin.nshpkg\` from [Releases](https://github.com/${repo}/releases/latest).
2. In **Settings → Community plugins**, turn on **Developer mode** and install the file.

## Make your own

Copy this repository, change \`${file}\` (the keys are in the [theming guide](https://atomd.ai/docs/dev/theming)), and give the plugin its own \`id\` in \`manifest.json\` and \`nsh.json\`.

## License

MIT
`,
  );
  writeFileSync(
    join(dir, "CHANGELOG.md"),
    `# Changelog

## ${VERSION}

- First release as its own plugin; until now ${t.name} shipped in atomd's Theme pack.
`,
  );

  if (!existsSync(join(dir, ".git"))) {
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  }
  entries.push({ id, name, author: "atomd", description: about, repo, icon: "icon.svg" });
  console.log("wrote", dir);
}

const regPath = join(GH, "community-plugins/plugins.json");
const reg = JSON.parse(readFileSync(regPath, "utf8"));
const have = new Set(reg.map((e) => e.id));
writeFileSync(regPath, json([...reg, ...entries.filter((e) => !have.has(e.id))]));
console.log("registry:", entries.filter((e) => !have.has(e.id)).length, "added");
