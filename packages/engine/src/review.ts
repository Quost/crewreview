import { mkdir, writeFile } from "node:fs/promises";
import { cpus } from "node:os";
import { join } from "node:path";
import {
  applyVerifier,
  groupLenses,
  planVerifier,
  profileVerifyScope,
  findingsToVerify,
  dropSelfReported,
  splitByLens,
  type LensGroup,
  type ReviewProfile,
  unreadFindings,
  requireScenario,
  checkEvidence,
  decideVerdict,
  needsCoveragePass,
  mergeCoveragePass,
  earlierFindings,
  classifyEarlier,
  parseUnifiedDiff,
  type EarlierOutcome,
  settleChecks,
  trustLevel,
  type Check,
  type Trust,
  dedupeAgainstThreads,
  dedupeFindings,
  extractJson,
  mapLimit,
  newNonce,
  normalizeRepoPath,
  parseLensOutput,
  parseVerifierOutput,
  severityRank,
  totalChangedLines,
  type CiState,
  type ExistingComment,
  type Finding,
  type LensResult,
  type OmittedFile,
  type Usage,
  type Verdict,
  type VerdictPolicy,
  type Limiter,
} from "@crewreview/core";
import type { FailureKind, Harness, HarnessEvent } from "@crewreview/harness";
import { defaultConcurrency, type Config } from "./config.ts";
import { buildContext, treeOracle, type ChangeContext } from "./context.ts";
import type { Lens } from "./lenses.ts";
import { isPickError } from "./harnesses.ts";
import { groupPrompt, lensPrompt, PROMPT_VERSION, verifierPrompt } from "./prompts.ts";
import { fixedSeat, type SeatChoice, type SeatPicker } from "./seats.ts";

/** How many seats one lens or the verifier tries when each hits its usage limit. */
const MAX_SEAT_TRIES = 4;
/** Failures worth one more run: not a login, a usage limit or a harness that can't do the job. */
const RETRYABLE = /^(timeout|stalled|crash|parse)\b/;

export type ReviewEvent =
  | { type: "context"; context: ChangeContext }
  | { type: "lens-start"; lens: string; harness: string; seat?: string }
  | { type: "agent"; role: string; event: HarnessEvent }
  /** `agent`: the agent that ran it, when one agent covered several lenses (its lens-start names it). */
  | { type: "lens-done"; result: LensResult; agent?: string }
  | { type: "verifier-start"; harness: string; seat?: string }
  | { type: "verifier-done"; ok: boolean; dropped: number; downgraded: number; error?: string }
  | { type: "attendant-start"; harness: string; seat?: string }
  | { type: "attendant-done"; ok: boolean; error?: string }
  /** Something the person should know about the commit this run will make (e.g. it will be unsigned). */
  | { type: "attendant-note"; text: string };

export interface ReviewTarget {
  root: string;
  branch: string;
  base: string;
  baseSha: string;
  headSha: string;
  rulesRef: string;
  ci: CiState;
  /** Names of the checks that failed, when CI is red. */
  ciFailing?: string[];
}

export interface ReviewOptions {
  target: ReviewTarget;
  jobDir: string;
  lenses: Lens[];
  /** The review profile: lean and solo run several lenses in one agent and verify only serious findings. Default: standard. */
  profile?: ReviewProfile;
  /** True when the user picked a subset of lenses. */
  partial: boolean;
  harness: Harness;
  verifier?: Harness;
  /**
   * Seats for the lenses and the verifier, when [roles] routes them (docs/plans/crew-mode.md): each run takes a seat,
   * and a run that hits its usage limit goes on the next seat. Unset: every lens on `harness`, the verifier on
   * `verifier`.
   */
  lensSeats?: SeatPicker;
  verifySeats?: SeatPicker;
  config: Config;
  /** English name of the language findings are written in. */
  language: string;
  policy: VerdictPolicy;
  /** Comments already on the pull request: a finding they cover isn't raised again. */
  existingComments?: ExistingComment[];
  /** More files for ./ctx/. */
  extraContext?: Record<string, string>;
  /** More project rules to read, besides the usual files: paths in the repository, a folder gives its .md files. */
  guidelines?: readonly string[];
  /** Head of the previous review, when this one looks at what changed since. */
  deltaFrom?: string;
  signal?: AbortSignal;
  /**
   * The crew's agent slots: each lens run and the verifier run holds one while it works, so reviews running side by
   * side share limits.maxConcurrentAgents. Unset: this review alone runs that many at once.
   */
  slots?: Limiter;
  onEvent?: (e: ReviewEvent) => void;
}

