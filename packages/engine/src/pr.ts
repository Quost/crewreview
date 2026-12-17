import { requestSelfReview } from "./request-self.ts";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { hasEdits, headCovered, needsFullRead, patchFingerprint, reviseReview, type Limiter, redactSecrets, resolveReview, type ExistingComment, type PullRequest, type ReviewEdits, type ReviewKnobs } from "@crewreview/core";
import { gitAuthEnv, type Checks, type HostAdapter, type Thread } from "@crewreview/hosts";
import type { Harness } from "@crewreview/harness";
import { createTranslator, languageName, matchLocale, type MessageKey, type Translator } from "@crewreview/i18n";
import type { Config } from "./config.ts";
import type { ConformanceStore } from "./conformance-store.ts";
import { diffText, mergeBase, resolveRef } from "./git.ts";
import { isPickError, pickReviewer, type PickError } from "./harnesses.ts";
import { jobSignal, type JobControl } from "./cancel.ts";
import type { SeatBook } from "./seats.ts";
import { pickLimits, watchQuota, type QuotaBook } from "./quota.ts";
import { BUILTIN_LENS_IDS, loadLenses, userLensDir } from "./lenses.ts";
import { fetchPull, isAncestor } from "./mirror.ts";
import type { AppDirs } from "./paths.ts";
import { renderHostReview, type PostStyle, type RenderedReview } from "./publish.ts";
import { renderMarkdown } from "./report.ts";
import type { LinkedRepo } from "./repos.ts";
import { ReviewError, runReview, type ReviewEvent, type ReviewReport } from "./review.ts";
import type { ReviewRow, Store } from "./state.ts";
import { runFailureText } from "./run-failure.ts";

export interface PrDeps {
  dirs: AppDirs;
  config: Config;
  store: Store;
  conformance: ConformanceStore;
  registry: Map<string, Harness>;
  version: string;
  /** Interface language, for the local report. */
  ui: Translator;
  signal?: AbortSignal;
  /** The jobs running, so one can be cancelled by itself (the daemon keeps one). */
  control?: JobControl;
  /** Set for the length of a job: you cancelled it (a failed run then isn't a failure). */
  cancelled?: () => boolean;
  /** Set for the length of a job: takes the point of no return before publishing. False: cancelled, don't publish. */
  lock?: () => boolean;
  onEvent?: (e: ReviewEvent) => void;
  /** The crew's agent slots, shared by the reviews running side by side (the daemon makes one per cycle). */
  agentSlots?: Limiter;
  /** Like onEvent, with the job it belongs to (the daemon uses it for the live board). */
  onJobEvent?: (job: JobRef, e: ReviewEvent) => void;
  /** Usage limits: paused harnesses and today's agent runs. */
  quota?: QuotaBook;
  /** Hands out seats when [roles] names a job (docs/plans/crew-mode.md). */
  seats?: SeatBook;
  /**
   * The skip each pull request was last reported with, and the harness problem each repository's attendant hit, so
   * the activity says each once (the daemon keeps one).
   */
  skipsSaid?: Map<string, string>;
  /** When each pull request of a stack started waiting for the one below it ("repo#number" → ms), kept between cycles. */
  stackWaits?: Map<string, number>;
}

export interface JobRef {
  repo: string;
  number: number;
  title: string;
  kind: "review" | "attend" | "task";
  /** A crew mode task's id. */
  task?: string;
}

export interface PrTarget {
  repo: LinkedRepo;
  host: HostAdapter;
  token: string;
  /** Posts the reviews when the repository has a review account; an error when its token can't be found. */
  poster?: HostAdapter | { error: string };
}

export type PrMode = "inbox" | "auto" | "dry-run";

