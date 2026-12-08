import { cancelRunning, readApiInfo } from "@crewreview/engine";
import type { Ctx } from "../ctx.ts";
import { findRepo } from "./repo.ts";

/** `crewreview cancel <repo> <number>`: stop the review or answer the running daemon is doing on a pull request. */
export async function cancel(c: Ctx, repoArg: string | undefined, numberArg: string | undefined): Promise<number> {
  const { t } = c;
  if (!repoArg || !numberArg) return (c.err(t.t("error.usage", { usage: "crewreview cancel <repo> <number>" })), 2);
  const number = Number(numberArg.replace(/^[#!]/, ""));
  if (!Number.isInteger(number) || number <= 0) return (c.err(t.t("error.badNumber", { value: numberArg })), 2);
  const repo = await findRepo(c, repoArg);
  if (typeof repo === "string") return (c.err(repo), 2);
  // Jobs run inside the daemon: it's the only one that can stop them.
  const info = await readApiInfo(c.dirs.state);
  if (!info) return (c.err(t.t("cancel.noDaemon")), 1);
  const stopped = await cancelRunning(info, repo.id, number).catch((e) => (c.err(t.t("error.host", { message: e instanceof Error ? e.message : String(e) })), -1));
  if (stopped === "publishing") return (c.out(t.t("cancel.publishing", { repo: repo.id, number })), 1);
  if (stopped < 0) return 1;
  if (stopped === 0) return (c.out(t.t("cancel.nothing", { repo: repo.id, number })), 1);
  c.out(t.t("cancel.done", { repo: repo.id, number }));
  return 0;
}
