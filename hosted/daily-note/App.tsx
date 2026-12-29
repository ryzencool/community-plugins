// Daily note: opens today's note, creating it under <folder>/<year>/<month>/.
import { call, commands, settings, workspace } from "atomd";
// Ships manifest.json and the translations in the package.
import "./atomd/assets";

const DEFAULT_FOLDER = "daily note";

/** A folder setting with forward slashes and no leading, trailing or empty parts. */
export function normalizeFolder(folder: string): string {
  return folder
    .replace(/\\/g, "/")
    .split("/")
    .map((part) => part.trim())
    .filter((part) => part && part !== "." && part !== "..")
    .join("/");
}

/** The vault path of the daily note for `date`, e.g. `daily note/2026/12/2026-12-29.md`. */
export function dailyNotePath(folder: string | undefined, date: Date): string {
  const base = normalizeFolder(folder ?? DEFAULT_FOLDER);
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const name = `${year}-${month}-${day}.md`;
  return [base, year, month, name].filter(Boolean).join("/");
}

async function openDailyNote(date: Date): Promise<void> {
  const values = await settings.get();
  const path = dailyNotePath(typeof values.folder === "string" ? values.folder : undefined, date);
  if (!(await call("atomd.vault.stat", { path }))) await call("atomd.vault.create", { path, text: "" });
  await workspace.openFile(path);
}

commands.onInvoked(async (id) => {
  if (id !== "daily-note.open") return;
  await openDailyNote(new Date());
});