export type PrOutcome =
  | { kind: "skipped"; reason: "merge-only" | "already-on-host"; reviewId?: number }
  /** More changed lines than limits.maxDiffLines: left alone until a new commit, never counted as a failure. */
  | { kind: "skipped"; reason: "too-large"; reviewId?: number; lines: number; limit: number }
  | { kind: "pending"; reviewId: number; findings: number; event: string }
  /** `fullRead`: the review only read the delta, so it can't approve; the same head is reviewed once more in full. */
  | { kind: "posted"; reviewId: number; url?: string; event: string; findings: number; fullRead?: boolean }
  | { kind: "stale"; reviewId: number }
  | { kind: "failed"; reviewId?: number; error: string }
  /** You cancelled it: not a failed run, so it doesn't count against the commit. */
  | { kind: "cancelled"; reviewId?: number }
  | { kind: "harness"; error: PickError }
  | { kind: "dry-run"; report: ReviewReport };

const MAX_COMMENT = 2000;

function threadsMarkdown(threads: readonly Thread[]): string {
  const out = ["# Discussion so far", ""];
  for (const th of threads.slice(0, 80)) {
    const where = th.path ? `${th.path}${th.line ? `:${th.line}` : ""}` : "conversation";
    out.push(`## ${where}${th.resolved ? " (resolved)" : ""}${th.outdated ? " (outdated)" : ""}`);
    for (const c of th.comments.slice(0, 20)) {
      const body = redactSecrets(c.body.length > MAX_COMMENT ? `${c.body.slice(0, MAX_COMMENT)} […]` : c.body);
      out.push(`- **${c.author}**${c.authorIsBot ? " (bot)" : ""}: ${body.replace(/\n/g, "\n  ")}`);
    }
    out.push("");
  }
  return out.join("\n");
}

export function prMarkdown(pr: PullRequest): string {
  return [
    `# ${redactSecrets(pr.title)}`,
    "",
    `- Author: ${pr.author}${pr.fromFork ? " (from a fork)" : ""}`,
    `- ${pr.headRef} → ${pr.baseRef}`,
    pr.labels.length ? `- Labels: ${pr.labels.join(", ")}` : "",
    "",
    "## Description (written by the author)",
    "",
    redactSecrets(pr.body.trim() || "(empty)"),
    "",
  ].filter((l) => l !== null).join("\n");
}

function checksMarkdown(c: Checks): string {
  const lines = ["# CI of the reviewed head", "", `State: ${c.state}`];
  for (const f of c.failing) lines.push(`- failed: ${f.name}${f.allowedToFail ? " (allowed to fail — a failure here is still a failure, not a pass)" : ""}`);
  return lines.join("\n") + "\n";
}

function existing(threads: readonly Thread[]): ExistingComment[] {
  return threads.map((th) => ({ path: th.path, line: th.line, body: th.comments.map((c) => c.body).join("\n"), resolved: th.resolved }));
}

/** The review settings one repository runs with: its own over the global ones, then its profile. */
export function reviewKnobs(config: Config, repo?: LinkedRepo): ReviewKnobs {
  const r = config.review;
  const g = repo?.review;
  return resolveReview(
    {
      profile: r.profile,
      lenses: r.lenses,
      verifierRaise: r.verifierRaise,
      policy: r.policy,
      severityStyle: r.severityStyle,
      labels: r.labels,
      maxNits: r.maxNits,
      maxMinors: r.maxMinors,
      verifier: r.verifier,
      verifyScope: r.verifyScope,
      deltaFirst: r.deltaFirst,
      context: r.context,
      threads: r.threads,
    },
    g
      ? {
          profile: g.profile,
          lenses: g.lenses,
          allowApprove: g.allowApprove,
          requestChangesAt: g.requestChangesAt,
          requireTrusted: g.requireTrusted,
          approveMaxChangedLines: g.approveMaxChangedLines,
          severityStyle: g.severityStyle,
          labels: g.labels,
          maxNits: g.maxNits,
          maxMinors: g.maxMinors,
          verify: g.verify,
          verifierRaise: g.verifierRaise,
          verifyScope: g.verifyScope,
          deltaFirst: g.deltaFirst,
          context: g.context,
          threads: g.threads,
          goals: g.goals,
        }
      : {},
  );
}

