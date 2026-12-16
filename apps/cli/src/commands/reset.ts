import { applyReset, latestBackup, parseConfig, planReset, restoreBackup, settingValues } from "@crewreview/engine";
import { isResetScope, type ResetChange, type ResetScope } from "@crewreview/core";
import type { Ctx } from "../ctx.ts";

export interface ResetArgs {
  lenses: boolean;
  review: boolean;
  all: boolean;
  undo: boolean;
  yes: boolean;
}

const show = (v: unknown) => (v === null || v === undefined ? "-" : typeof v === "string" ? v : JSON.stringify(v));

/**
 * `crewreview reset --lenses | --review | --all [--yes]`, and `--undo`: back to what Crewreview recommends. Without
 * `--yes` it only says what would change. A copy of the settings and your lenses is kept first; tokens and accounts are
 * never touched. They are files, so no daemon is needed.
 */
export async function reset(c: Ctx, a: ResetArgs): Promise<number> {
  const { t } = c;
  if (a.undo) {
    const last = await latestBackup(c.dirs);
    if (!last) return (c.err(t.t("reset.noBackup")), 1);
    if (!a.yes) return (c.out(t.t("reset.undoWould", { backup: last })), 0);
    const r = await restoreBackup(c.dirs, last, c.configPath);
    if ("error" in r) return (c.err(t.t("reset.noBackup")), 1);
    c.out(t.t("reset.undone", { backup: last }));
    return 0;
  }
  const chosen = [a.lenses && "lenses", a.review && "review", a.all && "all"].filter(Boolean) as string[];
  if (chosen.length !== 1 || !isResetScope(chosen[0])) return (c.err(t.t("error.usage", { usage: t.t("reset.usage") })), 2);
  const scope: ResetScope = chosen[0];
  const current = settingValues(c.config) as Record<string, unknown>;
  const defaults = settingValues(parseConfig({})) as Record<string, unknown>;
  const plan = await planReset(c.dirs, scope, current, defaults);
  if (plan.changes.length === 0) return (c.out(t.t("reset.nothing")), 0);
  const line = (x: ResetChange) => (x.key.startsWith("lens:") ? t.t("reset.lensLine", { id: x.key.slice(5) }) : t.t("reset.line", { key: x.key, from: show(x.from), to: show(x.to) }));
  for (const x of plan.changes) c.out(line(x));
  if (!a.yes) return (c.out(t.t("reset.notApplied")), 0);
  const r = await applyReset(c.dirs, plan, c.configPath);
  if ("error" in r) return (c.err(t.t("reset.failed", { reason: r.error })), 1);
  c.out(t.t("reset.done", { backup: r.backup }));
  return 0;
}