export interface VerifierSummary {
  ran: boolean;
  /** Not run on purpose: the profile verifies only blocker and major findings, and there were none. */
  skipped?: boolean;
  harness?: string;
  /** The seat that ran it, when [roles] routes the verifier. */
  seat?: string;
  model?: string;
  ok?: boolean;
  dropped: Finding[];
  downgraded: number;
  /** Raised with a place that shows the impact. */
  upgraded?: number;
  error?: string;
  durationMs?: number;
  usage?: Usage;
}

export function sortFindings(list: readonly Finding[]): Finding[] {
  return [...list].sort(
    (a, b) => severityRank(a.severity) - severityRank(b.severity) || a.path.localeCompare(b.path) || a.line - b.line,
  );
}

export interface ReviewReport {
  version: string;
  promptVersion: string;
  startedAt: string;
  finishedAt: string;
  target: Omit<ReviewTarget, "root"> & { mergeBaseSha: string };
  files: { path: string; status: string; additions: number; deletions: number }[];
  changedLines: number;
  /** Changed files the agents didn't get the diff of: minified, generated or too large. */
  omitted?: OmittedFile[];
  commits: string[];
  guidelines: string[];
  /** Project rules read only in part: too long, or past the room for all of them. */
  guidelinesCut?: string[];
  /** The team's review guidance the crew followed (REVIEW.md), read from the rules ref. */
  reviewGuide?: string;
  lenses: LensResult[];
  findings: Finding[];
  droppedByEvidence: number;
  /** Findings on files their own lens said it couldn't review. */
  droppedUnread?: number;
  /** Findings left out because the existing discussion already covers them (they still count in the verdict). */
  coveredByThreads: number;
  repeated: Finding[];
  /** Head of the previous review, when ./ctx/delta.patch shows what changed since. */
  delta?: string;
  /** The lenses started from the delta instead of reading the whole change: such a review never approves. */
  deltaFirst?: boolean;
  /** What became of the blockers, majors and minors earlier reviews raised, decided by code. */
  earlier?: EarlierOutcome[];
  verifier: VerifierSummary;
  verdict: Verdict;
  /** How far the review can be trusted (trustLevel): shown at the top of what's posted. */
  trust?: Trust;
  /** Claims and project rules the review checked against the code. */
  checks?: Check[];
  usage: Usage;
  jobDir: string;
}

export class ReviewError extends Error {
  constructor(
    readonly code: "no-changes" | "diff-too-large" | "all-lenses-failed",
    readonly details: Record<string, string | number> = {},
  ) {
    super(code);
  }
}

function sumUsage(list: (Usage | undefined)[]): Usage {
  const out: Usage = {};
  for (const u of list) {
    if (!u) continue;
    if (u.inputTokens !== undefined) out.inputTokens = (out.inputTokens ?? 0) + u.inputTokens;
    if (u.outputTokens !== undefined) out.outputTokens = (out.outputTokens ?? 0) + u.outputTokens;
    if (u.costUsd !== undefined) out.costUsd = (out.costUsd ?? 0) + u.costUsd;
  }
  return out;
}

function failedLens(lens: string, harness: string, durationMs: number, failure: FailureKind | "parse", error?: string, usage?: Usage): LensResult {
  return { lens, harness, status: "failed", findings: [], coverage: "partial", uncovered: [], durationMs, error: error ? `${failure}: ${error}` : failure, usage };
}