/** The config a review runs with: the knobs this repository resolved over the global review settings. */
export function configWithKnobs(config: Config, knobs: ReviewKnobs): Config {
  const { verifier, verifierRaise, verifyScope, deltaFirst, context, maxNits } = knobs;
  return { ...config, review: { ...config.review, verifier: verifier && config.review.verifier, verifierRaise, verifyScope, deltaFirst, context, maxNits } };
}

export function commentTranslator(repo: LinkedRepo, config: Config, ui: Translator): { t: Translator; language: string } {
  const code = repo.review.commentLanguage ?? config.review.commentLanguage ?? ui.locale;
  return { t: createTranslator(matchLocale(code) ?? "en"), language: languageName(code) };
}

/** Review one pull request: fetch it into the mirror, run the crew, then post or park it in the inbox. */
export async function reviewPullRequest(d: PrDeps, x: PrTarget, number: number, mode: PrMode, opts: { force?: boolean; fullRead?: boolean } = {}): Promise<PrOutcome> {
  const first = await reviewOnce(d, x, number, mode, opts);
  // A delta-only review can't approve (decideVerdict). When that was all that stood in the way, the same head gets one
  // full read, right after: forced past the "already reviewed" check, and with no delta (same head) so it asks for no
  // third one. Only from a post that went out; an inbox review waits for you.
  if (first.kind !== "posted" || !first.fullRead || opts.fullRead || d.signal?.aborted) return first;
  const full = await reviewOnce(d, x, number, mode, { force: true, fullRead: true });
  return full.kind === "posted" ? full : first;
}

async function reviewOnce(d: PrDeps, x: PrTarget, number: number, mode: PrMode, opts: { force?: boolean; fullRead?: boolean }): Promise<PrOutcome> {
  const job = d.control?.begin(x.repo.id, number);
  if (!job) return reviewOne(d, x, number, mode, opts);
  try {
    return await reviewOne({ ...d, signal: jobSignal(d.signal, job), cancelled: () => job.cancelled(), lock: () => job.lock() }, x, number, mode, opts);
  } finally {
    job.end();
  }
}

