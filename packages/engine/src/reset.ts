import { cp, mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { factoryReset, type ResetPlan, type ResetScope } from "@crewreview/core";
import { editConfig } from "./config-edit.ts";
import type { Config } from "./config.ts";
import { configFile, type AppDirs } from "./paths.ts";
import { listLenses, removeLens } from "./lens-files.ts";
import { userLensDir } from "./lenses.ts";

export const backupsDir = (dirs: Pick<AppDirs, "data">): string => join(dirs.data, "backups");

/** The plan for a scope, from the settings as they are now, the recommended ones, and the lens files that are yours. */
export async function planReset(dirs: AppDirs, scope: ResetScope, current: Record<string, unknown>, defaults: Record<string, unknown>): Promise<ResetPlan> {
  const mine = (await listLenses(userLensDir(dirs))).lenses.filter((l) => l.source === "user").map((l) => l.id);
  return factoryReset(scope, current, defaults, mine);
}

const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, "-");

/** Copies config.toml and your lenses to backups/<timestamp>/, so a reset can be undone. Tokens and accounts are not in them. */
export async function backupSetup(dirs: AppDirs, configPath: string = configFile(dirs), now = new Date()): Promise<string> {
  const dir = join(backupsDir(dirs), stamp(now));
  await mkdir(dir, { recursive: true });
  if (await stat(configPath).then(() => true, () => false)) await cp(configPath, join(dir, "config.toml"));
  const lenses = userLensDir(dirs);
  if (await stat(lenses).then(() => true, () => false)) await cp(lenses, join(dir, "lenses"), { recursive: true });
  return dir;
}

/** Writes the plan after a backup. Returns where the backup is; `error` when a setting couldn't be written. */
export async function applyReset(dirs: AppDirs, plan: ResetPlan, configPath: string = configFile(dirs)): Promise<{ backup: string; changes: number; config?: Config } | { error: string }> {
  if (plan.changes.length === 0) return { backup: "", changes: 0 };
  const backup = await backupSetup(dirs, configPath);
  let config: Config | undefined;
  if (Object.keys(plan.values).length) {
    const r = await editConfig(configPath, plan.values);
    if ("error" in r) return { error: r.error };
    config = r.config;
  }
  for (const id of plan.removeLenses) await removeLens(userLensDir(dirs), id);
  return { backup, changes: plan.changes.length, ...(config ? { config } : {}) };
}

/** The newest backup, if there is one. */
export async function latestBackup(dirs: AppDirs): Promise<string | undefined> {
  const names = await readdir(backupsDir(dirs)).catch(() => [] as string[]);
  const last = names.sort().at(-1);
  return last ? join(backupsDir(dirs), last) : undefined;
}

/** Puts a backup back: its config.toml, and its lenses in place of today's. Today's state is backed up first. */
export async function restoreBackup(dirs: AppDirs, backup: string, configPath: string = configFile(dirs)): Promise<{ before: string } | { error: "no-backup" }> {
  if (!(await stat(backup).then(() => true, () => false))) return { error: "no-backup" };
  const before = await backupSetup(dirs, configPath, new Date(Date.now() + 1));
  if (await stat(join(backup, "config.toml")).then(() => true, () => false)) await cp(join(backup, "config.toml"), configPath);
  await rm(userLensDir(dirs), { recursive: true, force: true });
  if (await stat(join(backup, "lenses")).then(() => true, () => false)) await cp(join(backup, "lenses"), userLensDir(dirs), { recursive: true });
  return { before };
}