/** One review: context → lenses in parallel → evidence → dedupe → verifier → verdict. */
export async function runReview(o: ReviewOptions, version: string): Promise<ReviewReport> {
  const startedAt = new Date().toISOString();
  await mkdir(o.jobDir, { recursive: true });
  const ctx = await buildContext({ ...o.target, jobDir: o.jobDir, extraContext: o.extraContext, guidelines: o.guidelines, compact: o.config.review.context === "compact" });
  o.onEvent?.({ type: "context", context: ctx });
  if (ctx.files.length === 0) throw new ReviewError("no-changes", { base: o.target.base, head: o.target.branch });
  // Lines of files left out of the diff (a bundle, a generated file) aren't read, so they don't count.
  // Only minified or generated files are out of scope: a cut file is still to be reviewed, from ./head/.
  const leftOut = new Set(ctx.omitted.filter((f) => f.reason === "minified").map((f) => f.path));
  const reviewedLines = totalChangedLines(ctx.files.filter((f) => !leftOut.has(f.path)));
  if (reviewedLines > o.config.limits.maxDiffLines) {
    throw new ReviewError("diff-too-large", { lines: reviewedLines, limit: o.config.limits.maxDiffLines });
  }

  const lenses = o.partial ? o.lenses : o.lenses.filter((l) => l.applies(ctx.files));
  const nonce = newNonce();
  const profile = o.profile ?? "standard";
  const groups = groupLenses(lenses.map((l) => l.id), profile);
  const lensById = new Map(lenses.map((l) => [l.id, l]));
  // Only when delta-first is on (the lean profiles by default) is a re-review narrowed to the delta; the others read the whole change as before.
  const focusDelta = !!(o.deltaFrom && (o.config.review.deltaFirst ?? (profile === "lean" || profile === "solo")) && o.extraContext?.["delta.patch"]);
  const promptCtx = {
    language: o.language,
    nonce,
    ...(ctx.reviewGuide ? { reviewGuide: ctx.reviewGuide } : {}),
    ...(focusDelta ? { focusDelta: true } : {}),
  };
  const changedPaths = ctx.files.map((f) => f.path).filter((p) => !leftOut.has(p));
  const oracle = treeOracle(ctx.headDir);
  // With shared slots the pool is the limit: every lens may queue for one at once.
  const concurrency = o.slots ? Math.max(1, groups.length) : (o.config.limits.maxConcurrentAgents ?? defaultConcurrency(cpus().length));
  /** A slot of the shared pool, or undefined when the signal aborted while waiting. Without a pool: a no-op. */
  const takeSlot = async (): Promise<(() => void) | undefined> => {
    if (!o.slots) return () => {};
    return o.slots.acquire(o.signal).catch(() => undefined);
  };
  const run = { cwd: o.jobDir, access: "read" as const, timeoutMs: o.config.limits.agentTimeout, stallMs: o.config.limits.stallTimeout, signal: o.signal };
  const lensSeats = o.lensSeats ?? fixedSeat(o.harness, o.config);
  const verifySeats = o.verifySeats ?? fixedSeat(o.verifier ?? o.harness, o.config);
  const routed = (c: SeatChoice, routedHere: boolean) => (routedHere ? { seat: c.seat, ...(c.model ? { model: c.model } : {}) } : {});

  let droppedByEvidence = 0;
  let droppedUnread = 0;
  // What each agent answered, kept beside the report so a bad review can be looked into afterwards.
  const transcripts = new Map<string, string>();
  const settled = await mapLimit(groups, concurrency, async (group): Promise<LensResult[]> => {
    const tried: string[] = [];
    let limited: LensResult[] | undefined;
    let retried = false;
    // Set for the focused second pass over files the first run said it didn't read.
    let first: LensResult[] | undefined;
    let passFiles: string[] | undefined;
    for (let attempt = 0; attempt < MAX_SEAT_TRIES; attempt++) {
      const release = await takeSlot();
      if (!release) return first ?? failedGroup(group, o.harness.id, 0, "aborted");
      let c: Awaited<ReturnType<typeof lensSeats>>;
      try {
        c = await lensSeats(tried);
      } catch (e) {
        release();
        throw e;
      }
      // No seat left: the run that hit its limit says why; a pick that found none at all says that.
      if (isPickError(c)) {
        release();
        return first ?? limited ?? failedGroup(group, o.harness.id, 0, "unsupported", `no seat: ${c.error}`);
      }
      tried.push(c.seat);
      const seat = routed(c, !!o.lensSeats);
      o.onEvent?.({ type: "lens-start", lens: group.id, harness: c.harness.id, ...seat });
      const r = await c.harness
        .run({ ...run, prompt: groupPrompt2(group, passFiles), model: c.model, effort: c.effort, onEvent: (event) => o.onEvent?.({ type: "agent", role: group.id, event }) })
        .finally(() => {
          c.done();
          release();
        });
      if (!r.ok && r.failure === "quota" && o.lensSeats) {
        c.limit(r.error ?? "quota");
        // The second pass is a bonus: the first run's answer stands.
        if (first) return first;
        limited = failedGroup(group, c.harness.id, r.durationMs, "quota", r.error, r.usage, seat);
        continue;
      }
      const result = lensResult(group, c, seat, r);
      if (first) return first.map((f) => mergeCoveragePass(f, result.find((x) => x.lens === f.lens)));
      // A lens that timed out, stalled, crashed or answered garbage gets one more run on the same seat: a review with
      // a lens missing can't be trusted, and these failures are often passing.
      if (result.every((x) => x.status === "failed") && !retried && RETRYABLE.test(result[0]?.error ?? "") && !o.signal?.aborted) {
        retried = true;
        tried.pop();
        continue;
      }
      // A lens that finished but left changed files unread gets one focused second pass on those files, same seat.
      const missing = needsCoveragePass(result, changedPaths);
      if (missing.length > 0 && !o.signal?.aborted && attempt + 1 < MAX_SEAT_TRIES) {
        first = result;
        passFiles = missing;
        tried.pop();
        continue;
      }
      return result;
    }
    return first ?? limited ?? failedGroup(group, o.harness.id, 0, "quota");
  });

  /** The prompt of a group: an ordinary lens prompt for a group of one, so those reviews don't change. */
  function groupPrompt2(group: LensGroup, onlyFiles?: readonly string[]): string {
    const members = group.lenses.map((id) => lensById.get(id)!);
    const pc = onlyFiles ? { ...promptCtx, focusDelta: false, onlyFiles } : promptCtx;
    return members.length === 1 ? lensPrompt(members[0]!, pc) : groupPrompt(members, pc);
  }

  function failedGroup(group: LensGroup, harness: string, durationMs: number, failure: FailureKind | "parse", error?: string, usage?: Usage, seat: { seat?: string; model?: string } = {}): LensResult[] {
    // The run's usage is counted once, on the first lens.
    return group.lenses.map((id, i) => ({ ...failedLens(id, harness, durationMs, failure, error, i === 0 ? usage : undefined), ...seat }));
  }

  function lensResult(group: LensGroup, c: SeatChoice, seat: { seat?: string; model?: string }, r: Awaited<ReturnType<Harness["run"]>>): LensResult[] {
    if (r.text) transcripts.set(group.id, r.text);
    if (!r.ok) return failedGroup(group, c.harness.id, r.durationMs, r.failure ?? "crash", r.error, r.usage, seat);
    const parsed = parseLensOutput(extractJson(r.text));
    if (!parsed) return failedGroup(group, c.harness.id, r.durationMs, "parse", r.text.slice(0, 300), r.usage, seat);
    // A file the lens never got the diff of isn't a gap in its review.
    const uncovered = parsed.uncovered.filter((p) => !leftOut.has(normalizeRepoPath(p) ?? p));
    const coverage = parsed.coverage === "partial" && parsed.uncovered.length > 0 && uncovered.length === 0 ? "full" : parsed.coverage;
    // An agent that covered several lenses tagged each finding; the code decides which lens it counts for.
    const byLens = splitByLens(parsed.findings, group.lenses);
    // The checks go to the lens that asks for them (docs), else the first one.
    const checksLens = group.lenses.find((id) => lensById.get(id)?.checks) ?? group.lenses[0]!;
    return group.lenses.map((id, n): LensResult => {
      const raw: Finding[] = (byLens.get(id) ?? []).map((f, i) => ({ ...f, id: `${id}-${i}`, lens: id, lenses: [id] }));
      const ev = checkEvidence(raw, oracle);
      // A finding that says its author didn't look (couldn't run grep, didn't open the folder) is dropped by code too.
      const looked = dropSelfReported(ev.kept);
      droppedByEvidence += ev.dropped.length + looked.dropped.length;
      // A lens can't speak for a file it says it didn't review: decided here, not left to the model.
      const unread = unreadFindings(requireScenario(looked.kept), parsed.uncovered);
      droppedUnread += unread.dropped;
      return {
        lens: id,
        harness: c.harness.id,
        status: ev.hallucinated ? "hallucinated" : "ok",
        findings: unread.kept,
        coverage,
        uncovered,
        // Said to hold or fail only with a real place: decided here, like the findings' evidence.
        ...(id === checksLens && parsed.checks.length ? { checks: settleChecks(parsed.checks, oracle) } : {}),
        durationMs: r.durationMs,
        usage: n === 0 ? r.usage : undefined,
        ...seat,
      };
    });
  }

  const results: LensResult[] = settled.flatMap((s, i) =>
    s.status === "fulfilled" ? s.value : failedGroup(groups[i]!, o.harness.id, 0, "crash", String(s.reason)),
  );
  for (const g of groups) for (const r of results.filter((x) => g.lenses.includes(x.lens))) o.onEvent?.({ type: "lens-done", result: r, agent: g.id });
  if (results.length > 0 && results.every((r) => r.status === "failed")) {
    const kinds = new Set(results.map((r) => r.error?.split(":")[0] ?? "crash"));
    throw new ReviewError("all-lenses-failed", { failure: kinds.size === 1 ? [...kinds][0]! : "crash" });
  }

  // Ids are stable across the whole review: F1 is the most severe before verification.
  let findings = sortFindings(dedupeFindings(results.flatMap((r) => r.findings))).map((f, i) => ({ ...f, id: `F${i + 1}` }));

  const verifier: VerifierSummary = { ran: false, dropped: [], downgraded: 0 };
  const plan = planVerifier({ enabled: o.config.review.verifier, profile, scope: o.config.review.verifyScope, maxNits: o.config.review.maxNits, findings });
  if (plan.run) {
    // Everything that becomes a thread goes to the verifier in one run; only nits past the cap stay out of it.
    const toVerify = findingsToVerify(findings, o.config.review.verifyScope ?? profileVerifyScope(profile), o.config.review.maxNits);
    await writeFile(
      join(ctx.ctxDir, "findings.json"),
      JSON.stringify(toVerify.map(({ id, path, line, endLine, severity, title, body, evidence, scenario, lenses: l }) => ({ id, path, line, endLine, severity, title, body, evidence, scenario, lenses: l })), null, 2),
    );
    const tried: string[] = [];
    let ran: Awaited<ReturnType<Harness["run"]>> | undefined;
    let noSeat: string | undefined;
    for (let attempt = 0; attempt < MAX_SEAT_TRIES; attempt++) {
      const release = await takeSlot();
      if (!release) {
        noSeat = "aborted";
        break;
      }
      let c: Awaited<ReturnType<typeof verifySeats>>;
      try {
        c = await verifySeats(tried);
      } catch (e) {
        release();
        throw e;
      }
      if (isPickError(c)) {
        release();
        noSeat = c.error;
        break;
      }
      tried.push(c.seat);
      const seat = routed(c, !!o.verifySeats);
      Object.assign(verifier, { harness: c.harness.id }, seat);
      o.onEvent?.({ type: "verifier-start", harness: c.harness.id, ...seat });
      ran = await c.harness
        .run({ ...run, prompt: verifierPrompt(promptCtx), onEvent: (event) => o.onEvent?.({ type: "agent", role: "verifier", event }), model: c.model, effort: c.effort })
        .finally(() => {
          c.done();
          release();
        });
      if (!ran.ok && ran.failure === "quota" && o.verifySeats) {
        c.limit(ran.error ?? "quota");
        continue;
      }
      break;
    }
    if (ran?.text) transcripts.set("verifier", ran.text);
    const r = ran ?? { ok: false as const, text: "", exitCode: null, durationMs: 0, failure: "unsupported" as const, error: `no seat: ${noSeat ?? "quota"}` };
    verifier.durationMs = r.durationMs;
    const decisions = r.ok ? parseVerifierOutput(extractJson(r.text)) : undefined;
    if (decisions) {
      // It may raise a severity only with a real place that shows the impact, and never to a blocker.
      const applied = applyVerifier(findings, decisions, { raise: o.config.review.verifierRaise, raiseTo: "major", oracle });
      verifier.ran = true;
      verifier.ok = true;
      verifier.dropped = applied.dropped;
      verifier.downgraded = applied.kept.filter((f) => f.verification?.action === "downgrade").length;
      verifier.upgraded = applied.kept.filter((f) => f.verification?.action === "upgrade").length;
      findings = applied.kept;
    } else {
      verifier.ok = false;
      verifier.error = r.ok ? "parse: the answer wasn't valid JSON" : `${r.failure}: ${r.error}`;
    }
    verifier.usage = r.usage;
    o.onEvent?.({ type: "verifier-done", ok: verifier.ok, dropped: verifier.dropped.length, downgraded: verifier.downgraded, error: verifier.error });
  } else if (plan.verified) {
    // Nothing to verify counts as verified: there is no claim to check.
    verifier.ran = true;
    verifier.ok = true;
  } else if (o.config.review.verifier) {
    // Findings were left unverified on purpose (lean and solo skip nits past the cap): the verdict treats it
    // as a verifier that didn't run, so such a review never approves and never requests changes it can't back.
    verifier.skipped = true;
  }

  // Findings the discussion already covers aren't posted again, but they still count: a blocker that's still in
  // the code keeps blocking, whether or not it was said before.
  let repeated: Finding[] = [];
  let earlier: EarlierOutcome[] = [];
  if (o.existingComments?.length) {
    const d = dedupeAgainstThreads(findings, o.existingComments);
    repeated = sortFindings(d.covered.map((c) => c.finding));
    findings = d.fresh;
    // What became of the blockers, majors and minors raised before: from the threads, the delta and this review.
    const deltaPaths = o.extraContext?.["delta.patch"] ? new Set(parseUnifiedDiff(o.extraContext["delta.patch"]).map((f) => f.path)) : undefined;
    const gone = new Set(ctx.files.filter((f) => f.status === "deleted").map((f) => f.path));
    const present = new Set(ctx.files.map((f) => f.path));
    const list = earlierFindings(o.existingComments, new Set(d.covered.map((c) => c.thread)));
    // A file the change no longer includes (deleted, or reverted to the base) can't have an open finding.
    for (const e of list) if (!present.has(e.path)) gone.add(e.path);
    earlier = classifyEarlier(list, { ...(deltaPaths ? { deltaPaths } : {}), deltaFirst: focusDelta, gonePaths: gone });
  }
  findings = sortFindings(findings);
  // Decided by code from what happened: what the review read, what ran, what's still open.
  const checks = results.flatMap((r) => r.checks ?? []);
  const trust = trustLevel({
    findings: [...findings, ...repeated],
    lenses: results,
    ci: o.target.ci,
    ...(o.target.ciFailing ? { ciFailing: o.target.ciFailing } : {}),
    changedLines: ctx.changedLines,
    maxChangedLines: o.policy.approveMaxChangedLines,
    verifierRan: verifier.ran,
    verifierSkipped: verifier.skipped,
    partial: o.partial,
  });
  const verdict = decideVerdict(
    { findings: [...findings, ...repeated], lenses: results, ci: o.target.ci, changedLines: ctx.changedLines, verifierRan: verifier.ran, verifierSkipped: verifier.skipped, partial: o.partial, trust, deltaOnly: focusDelta },
    o.policy,
  );

  const report: ReviewReport = {
    version,
    promptVersion: PROMPT_VERSION,
    startedAt,
    finishedAt: new Date().toISOString(),
    target: {
      branch: o.target.branch,
      base: o.target.base,
      baseSha: o.target.baseSha,
      headSha: o.target.headSha,
      rulesRef: o.target.rulesRef,
      ci: o.target.ci,
      mergeBaseSha: ctx.mergeBaseSha,
    },
    files: ctx.files.map((f) => ({ path: f.path, status: f.status, additions: f.additions, deletions: f.deletions })),
    changedLines: ctx.changedLines,
    ...(ctx.omitted.length ? { omitted: ctx.omitted } : {}),
    commits: ctx.commits,
    guidelines: ctx.guidelines,
    ...(ctx.guidelinesCut.length || ctx.reviewGuide?.cut ? { guidelinesCut: [...ctx.guidelinesCut, ...(ctx.reviewGuide?.cut ? [ctx.reviewGuide.path] : [])] } : {}),
    ...(ctx.reviewGuide ? { reviewGuide: ctx.reviewGuide.path } : {}),
    lenses: results,
    findings,
    droppedByEvidence,
    droppedUnread,
    ...(checks.length ? { checks } : {}),
    coveredByThreads: repeated.length,
    repeated,
    delta: o.deltaFrom,
    ...(focusDelta ? { deltaFirst: true } : {}),
    ...(earlier.length ? { earlier } : {}),
    verifier,
    verdict,
    trust,
    usage: sumUsage([...results.map((r) => r.usage), verifier.usage]),
    jobDir: o.jobDir,
  };
  // Written last, outside ./ctx/: no agent of this review reads another's answer.
  if (transcripts.size) {
    await mkdir(join(o.jobDir, "agents"), { recursive: true });
    for (const [role, text] of transcripts) await writeFile(join(o.jobDir, "agents", `${role.replace(/[^a-zA-Z0-9_-]/g, "_")}.txt`), text);
  }
  await writeFile(join(o.jobDir, "report.json"), JSON.stringify(report, null, 2));
  return report;
}