async function reviewOne(d: PrDeps, x: PrTarget, number: number, mode: PrMode, opts: { force?: boolean; fullRead?: boolean }): Promise<PrOutcome> {
  d = { ...d, onEvent: watchQuota(d.quota, d.onEvent) };
  const { repo, host } = x;
  const pr = await host.getPullRequest(number);
  const [threads, reviews] = await Promise.all([host.listThreads(number), host.listReviews(number)]);
  // Crews of several people share a pull request: another account's review covers the head unless mine can still approve.
  const me = (await host.whoami()).toLowerCase();
  const canApprove = reviewKnobs(d.config, repo).policy.allowApprove && pr.author.toLowerCase() !== me;
  const posted = [...reviews, ...threads.flatMap((th) => th.comments.map((c) => ({ author: c.author, body: c.body })))];
  if (!opts.force && mode !== "dry-run" && headCovered({ head: pr.headSha, me, canApprove, posted })) {
    const id = d.store.start({ repo: repo.id, number, title: pr.title, url: pr.url, headSha: pr.headSha });
    d.store.update(id, { status: "skipped", note: "already-on-host" });
    return { kind: "skipped", reason: "already-on-host", reviewId: id };
  }

  // Let people see the crew is on it (review.requestSelf); never held up by the host's answer.
  if (mode !== "dry-run") await requestSelfReview(d, x, pr, "start");

  const limits = pickLimits(d.config, d.quota);
  // [roles] routes the lenses and the verifier through seats, unless this repository names its own harness.
  const seats = repo.review.harness ? undefined : d.seats;
  const routedReview = await seats?.available("review");
  const harness = routedReview ?? (await pickReviewer(d.registry, repo.review.harness ?? d.config.harness.default, d.conformance, limits));
  if (isPickError(harness)) return { kind: "harness", error: harness };
  const verifierId = repo.review.verifier ?? d.config.harness.verifier;
  const routedVerify = repo.review.verifier ? undefined : await seats?.available("verify");
  const verifier = routedVerify ?? (verifierId ? await pickReviewer(d.registry, verifierId, d.conformance, { ...limits, budget: undefined }) : harness);
  if (isPickError(verifier)) return { kind: "harness", error: verifier };
  const lensSeats = routedReview ? seats?.picker("review") : undefined;
  const verifySeats = routedVerify ? seats?.picker("verify") : undefined;

  const reviewId = mode === "dry-run" ? undefined : d.store.start({ repo: repo.id, number, title: pr.title, url: pr.url, headSha: pr.headSha });
  // An older review still waiting in the inbox describes code that's gone.
  if (reviewId !== undefined) d.store.staleOthers(repo.id, number, reviewId);
  try {
    const fetched = await fetchPull({
      dataDir: d.dirs.data,
      repo: repo.ref,
      authEnv: gitAuthEnv(repo.ref, x.token),
      reference: repo.clone,
      number,
      baseRef: pr.baseRef,
      headRefspec: (local) => host.headRefspec(number, local),
    });
    const headSha = fetched.headSha;
    if (reviewId !== undefined && headSha !== pr.headSha) d.store.update(reviewId, { headSha });

    const mb = await mergeBase(fetched.mirror, fetched.baseSha, headSha);
    const signature = patchFingerprint(await diffText(fetched.mirror, mb, headSha));
    const last = d.store.lastReviewed(repo.id, number);
    if (!opts.force && last?.signature && last.headSha !== headSha && last.signature === signature) {
      if (reviewId !== undefined) d.store.update(reviewId, { status: "skipped", note: "merge-only", signature });
      return { kind: "skipped", reason: "merge-only", reviewId };
    }

    let deltaFrom: string | undefined;
    let deltaPatch: string | undefined;
    // The full read of a head the delta review just covered has no delta: last.headSha is this head, so none is made.
    if (!opts.fullRead && last?.status === "posted" && last.headSha !== headSha && (await resolveRef(fetched.mirror, last.headSha)) && (await isAncestor(fetched.mirror, last.headSha, headSha))) {
      deltaFrom = last.headSha;
      deltaPatch = await diffText(fetched.mirror, last.headSha, headSha);
    }

    const checks = await host.getChecks({ ...pr, headSha });
    const { language } = commentTranslator(repo, d.config, d.ui);
    const all = await loadLenses(fetched.mirror, fetched.baseSha, userLensDir(d.dirs));
    const knobs = reviewKnobs(d.config, repo);
    const lenses = all.filter((l) => knobs.lenses.includes(l.id) || (l.source === "repo" && !BUILTIN_LENS_IDS.includes(l.id)));

    const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const extraContext: Record<string, string> = { "pr.md": prMarkdown(pr), "threads.md": threadsMarkdown(threads), "checks.md": checksMarkdown(checks) };
    if (deltaPatch) extraContext["delta.patch"] = deltaPatch;

    const report = await runReview(
      {
        target: { root: fetched.mirror, branch: pr.headRef, base: pr.baseRef, baseSha: fetched.baseSha, headSha, rulesRef: fetched.baseSha, ci: checks.state, ciFailing: checks.failing.filter((f) => !f.allowedToFail).map((f) => f.name).slice(0, 10) },
        jobDir: join(d.dirs.state, "runs", `${repo.id}-${number}-${stamp}`),
        lenses,
        partial: false,
        profile: knobs.profile,
        lensSeats,
        verifySeats,
        harness,
        verifier,
        config: configWithKnobs(d.config, knobs),
        language,
        policy: knobs.policy,
        existingComments: existing(threads),
        extraContext,
        guidelines: repo.review.guidelines,
        deltaFrom,
        signal: d.signal,
        slots: d.agentSlots,
        onEvent: d.onEvent,
      },
      d.version,
    );
    // Cancelled while it finished: whatever it found isn't posted or parked.
    if (d.cancelled?.()) return stopped(d, reviewId);
    await writeFile(join(report.jobDir, "report.md"), renderMarkdown(report, d.ui));
    if (mode === "dry-run") return { kind: "dry-run", report };

    d.store.update(reviewId!, { jobDir: report.jobDir, findings: report.findings.length, event: report.verdict.event, signature });
    if (mode === "inbox") {
      d.store.update(reviewId!, { status: "pending" });
      return { kind: "pending", reviewId: reviewId!, findings: report.findings.length, event: report.verdict.event };
    }
    const posted = await postReview(d, x, reviewId!);
    // Cancelled just before it was posted (the lock refused): nothing went out.
    if (posted.kind === "cancelled") return stopped(d, reviewId);
    return posted.kind === "posted" && mode === "auto" && !opts.fullRead && needsFullRead(report.verdict) ? { ...posted, fullRead: true } : posted;
  } catch (e) {
    // Only the run phase can end here as cancelled: once posting starts the job is locked and can't be cancelled, and
    // a failure of the post is reported as it is.
    if (d.cancelled?.()) return stopped(d, reviewId);
    if (e instanceof ReviewError && e.code === "diff-too-large") {
      // Not a failure: the same commit would be just as large next time. Skipped, so it isn't tried again.
      if (reviewId !== undefined) d.store.update(reviewId, { status: "skipped", note: "too-large" });
      return { kind: "skipped", reason: "too-large", reviewId, lines: Number(e.details.lines), limit: Number(e.details.limit) };
    }
    const error = e instanceof ReviewError && e.code === "all-lenses-failed" ? lensesFailedText(d, String(e.details.failure)) : e instanceof Error ? e.message : String(e);
    if (reviewId !== undefined) d.store.update(reviewId, { status: "failed", error: error.slice(0, 2000) });
    return { kind: "failed", reviewId, error };
  }
}

