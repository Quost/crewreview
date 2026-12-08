import { connect, QuotaBook, registryFor, renderTerminal, SeatBook, reviewPullRequest, type AttendDeps, type DaemonEvent, type PrOutcome } from "@crewreview/engine";
import { HostError } from "@crewreview/hosts";
import { conformanceStore, openStore, pickErrorText, progress, type Ctx } from "../ctx.ts";
import { attendText } from "./attend.ts";
import { findRepo, noTokenText } from "./repo.ts";

export function deps(c: Ctx, signal?: AbortSignal, quiet = false): AttendDeps & { close(): void } {
  const store = openStore(c);
  store.recoverInterrupted();
  const conformance = conformanceStore(c);
  const registry = registryFor(c.config);
  const quota = QuotaBook.in(c.dirs.state);
  return {
    dirs: c.dirs,
    config: c.config,
    store,
    conformance,
    registry,
    version: c.version,
    ui: c.t,
    signal,
    onEvent: quiet ? undefined : progress(c),
    quota,
    seats: new SeatBook(c.config, registry, conformance, quota),
    close: () => store.close(),
  };
}

export function outcomeText(c: Ctx, repo: string, number: number, o: PrOutcome): string {
  const { t, style: st } = c;
  switch (o.kind) {
    case "posted":
      return st.green(t.t("review.posted", { repo, number, event: t.t(`verdict.${o.event}` as never), url: o.url ?? "" }));
    case "pending":
      return t.t("review.inboxed", { repo, number, id: o.reviewId, findings: o.findings });
    case "skipped":
      if (o.reason === "too-large") return st.yellow(t.t("review.tooLarge", { repo, number, lines: o.lines, limit: o.limit }));
      return st.dim(o.reason === "merge-only" ? t.t("review.mergeOnly", { repo, number }) : t.t("review.alreadyOnHost", { repo, number }));
    case "stale":
      return st.yellow(t.t("review.stale", { id: o.reviewId }));
    case "cancelled":
      return st.yellow(t.t("job.cancelled", { repo, number }));
    case "harness":
      return st.red(pickErrorText(c, o.error));
    case "failed":
      return st.red(t.t("review.failed", { repo, number, error: o.error.split("\n")[0]!.slice(0, 300) }));
    case "dry-run":
      return "";
  }
}

export interface ReviewArgs {
  post: boolean;
  dryRun: boolean;
  force: boolean;
}

export async function reviewOne(c: Ctx, repoArg: string | undefined, numberArg: string | undefined, a: ReviewArgs): Promise<number> {
  const { t } = c;
  if (!repoArg || !numberArg) return (c.err(t.t("error.usage", { usage: "crewreview review <repo> <number> [--post | --dry-run]" })), 2);
  const number = Number(numberArg.replace(/^[#!]/, ""));
  if (!Number.isInteger(number) || number <= 0) return (c.err(t.t("error.badNumber", { value: numberArg })), 2);
  const repo = await findRepo(c, repoArg);
  if (typeof repo === "string") return (c.err(repo), 2);
  const target = await connect(repo, c.version);
  if ("error" in target) return (c.err(noTokenText(c, repo)), 2);
  const d = deps(c);
  try {
    const mode = a.dryRun ? "dry-run" : a.post ? "auto" : "inbox";
    const o = await reviewPullRequest(d, target, number, mode, { force: a.force || a.dryRun });
    c.err();
    if (o.kind === "dry-run") {
      c.out(renderTerminal(o.report, t, c.style, t.t("pr.title", { repo: repo.id, number })));
      return 0;
    }
    const row = "reviewId" in o && o.reviewId !== undefined ? d.store.get(o.reviewId) : undefined;
    if (row?.jobDir && (o.kind === "pending" || o.kind === "posted")) {
      const report = JSON.parse(await Bun.file(`${row.jobDir}/report.json`).text());
      c.out(renderTerminal(report, t, c.style, t.t("pr.title", { repo: repo.id, number })));
      c.out();
    }
    c.out(outcomeText(c, repo.id, number, o));
    return o.kind === "failed" || o.kind === "harness" ? 1 : 0;
  } catch (e) {
    if (e instanceof HostError) return (c.err(t.t("error.host", { message: e.message })), 1);
    throw e;
  } finally {
    d.close();
  }
}

export function logEvent(c: Ctx, e: DaemonEvent): void {
  const { t, style: st } = c;
  const time = st.dim(new Date().toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" }));
  if (e.type === "repo-error") c.err(`${time} ${st.red(`${e.repo}: ${e.code === "no-token" ? t.t("error.noToken", { host: e.repo, cli: "gh/glab", env: "GH_TOKEN/GITLAB_TOKEN" }) : t.t("error.host", { message: e.error })}`)}`);
  else if (e.type === "skip") c.err(`${time} ${st.dim(t.t("review.skipped", { repo: e.repo, number: e.number, reason: t.t(`skip.${e.reason}`) }))}`);
  else if (e.type === "start") c.err(`${time} ${t.t("review.started", { repo: e.repo, number: e.number, title: e.title, sha: e.sha.slice(0, 7) })}`);
  else if (e.type === "outcome") c.err(`${time} ${outcomeText(c, e.repo, e.number, e.outcome)}`);
  else if (e.type === "attend-outcome") c.err(`${time} ${attendText(c, e.repo, e.number, e.outcome)}`);
  else if (e.type === "auto-merge") {
    const line = autoMergeText(t, e);
    c.err(`${time} ${e.action === "failed" ? st.red(line) : e.action === "disabled" ? st.yellow(line) : st.green(line)}`);
  }
  else if (e.type === "reproved") c.err(`${time} ${(e.passed ? st.green : st.red)(t.t(e.passed ? "harness.reproved" : "harness.reproveFailed", { harness: e.harness, version: e.version }))}`);
  else if (e.type === "update") c.err(`${time} ${e.error ? st.red(t.t("update.failed", { error: e.error })) : e.installed ? st.green(t.t("update.installed", { from: c.version, to: e.version })) : t.t("update.available", { version: e.version, current: c.version })}`);
  else if (e.type === "cli-linked") c.err(`${time} ${t.t(e.was ? "cli.linked" : "cli.relinked", { path: e.path, version: e.was ?? "" })}`);
  else if (e.type === "cycle") {
    const line = st.dim(t.t("run.cycle", { repos: t.tp("run.repoCount", e.repos), reviewed: e.reviewed, waiting: e.waiting }));
    c.err(`${time} ${line}${e.offline?.length ? ` ${st.yellow(t.t("run.offline", { repos: e.offline.join(", ") }))}` : ""}`);
  }
}

/** One line for an auto-merge event; the dashboard says the same. */
export function autoMergeText(t: Ctx["t"], e: Extract<DaemonEvent, { type: "auto-merge" }>): string {
  const ref = { repo: e.repo, number: e.number, method: e.method };
  if (e.action === "enabled") return t.t("autoMerge.enabled", ref);
  if (e.action === "merged") return t.t("autoMerge.merged", ref);
  if (e.action === "disabled") return t.t("autoMerge.disabled", { ...ref, why: t.t(`autoMerge.why.${e.why ?? "threads"}` as never) });
  return t.t("autoMerge.failed", { ...ref, error: String(e.error ?? "").split("\n")[0]! });
}
