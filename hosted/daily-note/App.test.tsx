import { expect, open, test } from "nsh/test";
import { fakeAtomd } from "atomd/test";
import { dailyNotePath } from "./App";
import en from "./i18n/en.json";

test("builds the dated path under the configured folder", () => {
  const date = new Date(2026, 11, 29, 10, 30);
  expect(dailyNotePath("daily note", date)).toBe("daily note/2026/12/2026-12-29.md");
  expect(dailyNotePath(" Journal\\Daily / ", date)).toBe("Journal/Daily/2026/12/2026-12-29.md");
  expect(dailyNotePath(undefined, date)).toBe("daily note/2026/12/2026-12-29.md");
  expect(dailyNotePath("", date)).toBe("2026/12/2026-12-29.md");
});

test("creates today's note once and opens it", async () => {
  const atomd = fakeAtomd({}, { i18n: { en }, settings: { folder: "Journal" } });
  using app = await open("./App.tsx", { host: atomd.host });
  const path = dailyNotePath("Journal", new Date());

  await atomd.command(app, "daily-note.open");
  await app.waitUntil(() => atomd.opened.length > 0);
  expect(atomd.opened).toEqual([{ path }]);
  expect(atomd.notes.get(path)).toBe("");

  atomd.notes.set(path, "existing");
  await atomd.command(app, "daily-note.open");
  await app.waitUntil(() => atomd.opened.length > 1);
  expect(atomd.opened).toEqual([{ path }, { path }]);
  expect(atomd.notes.get(path)).toBe("existing");
});