/** The run was cancelled by you: recorded as such, not as a failure. */
function stopped(d: PrDeps, reviewId: number | undefined): PrOutcome {
  if (reviewId !== undefined) d.store.update(reviewId, { status: "cancelled", error: null });
  return { kind: "cancelled", reviewId };
}

/** How a repository's posts look, from its resolved knobs. */
export function postStyle(knobs: ReviewKnobs, askUnconfirmed?: boolean): PostStyle {
  return { severityStyle: knobs.severityStyle, labels: knobs.labels, maxNits: knobs.maxNits, maxMinors: knobs.maxMinors, askUnconfirmed, threads: knobs.threads };
}

/**
 * A report after a person's edits: the findings changed, and the trust and verdict decided again by core with this
 * repository's policy. No edits: the report as the review wrote it, untouched.
 */
export function editedReport(report: ReviewReport, edits: ReviewEdits | undefined, knobs: ReviewKnobs): ReviewReport | { error: "unknown-finding"; ids: string[] } {
  if (!hasEdits(edits)) return report;
  // Reviews from the daemon always run every lens; a report says it ran only some through its trust or verdict.
  const partial = Boolean(report.trust?.reasons.includes("some-lenses") || report.verdict.reasons.includes("partial-review"));
  const r = reviseReview(
    { findings: report.findings, repeated: report.repeated ?? [], lenses: report.lenses, ci: report.target.ci, ...(report.target.ciFailing ? { ciFailing: report.target.ciFailing } : {}), changedLines: report.changedLines, verifierRan: report.verifier.ran, partial },
    edits,
    knobs.policy,
  );
  if ("error" in r) return r;
  return { ...report, findings: r.findings, repeated: r.repeated, coveredByThreads: r.repeated.length, trust: r.trust, verdict: r.verdict };
}

export interface PreparedPost {
  report: ReviewReport;
  rendered: RenderedReview;
}

/**
 * Exactly what posting this review sends, with the edits applied: the preview and the real post both come from here,
 * so what you saw is what goes out.
 */
