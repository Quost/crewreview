import { afterAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyReset, backupsDir, latestBackup, parseConfig, planReset, restoreBackup, saveLens, settingValues, userLensDir, type AppDirs } from "../src/index.ts";

const made: string[] = [];
afterAll(async () => {
  for (const d of made) await rm(d, { recursive: true, force: true });
});
async function home() {
  const root = await mkdtemp(join(tmpdir(), "crewreview-reset-"));
  made.push(root);
  const dirs: AppDirs = { config: join(root, "config"), data: join(root, "data"), state: join(root, "state"), cache: join(root, "cache") };
  await mkdir(dirs.config, { recursive: true });
  return dirs;
}
const defaults = () => settingValues(parseConfig({})) as Record<string, unknown>;
const read = async (path: string) => settingValues(parseConfig(Bun.TOML.parse(await readFile(path, "utf8")) as never)) as Record<string, unknown>;

describe("back to the recommended setup", () => {
  test("a settings change and your own lens go back, and a copy is kept first", async () => {
    const dirs = await home();
    const path = join(dirs.config, "config.toml");
    await writeFile(path, `[review]\nprofile = "solo"\nmaxNits = 9\n`);
    await saveLens(userLensDir(dirs), { id: "mine", title: "Mine", rubric: "Check the thing." });
    const plan = await planReset(dirs, "all", await read(path), defaults());
    expect(plan.changes.map((c) => c.key)).toContain("review.profile");
    expect(plan.removeLenses).toEqual(["mine"]);
    const r = await applyReset(dirs, plan, path);
    expect("error" in r).toBe(false);
    expect(await readFile(path, "utf8")).not.toContain('"solo"');
    expect(await readdir(userLensDir(dirs)).catch(() => [])).not.toContain("mine.md");
    const backup = await latestBackup(dirs);
    expect(backup).toBeDefined();
    expect(await readFile(join(backup!, "config.toml"), "utf8")).toContain("solo");
    expect(await readdir(join(backup!, "lenses"))).toContain("mine.md");
  });
  test("a backup puts everything back", async () => {
    const dirs = await home();
    const path = join(dirs.config, "config.toml");
    await writeFile(path, `[review]\nprofile = "solo"\n`);
    await saveLens(userLensDir(dirs), { id: "mine", title: "Mine", rubric: "Check the thing." });
    await applyReset(dirs, await planReset(dirs, "all", await read(path), defaults()), path);
    const r = await restoreBackup(dirs, (await latestBackup(dirs))!, path);
    expect("error" in r).toBe(false);
    expect(await readFile(path, "utf8")).toContain("solo");
    expect(await readdir(userLensDir(dirs))).toContain("mine.md");
  });
  test("nothing to change: nothing is copied or written", async () => {
    const dirs = await home();
    const plan = await planReset(dirs, "all", defaults(), defaults());
    expect(plan.changes).toEqual([]);
    expect(await applyReset(dirs, plan, join(dirs.config, "config.toml"))).toEqual({ backup: "", changes: 0 });
    expect(await readdir(backupsDir(dirs)).catch(() => [])).toEqual([]);
  });
  test("a review reset leaves your lens files alone", async () => {
    const dirs = await home();
    await saveLens(userLensDir(dirs), { id: "mine", title: "Mine", rubric: "Check the thing." });
    expect((await planReset(dirs, "review", defaults(), defaults())).removeLenses).toEqual([]);
  });
  test("a file next to the config, such as tokens, is not copied", async () => {
    const dirs = await home();
    const path = join(dirs.config, "config.toml");
    await writeFile(path, `[review]\nprofile = "solo"\n`);
    await writeFile(join(dirs.config, "tokens.json"), "{}");
    await applyReset(dirs, await planReset(dirs, "review", await read(path), defaults()), path);
    expect(await readdir((await latestBackup(dirs))!)).not.toContain("tokens.json");
  });
});