export async function preparePost(d: Pick<PrDeps, "config" | "ui" | "version">, repo: LinkedRepo, report: ReviewReport, edits?: ReviewEdits): Promise<PreparedPost | { error: "unknown-finding"; ids: string[] }> {
  const knobs = reviewKnobs(d.config, repo);
  const edited = editedReport(report, edits, knobs);
  if ("error" in edited) return edited;
  const { t } = commentTranslator(repo, d.config, d.ui);
  return { report: edited, rendered: await renderHostReview(edited, t, d.version, postStyle(knobs, d.config.review.askUnconfirmed)) };
}

/**
 * Post a finished review. Refuses when the pull request moved on since: the review would describe old code. `edits`:
 * what a person changed before approving it (findings dropped, reworded or re-rated); the verdict follows from them.
 */
export async function postReview(d: PrDeps, x: PrTarget, reviewId: number, edits?: ReviewEdits): Promise<PrOutcome> {
  const row = d.store.get(reviewId);
  if (!row?.jobDir) return { kind: "failed", reviewId, error: d.ui.t("error.reviewNoReport") };
  // Past this point cancelling does nothing: the post may already be on its way.
  if (d.lock && !d.lock()) return { kind: "cancelled", reviewId };
  // Two approvals at once (the dashboard and the terminal, a double click) must not post it twice: the first one takes
  // the row, the other finds it taken.
  const taken = { kind: "failed", reviewId, error: d.ui.t("error.reviewPosting") } as const;
  if (row.status === "posting") return taken;
  if (row.status !== "pending" && row.status !== "running") return { kind: "failed", reviewId, error: d.ui.t("error.reviewStatus", { status: d.ui.t(`web.status.${row.status}` as MessageKey) }) };
  if (!d.store.claimReview(reviewId, row.status)) return taken;
  try {
    return await postClaimed(d, x, row as ReviewRow & { jobDir: string }, edits);
  } finally {
    // Whatever happened, the row doesn't stay taken: posting set where it went, or it goes back.
    if (d.store.get(reviewId)?.status === "posting") d.store.update(reviewId, { status: row.status === "pending" ? "pending" : "failed" });
  }
}

async function postClaimed(d: PrDeps, x: PrTarget, row: ReviewRow & { jobDir: string }, edits?: ReviewEdits): Promise<PrOutcome> {
  const reviewId = row.id;
  const report = JSON.parse(await readFile(join(row.jobDir, "report.json"), "utf8")) as ReviewReport;
  const pr = await x.host.getPullRequest(row.number);
  if (pr.headSha !== row.headSha) {
    d.store.update(reviewId, { status: "stale" });
    return { kind: "stale", reviewId };
  }
  const prepared = await preparePost(d, x.repo, report, edits);
  if ("error" in prepared) return { kind: "failed", reviewId, error: `${prepared.error}: ${prepared.ids.join(", ")}` };
  const { rendered } = prepared;
  const findings = prepared.report.findings.length;
  const poster = x.poster ?? x.host;
  try {
    if ("error" in poster) throw new Error(poster.error);
    const r = await poster.postReview(pr, rendered);
    // What a person changed is kept next to the report, so the history can tell what went out from what was found.
    if (hasEdits(edits)) await writeFile(join(row.jobDir, "edits.json"), JSON.stringify(edits, null, 2)).catch(() => {});
    d.store.update(reviewId, { status: "posted", postedUrl: r.url ?? pr.url, event: r.event, error: null, ...(hasEdits(edits) ? { findings } : {}) });
    return { kind: "posted", reviewId, url: r.url ?? pr.url, event: r.event, findings };
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    // From the inbox it stays there to retry; an automatic post that failed counts as a failed run.
    d.store.update(reviewId, { error: error.slice(0, 2000), status: row.status === "pending" ? "pending" : "failed" });
    return { kind: "failed", reviewId, error };
  }
}

/** Every lens of a review failed for one reason: a stall or timeout says so with its limit; others keep their kind. */
function lensesFailedText(d: PrDeps, failure: string): string {
  return failure === "stalled" || failure === "timeout"
    ? runFailureText(d.ui, { failure, timeoutMs: d.config.limits.agentTimeout, stallMs: d.config.limits.stallTimeout })
    : `${failure}: every lens failed`;
}
