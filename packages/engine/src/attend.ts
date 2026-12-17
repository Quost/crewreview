import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import {
  acceptTitle,
  claimWithoutChange,
  extractJson,
  ciLogExcerpt,
  leftForOwner,
  mayAskForTitle,
  regenerationPlan,
  roundSummary,
  conflictVerdict,
  conflictWaitsOnYou,
  signatureGate,
  silentHumanKeys,
  type RegenerateRule,
  type TitleVerdict,
  type RoundLine,
  linkSpent,
  makeMarker,
  parseMarker,
  reReviewTargets,
  parseAttendOutput,
  removablePaths,
  pendingItems,
  isTrustedBot,
  pickFailingJobs,
  redactSecrets,
  heldPaths,
  parseRawDiff,
  protectedFilesToEdit,
  sensitivePaths,
  specialModePaths,
  settled,
  situationItems,
  ciCapped,
  ciIsGreen,
  ciRoundsInARow,
  syncItem,
  syncPlan,
  type AttendDecision,
  type AttendItem,
  type AttendOutput,
  type AttendRules,
  type LeftItem,
  type SyncPlan,
  type Voice,
} from "@crewreview/core";
import { allowableCommand, lastLines, runProcess, scrubEnv, type Harness } from "@crewreview/harness";
import { gitAuthEnv, HostError, type Permission } from "@crewreview/hosts";
import { createTranslator, languageName, matchLocale, type Translator } from "@crewreview/i18n";
import { attendScope, crewreviewLink, needsPermission } from "@crewreview/core";
import { diffText, git, gitOk, mergeBase } from "./git.ts";
import { isPickError, pickReviewer, pickWriter, type PickError } from "./harnesses.ts";
import { pickLimits, watchQuota } from "./quota.ts";
import { fixedSeatChoice, type SeatChoice } from "./seats.ts";
import { fetchPull, isAncestor, type FetchedPull } from "./mirror.ts";
import type { HostAdapter } from "@crewreview/hosts";
import { jobSignal } from "./cancel.ts";
import type { PrDeps, PrTarget } from "./pr.ts";
import { attendPrompt } from "./prompts.ts";
import type { LinkedRepo } from "./repos.ts";
import type { AttendRow } from "./state.ts";
import { runFailureText } from "./run-failure.ts";
import { identityArgs, isCommitSigned, NoCommitIdentityError, resolveCommitIdentity, SignatureRequiredError, type ResolvedIdentity } from "./commit-identity.ts";
import { addWorktree, ATTEND_DIR, changedPaths, commitAll, pushHead, removeWorktree, stagedModes } from "./worktree.ts";

export type AttendMode = "inbox" | "auto" | "dry-run";

export interface ValidationRun {
  command: string;
  ok: boolean;
  output: string;
}

/** Everything one attendant run decided and did, kept until it's published. */
export interface AttendPayload {
  items: AttendItem[];
  decisions: AttendDecision[];
  /** Items whose reply was posted; a retry may still need to resolve their thread. */
  replied?: string[];
  summary: string;
  changed: string[];
  sensitive: string[];
  validation: ValidationRun[];
  harness: string;
  /** Why an automatic run waits for you anyway. */
  forcedInbox?: "sensitive" | "links" | "validation-failed";
  /** Symlinks and submodules among the changes: they always wait for you. */
  links?: string[];
  /** The base was merged in to keep a stack in line, not because someone asked. */
  sync?: AttendSync;
  /** Fixes undone with a merge that couldn't finish: tried again on their own next time, not left for you. */
  retry?: string[];
  /** Why the `retry` items count as a failed try, in the repository's language. */
  retryReason?: string;
  /** A conflict with the base that wasn't resolved: one failed try of its item, with why (the repository's language). */
  conflictTry?: { key: string; reason: string };
  /** Items that need a commit this round can't make (unsigned, on a branch that needs signatures): left as they are. */
  deferred?: string[];
  /** The new pull request title, accepted by `acceptTitle` for one item: set on the host when the answer is published. */
  title?: { from: string; to: string; for: string };
  /** The title is already set on the host: a retry doesn't set it again. */
  titled?: boolean;
  /** The host refused to set the title: its item went to a person, and a retry doesn't try again. */
  titleFailed?: boolean;
  /** Why the agent's proposed title was refused, in the repository's language. */
  titleRefused?: string;
  /** The summary spoke of work, but nothing changed and nothing was fixed or answered. */
  noChange?: boolean;
  /** Items whose thread this round resolved on the host: what the statistics count. */
  resolved?: string[];
  /** The round's summary went out: a retry doesn't post it again. */
  summarized?: boolean;
  /** Said about the commit's author or signature: it is the host account's and unsigned, though signing was wanted. */
  identityNote?: string;
}

/** Why a stacked branch took its base in: the pull request below moved (`stacked`) or was merged (`restack`). */
export interface AttendSync {
  why: "stacked" | "restack";
  parent: number;
  base: string;
}

export type AttendOutcome =
  /** Nothing new to do. `blocked`: items of this pull request that wait on you or stopped trying. */
  /** `ciCapped`: CI is still red after this many rounds in a row of fixes, so this round left it to you. */
  /** `conflictLeft`: the host still reports a conflict with the base and its item for this head waits on you. */
  | { kind: "nothing"; blocked?: number; ciCapped?: number; conflictLeft?: true }
  | { kind: "waiting"; reason: "settling" | "fork" | "not-yours" | "no-push" | "stack" | "busy"; on?: number }
  | { kind: "pending"; attendId: number; fixed: number; replies: number; forced?: AttendPayload["forcedInbox"]; links?: string[]; left?: LeftItem[]; title?: string }
  | { kind: "done"; attendId: number; commit?: string; replies: number; resolved: number; unresolved: number; resolveError?: string; reReview: boolean; needsHuman: number; synced?: AttendSync; left?: LeftItem[]; title?: string }
  | { kind: "stale"; attendId: number; error?: string }
  | { kind: "failed"; attendId?: number; error: string }
  /** You cancelled it: nothing was pushed or posted, and no item counts a failed try. */
  | { kind: "cancelled"; attendId?: number }
  | { kind: "harness"; error: PickError }
  | { kind: "dry-run"; payload: AttendPayload; diff: string };

export interface AttendDeps extends PrDeps {
  /** "off" never signs commits (tests). Default: your git config decides. */
  signing?: "inherit" | "off";
  /** Commit identity; default: your git config. */
  identity?: { name: string; email: string };
  now?: () => number;
}

function languageFor(repo: LinkedRepo, d: PrDeps): { t: Translator; language: string } {
  const code = repo.attend.commentLanguage ?? repo.review.commentLanguage ?? d.config.review.commentLanguage ?? d.ui.locale;
  return { t: createTranslator(matchLocale(code) ?? "en"), language: languageName(code) };
}

/** The project's own checks (the repository's validate commands), in order, stopping at the first that fails. */
export async function runChecks(commands: readonly string[], cwd: string, timeoutMs: number, signal?: AbortSignal): Promise<ValidationRun[]> {
  const out: ValidationRun[] = [];
  for (const command of commands) {
    if (signal?.aborted) break;
    const argv = process.platform === "win32" ? ["cmd", "/d", "/s", "/c", command] : ["sh", "-c", command];
    const r = await runProcess({ argv, cwd, env: scrubEnv(process.env), timeoutMs, signal });
    const ok = r.exitCode === 0 && !r.timedOut;
    out.push({ command, ok, output: redactSecrets(lastLines(`${r.stdout}\n${r.stderr}`, 60)) });
    if (!ok) break;
  }
  return out;
}

const MARKERS = /^(<{7}|={7}|>{7})( |$)/m;

/**
 * Rebuild conflicted files with the project's own generators: write one side of each file, then run the command in
 * the checkout, with the base commit and the files in CREWREVIEW_BASE and CREWREVIEW_FILES. Returns the files left
 * for the agent, and the first command that failed (or left conflict markers), if any.
 */
export async function regenerateConflicts(
  dir: string,
  base: string,
  conflicted: readonly string[],
  rules: readonly RegenerateRule[],
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<{ rest: string[]; done: string[]; failed?: ValidationRun }> {
  const plan = regenerationPlan(conflicted, rules);
  const done: string[] = [];
  for (const { rule, files } of plan.runs) {
    for (const f of files) {
      const sides = rule.take === "base" ? [base, "HEAD"] : ["HEAD", base];
      let text: string | undefined;
      for (const side of sides) {
        const r = await git(["show", `${side}:${f}`], dir);
        if (r.code === 0) {
          text = r.stdout;
          break;
        }
      }
      if (text !== undefined) await writeFile(join(dir, f), text);
    }
    const argv = process.platform === "win32" ? ["cmd", "/d", "/s", "/c", rule.run] : ["sh", "-c", rule.run];
    const r = await runProcess({ argv, cwd: dir, env: { ...scrubEnv(process.env), CREWREVIEW_BASE: base, CREWREVIEW_FILES: files.join("\n") }, timeoutMs, signal });
    const output = redactSecrets(lastLines(`${r.stdout}\n${r.stderr}`, 60));
    if (r.exitCode !== 0 || r.timedOut) return { rest: plan.rest, done, failed: { command: rule.run, ok: false, output } };
    for (const f of files) {
      if (MARKERS.test(await readFile(join(dir, f), "utf8").catch(() => ""))) return { rest: plan.rest, done, failed: { command: rule.run, ok: false, output: `${f}: conflict markers left` } };
    }
    done.push(...files);
  }
  return { rest: plan.rest, done };
}

/** Cut at a word boundary, with an ellipsis, to keep commit lines readable. */
export function shorten(text: string, max: number): string {
  const t = text.replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,.;:—-]+$/, "")}…`;
}

/** "- src/users.ts:15 SQL injection in findUserByEmail" from the item's first line, without markdown. */
export function commitLine(item: AttendItem | undefined, reply: string): string {
  const where = item?.path ? `${item.path}${item.line ? `:${item.line}` : ""}` : (item?.author ?? "");
  const first = (item?.text ?? reply).split("\n").find((l) => l.trim()) ?? "";
  const plain = first
    .replace(/^[^:]{1,40}:\s*/, "") // "author: "
    .replace(/<!--.*?-->/g, "")
    .replace(/[*_`]/g, "")
    .replace(/^\p{Extended_Pictographic}\S*\s*/u, "")
    .replace(/^\S+\s+·\s+[^—]*—\s*/, ""); // "blocker · security — "
  return shorten(`- ${where} ${plain || reply}`, 100);
}

/** Delete the files the agent named, the ones code lets go (tracked, inside, not a secret). Returns what went. */
async function removeRequested(dir: string, requested: readonly string[]): Promise<string[]> {
  if (!requested.length) return [];
  const tracked = new Set((await gitOk(["ls-files", "-z"], dir)).split("\0").filter(Boolean));
  const { remove } = removablePaths(requested, tracked, ATTEND_DIR);
  // Literal: a tracked file named "*" deletes that file, not the whole tree.
  if (remove.length) await gitOk(["--literal-pathspecs", "rm", "-q", "--", ...remove], dir);
  return remove;
}

async function discardChanges(dir: string): Promise<void> {
  await git(["checkout", "--", "."], dir);
  await git(["clean", "-fdq", "-e", ATTEND_DIR], dir);
}

async function runAgent(
  c: SeatChoice,
  routed: boolean,
  d: AttendDeps,
  cwd: string,
  access: "read" | "write",
  prompt: string,
  extra: { commands?: readonly string[]; timeoutMs?: number } = {},
): Promise<{ ok: true; text: string } | { ok: false; error: string }> {
  const h = c.harness;
  const timeoutMs = extra.timeoutMs ?? d.config.limits.agentTimeout;
  d.onEvent?.({ type: "attendant-start", harness: h.id, ...(routed ? { seat: c.seat } : {}) });
  const r = await h.run({
    prompt,
    cwd,
    access,
    timeoutMs,
    stallMs: d.config.limits.stallTimeout,
    ...(extra.commands?.length ? { commands: extra.commands } : {}),
    model: c.model,
    effort: c.effort,
    signal: d.signal,
    onEvent: (event) => d.onEvent?.({ type: "agent", role: "attendant", event }),
  });
  // A seat at its usage limit pauses (with the seats that share it); the next job takes another.
  if (!r.ok && r.failure === "quota") c.limit(r.error ?? "quota");
  if (r.ok) {
    d.onEvent?.({ type: "attendant-done", ok: true });
    return { ok: true, text: r.text };
  }
  const error = runFailureText(d.ui, { failure: r.failure ?? "crash", error: r.error, timeoutMs, stallMs: d.config.limits.stallTimeout });
  d.onEvent?.({ type: "attendant-done", ok: false, error: r.failure === "quota" || r.failure === "stalled" || r.failure === "timeout" ? error : r.error });
  return { ok: false, error };
}

/**
 * Answer the reviews on one of your pull requests: find what's pending, let the agent fix or reply in a worktree,
 * check its work, then publish (auto) or park it in the inbox. The agent never pushes or posts.
 */
export interface AttendOptions {
  /** The open pull request this one sits on (its branch is this one's base), from the daemon's listing. */
  parent?: { number: number; headRef: string; headSha: string };
  /** Whose pull requests to attend: "mine" (default), "all", or "others". */
  authors?: "mine" | "all" | "others";
}

export async function attendPullRequest(d: AttendDeps, x: PrTarget, number: number, mode: AttendMode, opts: AttendOptions = {}): Promise<AttendOutcome> {
  const job = d.control?.begin(x.repo.id, number);
  if (!job) return attendOne(d, x, number, mode, opts);
  try {
    return await attendOne({ ...d, signal: jobSignal(d.signal, job), cancelled: () => job.cancelled(), lock: () => job.lock() }, x, number, mode, opts);
  } finally {
    job.end();
  }
}

async function attendOne(d: AttendDeps, x: PrTarget, number: number, mode: AttendMode, opts: AttendOptions): Promise<AttendOutcome> {
  d = { ...d, onEvent: watchQuota(d.quota, d.onEvent) };
  const { repo, host } = x;
  const s = repo.attend;
  const now = d.now?.() ?? Date.now();
  const pr = await host.getPullRequest(number);
  const me = await host.whoami();
  const authors = opts.authors ?? "mine";
  const mine = pr.author.toLowerCase() === me.toLowerCase();
  // Decided in core. A colleague's pull request needs your push rights, and its answer always waits in the inbox.
  const scope = attendScope(authors, mine, needsPermission(authors, mine) ? await host.permission(me) : undefined);
  if (!scope.serve) return { kind: "waiting", reason: scope.reason };
  if (scope.theirs && mode === "auto") mode = "inbox";
  if (pr.fromFork) return { kind: "waiting", reason: "fork" };
  // The daemon and a manual run must not answer the same pull request twice.
  if (mode !== "dry-run" && d.store.attending(repo.id, number)) return { kind: "waiting", reason: "busy" };

  const [threads, reviews] = await Promise.all([host.listThreads(number), host.listReviews(number)]);
  // The polish loop stops after a few rounds: a reviewer can always find one more nit.
  const polish = s.fromCrew && d.store.polishRounds(repo.id, number) < s.maxPolishRounds;
  const rules: AttendRules = { me, trustedBots: s.trustedBots, fromCrew: polish, crew: await reviewAccount(x, threads, me) };
  const done = d.store.attendDone(repo.id, number);
  let candidates = pendingItems({ threads, reviews, rules, done });
  // The pull request's own state, when the repository asks for it: a conflict with its base, a red CI.
  // A red CI gets a few rounds in a row, then waits for you: each fix is a new push that would get its own try.
  let ciCappedAt: number | undefined;
  if (s.fix && (s.conflicts || s.ci)) {
    const ci = s.ci ? await ciState(host, pr) : undefined;
    if (ci?.green && mode !== "dry-run") d.store.markCiGreen(repo.id, number, now);
    const cap = { inARow: ciRoundsInARow(d.store.ciRounds(repo.id, number), d.store.ciGreenAt(repo.id, number)), max: s.maxCiRounds };
    const situation = { headSha: pr.headSha, baseRef: pr.baseRef, conflicts: pr.conflicts, failing: ci?.failing };
    candidates.push(...situationItems(situation, { conflicts: s.conflicts, ci: s.ci, cap }, done));
    if (ciCapped(situation, { ci: s.ci, cap }, done)) {
      ciCappedAt = cap.inARow;
      if (mode !== "dry-run") d.store.markItems(repo.id, number, [`ci:${pr.headSha}`], "needs-human");
    }
  }

  // A stack moves bottom up: each branch takes in the one below as soon as it moves, and the base once it's merged.
  const fetch = () =>
    fetchPull({
      dataDir: d.dirs.data,
      repo: repo.ref,
      authEnv: gitAuthEnv(repo.ref, x.token),
      reference: repo.clone,
      number,
      baseRef: pr.baseRef,
      headRefspec: (local) => host.headRefspec(number, local),
    });
  let early: FetchedPull | undefined;
  let plan: Extract<SyncPlan, { kind: "merge" }> | undefined;
  let sync: AttendSync | undefined;
  if (s.fix && s.conflicts) {
    const link = d.store.stackLink(repo.id, number);
    if (opts.parent || (link && link.parentRef !== pr.baseRef)) {
      early = await fetch();
      const behind = !(await isAncestor(early.mirror, early.baseSha, early.headSha));
      const linkInHead = link ? await isAncestor(early.mirror, link.parentSha, early.headSha) : false;
      const input = { baseRef: pr.baseRef, parent: opts.parent, link, behind, linkInHead };
      if (mode !== "dry-run" && linkSpent(input)) d.store.dropStackLink(repo.id, number);
      const p = syncPlan(input);
      if (p.kind === "merge") {
        plan = p;
        const item = syncItem(p, { headSha: early.headSha, baseSha: early.baseSha, baseRef: pr.baseRef }, done);
        // The sync merges the base anyway: a conflict the host reports is part of it.
        if (item) {
          candidates = [...candidates.filter((i) => i.kind !== "conflict"), item];
          sync = { why: p.why, parent: p.parent, base: pr.baseRef };
        }
      }
    }
  }

  // Only people who can push to the repository may steer the agent, and the bots you listed (a bot by the host's
  // word, with exactly that login). Everyone whose words would reach the agent is asked about, not just the last one:
  // an item from someone else is dropped, and in one that stays (our own finding included) their words are left out.
  const steer = new Map<string, boolean>();
  for (const v of candidates.flatMap((it) => it.voices ?? [])) {
    const who = v.author.toLowerCase();
    if (steer.has(who)) continue;
    if (isTrustedBot(v, s.trustedBots)) steer.set(who, true);
    else steer.set(who, isWriter(await host.permission(v.author)));
  }
  const allowed = (v: Voice) => steer.get(v.author.toLowerCase()) ?? false;
  const screened = new Map(pendingItems({ threads, reviews, rules, done, allowed }).map((it) => [it.key, it]));
  let items: AttendItem[] = [];
  const ignored: string[] = [];
  for (const it of candidates) {
    // A conflict, a red CI or a sync: nobody's words.
    if (!it.voices) {
      items.push(it);
      continue;
    }
    const kept = screened.get(it.key);
    if (kept) items.push(kept);
    else {
      ignored.push(it.key);
      console.warn(`attend: ignoring item ${it.key} on PR #${number}: author "${it.author}" has no write access`);
    }
  }
  if (ignored.length && mode !== "dry-run") d.store.markItems(repo.id, number, ignored, "ignored");
  if (items.length === 0) {
    const stopped = d.store.blockedItems(repo.id, number).filter((b) => b.status === "needs-human" || b.status === "gave-up");
    // The conflict is still there and its item for this head is yours now: say so, not "nothing to answer".
    const conflictLeft = s.fix && s.conflicts && conflictWaitsOnYou({ conflicts: pr.conflicts, headSha: pr.headSha, blocked: stopped });
    return { kind: "nothing", ...(stopped.length ? { blocked: stopped.length } : {}), ...(ciCappedAt !== undefined ? { ciCapped: ciCappedAt } : {}), ...(conflictLeft ? { conflictLeft: true as const } : {}) };
  }
  if (mode !== "dry-run" && !settled(items, now, d.config.attend.quiet)) return { kind: "waiting", reason: "settling" };

  // Taking the base in with nothing to resolve is git's job: no agent, so no harness needed either.
  const mechanical = !!early && items.every((i) => i.kind === "conflict") && (await mergesClean(early.mirror, early.headSha, early.baseSha, plan?.mergeBase));
  let seat: SeatChoice | undefined;
  let routed = false;
  if (!mechanical) {
    const limits = pickLimits(d.config, d.quota);
    // [roles] routes the attendant through seats, unless this repository names its own harness.
    const seats = s.harness ? undefined : d.seats?.picker("attend", { write: s.fix });
    const taken = seats ? await seats([]) : undefined;
    if (taken && isPickError(taken)) return { kind: "harness", error: taken };
    const pick = taken ? taken.harness : s.fix ? await pickWriter(d.registry, s.harness ?? d.config.harness.default, d.conformance, limits) : await pickReviewer(d.registry, s.harness ?? d.config.harness.default, d.conformance, limits);
    if (isPickError(pick)) return { kind: "harness", error: pick };
    routed = !!taken;
    seat = taken ?? fixedSeatChoice(pick, d.config);
  }
  const harnessId = seat?.harness.id ?? "git";

  // Cancelled while it fetched or picked its agent: nothing started, but this head still isn't tried again by itself.
  if (d.cancelled?.()) {
    if (mode !== "dry-run") d.store.setAttendCancelledAt(repo.id, number, pr.headSha);
    return { kind: "cancelled" };
  }
  const attendId = mode === "dry-run" ? undefined : d.store.startAttend({ repo: repo.id, number, title: pr.title, url: pr.url, headSha: pr.headSha });
  let worktree: string | undefined;
  let mirror: string | undefined;
  let identityNote: string | undefined;
  // Each step the agent or a check took may have been cut short by a cancel: nothing after it goes on, so nothing is
  // committed, pushed or posted.
  const stop = () => {
    if (d.cancelled?.()) throw new Error("cancelled");
  };
  try {
    if (attendId !== undefined) {
      for (const old of d.store.staleAttends(repo.id, number, attendId)) if (old.worktree) await removeStale(old.worktree);
    }
    const fetched = early ?? (await fetch());
    mirror = fetched.mirror;
    const stamp = new Date(now).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    const jobDir = join(d.dirs.state, "runs", `attend-${repo.id}-${number}-${stamp}`);
    worktree = await addWorktree(fetched.mirror, fetched.headSha, join(d.dirs.state, "work", `${repo.id}-${number}-${stamp}`));
    await mkdir(jobDir, { recursive: true });
    // Who the commit will be by, settled before an agent spends anything: with no identity there is nothing to commit as.
    // A round that only replies makes no commit, so it needs no identity (and never asks the host for one).
    const who: ResolvedIdentity = s.fix ? await resolveCommitIdentity(worktree, { clone: repo.clone, host, config: d.config.git, explicit: d.identity, t: d.ui }) : {};
    if (who.note) {
      identityNote = who.note;
      d.onEvent?.({ type: "attendant-note", text: who.note });
    }
    // A branch that needs signed commits never gets an unsigned one: without a way to sign, this round only answers.
    // What the host can't say counts as no, so a host that fails to answer doesn't stop the round.
    const required = s.fix ? await host.requiresSignedCommits?.(pr.baseRef).catch(() => undefined) : undefined;
    const signs = who.signs === true && d.signing !== "off";
    const unsignedBlock = !signatureGate({ required, willSign: signs }).ok;
    const fix = s.fix && !unsignedBlock;
    const deferred: string[] = [];
    if (unsignedBlock) {
      const why = d.ui.t("attend.signatureRequired", { branch: pr.baseRef });
      // A conflict or a red CI is fixed only by a commit: it waits, untouched, until commits can be signed.
      for (const it of items) if (it.kind === "conflict" || it.kind === "ci") deferred.push(it.key);
      items = items.filter((it) => !deferred.includes(it.key));
      if (items.length === 0) throw new SignatureRequiredError(why);
      identityNote = identityNote ? `${identityNote}\n${why}` : why;
      d.onEvent?.({ type: "attendant-note", text: why });
    }

    // A conflict: merge the base here (never a rebase: the push stays a fast-forward) and let the agent resolve it.
    let merging: { conflicted: string[] } | undefined;
    let regenerated: string[] = [];
    let regenFailed: ValidationRun | undefined;
    let toResolve = 0;
    if (items.some((i) => i.kind === "conflict")) {
      // Some git versions want an identity even for a merge that doesn't commit yet: the same one the commit gets.
      const conflicted = await startMerge(worktree, fetched.baseSha, plan?.mergeBase, identityArgs({ identity: who.identity }));
      if (conflicted) {
        merging = { conflicted };
        // Files the project's generators rebuild are done by code before the agent starts; it resolves the rest.
        let rest = conflicted;
        if (conflicted.length && s.regenerate.length) {
          const r = await regenerateConflicts(worktree, fetched.baseSha, conflicted, s.regenerate, d.config.attend.validateTimeout, d.signal);
          stop();
          regenerated = r.done;
          regenFailed = r.failed;
          rest = r.failed ? conflicted.filter((f) => !r.done.includes(f)) : r.rest;
        }
        toResolve = rest.length;
        const list = rest.length ? rest.map((f) => `- ${f}`).join("\n") : regenerated.length ? "(none left: the generator rebuilt them)" : "(none: the merge went through on its own)";
        const rebuilt = regenerated.length ? `\n\nRebuilt by the project's generator, leave them as they are:\n${regenerated.map((f) => `- ${f}`).join("\n")}` : "";
        items = items.map((i) => (i.kind === "conflict" ? { ...i, text: `${i.text}\n\nFiles with conflicts:\n${list}${rebuilt}` } : i));
      }
    }

    const ctx = join(worktree, ATTEND_DIR);
    await mkdir(ctx, { recursive: true });
    const mb = await mergeBase(fetched.mirror, fetched.baseSha, fetched.headSha);
    await writeFile(join(ctx, "items.json"), JSON.stringify(items.map((it) => ({ ...it, text: redactSecrets(it.text) })), null, 2));
    await writeFile(join(ctx, "pr.md"), `# ${redactSecrets(pr.title)}\n\n${pr.headRef} → ${pr.baseRef}\n\n${redactSecrets(pr.body || "(no description)")}\n`);
    await writeFile(join(ctx, "diff.patch"), await diffText(fetched.mirror, mb, fetched.headSha));

    const { language } = languageFor(repo, d);
    const access = fix ? "write" : "read";
    const commented = protectedFilesToEdit(items, merging?.conflicted.filter((f) => !regenerated.includes(f)) ?? []);
    // Full autonomy: the project's checks are the only commands the agent may run, and only where its harness can
    // be held to that list. They come from your repository settings, never from the pull request.
    const full = fix && s.autonomy === "full";
    const commands = full && seat?.harness.capabilities.commands ? s.validate.filter(allowableCommand) : [];
    const extra = full ? { commands, timeoutMs: d.config.limits.fullTimeout } : {};
    const base = { language, owner: me, fix, dir: ATTEND_DIR, protectedFiles: commented, protectedMode: s.protectedFiles, decide: s.decide, autonomy: s.autonomy, commands, title: !!host.updateTitle };
    let parsed: AttendOutput | undefined;
    let removed: string[] = [];
    if (seat) {
      const first = await runAgent(seat, routed, d, worktree, access, attendPrompt(base), extra);
      stop();
      if (!first.ok) throw new Error(first.error);
      parsed = parseAttendOutput(extractJson(first.text), items);
      if (!parsed) throw new Error("parse: the answer wasn't valid JSON");
      if (full) removed = await removeRequested(worktree, parsed.remove);
    } else {
      // A clean merge of the base is the whole answer; the checks below still have to pass.
      parsed = { decisions: items.map((i) => ({ key: i.key, action: "fixed" as const, reply: "" })), summary: "", remove: [] };
    }

    let changed = fix ? await changedPaths(worktree) : [];
    let validation: ValidationRun[] = [];
    let forcedInbox: AttendPayload["forcedInbox"];
    if (changed.length && s.validate.length) {
      validation = await runChecks(s.validate, worktree, d.config.attend.validateTimeout, d.signal);
      stop();
      const failed = validation.find((v) => !v.ok);
      if (failed && seat) {
        // One more try with the failure in hand; then it's yours to look at.
        const second = await runAgent(seat, routed, d, worktree, access, attendPrompt({ ...base, failedCheck: `$ ${failed.command}\n${failed.output}` }), extra);
        stop();
        const next = second.ok ? parseAttendOutput(extractJson(second.text), items) : undefined;
        // The title proposed on the first try stands unless the second one proposes another.
        if (next) parsed = { ...next, ...((next.title ?? parsed.title) ? { title: (next.title ?? parsed.title)! } : {}) };
        if (second.ok && full) removed = [...new Set([...removed, ...(await removeRequested(worktree, parsed.remove))])];
        changed = await changedPaths(worktree);
        validation = await runChecks(s.validate, worktree, d.config.attend.validateTimeout, d.signal);
        stop();
      }
      if (validation.some((v) => !v.ok)) forcedInbox = "validation-failed";
    }

    let decisions = parsed.decisions;
    let retry: string[] = [];
    let conflictTry: AttendPayload["conflictTry"];
    if (unsignedBlock) {
      // Whatever needed a commit waits: it isn't fixed, and it isn't a failed try either. Answers still go out.
      const waits = decisions.filter((x) => x.action === "fixed" || (x.action === "needs-human" && !x.reply.trim())).map((x) => x.key);
      deferred.push(...waits);
      decisions = decisions.filter((x) => !waits.includes(x.key));
      if (decisions.length === 0) throw new SignatureRequiredError(d.ui.t("attend.signatureRequired", { branch: pr.baseRef }));
    }
    if (items.some((i) => i.kind === "conflict")) {
      const conflictKey = items.find((i) => i.kind === "conflict")!.key;
      const unresolved: string[] = [];
      for (const f of merging?.conflicted ?? []) {
        const text = await readFile(join(worktree, f), "utf8").catch(() => "");
        if (MARKERS.test(text)) unresolved.push(f);
      }
      const asked = decisions.find((x) => x.key === conflictKey) ?? { key: conflictKey, action: "needs-human" as const, reply: "" };
      const tried = d.store.blockedItems(repo.id, number).find((b) => b.key === conflictKey)?.attempts ?? 0;
      // A generator that failed wrote one side over its files: no markers, but not resolved either.
      const verdict = conflictVerdict({ merged: !!merging, unresolved, generatorFailed: !!regenFailed, toResolve, edited: merging ? (await agentTouched(worktree)).length > 0 : false, agent: asked, attempts: tried, maxAttempts: s.maxAttempts });
      if (verdict.kind === "resolved") {
        decisions = decisions.map((x) => (x.key === conflictKey ? { ...x, action: "fixed" as const } : x));
      } else {
        const t = languageFor(repo, d).t;
        const files = unresolved.length ? unresolved : (merging?.conflicted ?? []);
        const reason = !merging ? t.t("attend.conflictNothingToMerge", { base: pr.baseRef }) : t.tp("attend.conflictUnresolved", files.length, { base: pr.baseRef, count: files.length, files: files.slice(0, 5).join(", ") + (files.length > 5 ? ", …" : "") });
        // Half a merge is worse than none: undo all of it.
        if (merging) await git(["merge", "--abort"], worktree);
        merging = undefined;
        // Only the conflict is in question. The other fixes went with the merge: they're tried again by themselves.
        retry = decisions.filter((x) => x.action === "fixed" && x.key !== conflictKey).map((x) => x.key);
        decisions = decisions.filter((x) => !retry.includes(x.key));
        const left = (reply: string) => (decisions = decisions.map((x) => (x.key === conflictKey ? { ...x, action: "needs-human" as const, reply } : x)));
        if (verdict.kind === "human") left(verdict.cause === "generator" ? t.t("attend.regenerateFailed", { command: regenFailed!.command }) : asked.reply.trim());
        else if (verdict.kind === "give-up") left(reason);
        else {
          // A failed try: it comes back at the next check, and is left to you with this reason after the usual attempts.
          decisions = decisions.filter((x) => x.key !== conflictKey);
          conflictTry = { key: conflictKey, reason };
        }
        if (regenFailed) validation = [...validation, regenFailed];
        changed = [];
      }
    }
    // The title is the agent's proposal for one item: code decides. Only with that item fixed, asking for it as it may
    // (a red CI, or someone who can steer the agent), and a host that can set it. What the rules refuse is said in the
    // user's language, and only that item goes to a person.
    let title: AttendPayload["title"];
    let titleRefused: string | undefined;
    const proposal = fix ? parsed.title : undefined;
    const titleItem = proposal && decisions.find((x) => x.key === proposal.for && x.action === "fixed") ? items.find((i) => i.key === proposal.for) : undefined;
    if (proposal && titleItem) {
      const { t } = languageFor(repo, d);
      const verdict: TitleVerdict = !host.updateTitle
        ? { ok: false, reason: "unsupported" }
        : !mayAskForTitle(titleItem, allowed)
          ? { ok: false, reason: "item" }
          : redactSecrets(proposal.value) !== proposal.value
            ? { ok: false, reason: "secret" }
            : acceptTitle(pr.title, proposal.value, { keepDraft: repo.ref.kind === "gitlab" });
      if (verdict.ok) title = { from: pr.title, to: verdict.title, for: proposal.for };
      else {
        titleRefused = t.t(`attend.titleRefused.${verdict.reason}`, { missing: (verdict.missing ?? []).join(", ") });
        // Only this item: the reason replaces its reply (which says what the title is now), even if code changed too.
        decisions = decisions.map((x) => (x.key === proposal.for ? { ...x, action: "needs-human" as const, reply: titleRefused! } : x));
      }
    }
    // During a merge, what the agent changed: not what came from the base.
    const touched = merging ? await agentTouched(worktree) : undefined;
    if (merging?.conflicted.length) await gitOk(["add", "--", ...merging.conflicted], worktree);
    const claimsFix = decisions.some((x) => x.action === "fixed");
    if (merging) {
      // The merge itself is the fix for the conflict, whatever else changed.
    } else if (claimsFix && changed.length === 0) {
      // "Fixed" with nothing changed isn't fixed, unless the fix is the title: only the item the title was accepted for.
      // The reply of the others says what changed, which isn't true: they go out with no reply.
      decisions = decisions.map((x) => (x.action === "fixed" && x.key !== title?.for ? { ...x, action: "needs-human" as const, reply: "" } : x));
    } else if (!claimsFix && changed.length > 0) {
      await discardChanges(worktree);
      changed = [];
    }
    // A needs-human with no reason isn't a verdict, whatever the agent meant: it's a failed try, and comes back at the
    // next check (given up with a reason after the usual attempts).
    let retryReason: string | undefined;
    const silent = silentHumanKeys(decisions);
    if (silent.length) {
      retry = [...new Set([...retry, ...silent])];
      decisions = decisions.filter((x) => !silent.includes(x.key));
      retryReason = languageFor(repo, d).t.t("attend.silentHuman");
    }
    // A summary that talks of work while nothing changed and nothing was fixed or answered: say so on the run.
    const noChange = !merging && fix && claimWithoutChange({ summary: parsed.summary, changed: touched ?? changed, decisions, titled: !!title });
    const paths = touched ?? changed;
    // A path rule can't see a symlink or a submodule pointer: git's modes can. During a merge, only what the agent
    // touched counts (a nested repository shows up as "dir/" among the untracked).
    let links: string[] = [];
    if (paths.length) {
      const mine = new Set(paths.map((p) => p.replace(/\/$/, "")));
      links = specialModePaths(parseRawDiff(await stagedModes(worktree))).filter((p) => !touched || mine.has(p));
    }
    const sensitive = [...new Set([...links, ...sensitivePaths(paths)])];
    // Protected files wait for you, unless the repository lets the ones a reviewer commented on go out. Symlinks and
    // submodules always wait.
    if (links.length) forcedInbox ??= "links";
    if (heldPaths(paths, commented, s.protectedFiles, links).length) forcedInbox ??= "sensitive";

    stop();
    let commitSha: string | undefined;
    if (changed.length || merging) {
      // A sync says what it is in the title; its item's text isn't a change worth a line.
      const fixed = decisions.filter((x) => x.action === "fixed" && !x.key.startsWith("sync:"));
      const lines = [...new Set(fixed.map((f) => commitLine(items.find((i) => i.key === f.key), f.reply)))];
      const title = merging ? `Merge ${pr.baseRef} into ${pr.headRef}` : shorten(parsed.summary || "Address review feedback", 100);
      const message = [title, "", ...(lines.length ? [...lines, ""] : []), `Assisted-by: Crewreview ${d.version}${seat ? ` (${harnessId})` : ""}`].join("\n");
      // The message goes to the host with the push: no secret the agent quoted goes with it.
      commitSha = await commitAll(worktree, redactSecrets(message), { signing: d.signing, identity: who.identity, signingConfig: who.signing });
      // Asked to sign is not signed: where the branch needs signatures, the commit must carry one before it can go.
      if (required === true && !(await isCommitSigned(worktree, commitSha))) throw new SignatureRequiredError(d.ui.t("attend.signatureMissing", { branch: pr.baseRef }));
    }

    const payload: AttendPayload = { items, decisions, summary: parsed.summary, changed: paths, sensitive, validation, harness: harnessId, forcedInbox, ...(links.length ? { links } : {}), ...(sync ? { sync } : {}), ...(retry.length ? { retry } : {}), ...(retryReason ? { retryReason } : {}), ...(conflictTry ? { conflictTry } : {}), ...(deferred.length ? { deferred } : {}), ...(title ? { title } : {}), ...(titleRefused ? { titleRefused } : {}), ...(noChange ? { noChange } : {}), ...(identityNote ? { identityNote } : {}) };
    await writeFile(join(jobDir, "attend.json"), JSON.stringify(payload, null, 2));
    const diff = commitSha ? (await git(["show", "--no-color", "--stat", "--patch", commitSha], worktree)).stdout : "";
    await writeFile(join(jobDir, "diff.patch"), diff);

    if (mode === "dry-run") {
      await removeWorktree(fetched.mirror, worktree);
      return { kind: "dry-run", payload, diff };
    }
    stop();
    d.store.updateAttend(attendId!, { jobDir, worktree, commitSha: commitSha ?? null, payload: JSON.stringify(payload), note: forcedInbox ?? (noChange ? "no-change" : null) });
    if (mode === "inbox" || forcedInbox) {
      d.store.updateAttend(attendId!, { status: "pending" });
      const replies = decisions.filter((x) => x.reply.trim()).length;
      const left = leftForOwner(items, decisions);
      return { kind: "pending", attendId: attendId!, fixed: decisions.filter((x) => x.action === "fixed").length, replies, forced: forcedInbox, ...(links.length ? { links } : {}), ...(left.length ? { left } : {}), ...(title ? { title: title.to } : {}) };
    }
    stop();
    const published = await publishAttend(d, x, attendId!);
    // The lock refused: you cancelled it between the check above and the first push. Nothing went out.
    if (published.kind === "cancelled") throw new Error("cancelled");
    return published;
  } catch (e) {
    // The host asked to slow down: not the comment's fault, so no item loses an attempt. "rate-limit:<epoch ms>" says
    // when writes may resume.
    const error = attendErrorText(e);
    if (d.cancelled?.()) {
      // Stopped by you: the worktree goes, no item counts a try, and this head isn't answered again by itself.
      if (attendId !== undefined) d.store.updateAttend(attendId, { status: "cancelled", error: null });
      if (mode !== "dry-run") d.store.setAttendCancelledAt(repo.id, number, pr.headSha);
      if (worktree && mirror) await removeWorktree(mirror, worktree).catch(() => {});
      return { kind: "cancelled", attendId };
    }
    if (attendId !== undefined) {
      // A login or quota problem, or a machine with no git identity, isn't the comment's fault: it doesn't use up the
      // item's attempts.
      if (!(e instanceof NoCommitIdentityError) && !(e instanceof SignatureRequiredError) && !/^(auth|quota|rate-limit):/.test(error)) d.store.failItems(repo.id, number, items.map((i) => i.key), s.maxAttempts, now, error);
      d.store.updateAttend(attendId, { status: "failed", error: error.slice(0, 2000) });
    }
    if (worktree && mirror) await removeWorktree(mirror, worktree).catch(() => {});
    return { kind: "failed", attendId, error };
  } finally {
    seat?.done();
  }
}

/** Whether merging `base` into `head` needs nobody: git finds no conflict. `from` replaces the usual merge base. */
async function mergesClean(mirror: string, head: string, base: string, from?: string): Promise<boolean> {
  const r = await git(["merge-tree", "--write-tree", ...(from ? [`--merge-base=${from}`] : []), head, base], mirror);
  return r.code === 0;
}

/**
 * Start merging `base` into the worktree's HEAD without committing: the next commit is the merge. `from` replaces the
 * usual merge base (git 2.40+). Returns the files left with conflict markers, or undefined when there was nothing to
 * merge.
 */
async function startMerge(dir: string, base: string, from: string | undefined, who: string[]): Promise<string[] | undefined> {
  if (from) {
    const r = await git([...who, "merge-tree", "--write-tree", "--name-only", "--no-messages", `--merge-base=${from}`, "HEAD", base], dir);
    // 0: clean, 1: conflicts. Anything else (an old git without --merge-base) falls back to a plain merge.
    if (r.code === 0 || r.code === 1) {
      const [tree, ...files] = r.stdout.split("\n");
      // The merged tree, conflict markers included, becomes the index and the working copy; MERGE_HEAD makes the
      // next commit a merge with the base as its second parent, like `git merge --no-commit` would.
      await gitOk(["read-tree", "--reset", "-u", tree!.trim()], dir);
      const mergeHead = (await gitOk(["rev-parse", "--git-path", "MERGE_HEAD"], dir)).trim();
      await writeFile(resolve(dir, mergeHead), `${base}\n`);
      return r.code === 1 ? [...new Set(files.map((f) => f.trim()).filter(Boolean))] : [];
    }
  }
  await git([...who, "merge", "--no-ff", "--no-commit", base], dir);
  if ((await git(["rev-parse", "-q", "--verify", "MERGE_HEAD"], dir)).code !== 0) return undefined;
  return (await git(["diff", "--name-only", "--diff-filter=U"], dir)).stdout.split("\n").filter(Boolean);
}

/**
 * The jobs that turned CI red, at most three, with the part of their logs that says what failed (secrets taken
 * out). Jobs that only gather the others' results go last.
 */
async function ciState(host: HostAdapter, pr: { headSha: string } & Parameters<HostAdapter["getChecks"]>[0]): Promise<{ green: boolean; failing?: { name: string; log?: string }[] }> {
  const checks = await host.getChecks(pr);
  if (checks.state !== "red") return { green: ciIsGreen(checks.state) };
  const read: { name: string; log?: string }[] = [];
  for (const f of checks.failing.filter((x) => !x.allowedToFail).slice(0, 6)) {
    const raw = f.job && host.ciLog ? await host.ciLog(f.job).catch(() => undefined) : undefined;
    read.push({ name: f.name, log: raw });
  }
  return { green: false, failing: pickFailingJobs(read, 3).map((j) => ({ name: j.name, log: j.log ? redactSecrets(ciLogExcerpt(j.log)) : undefined })) };
}

/** Files the agent changed during a merge: against the merged index, plus new ones. */
async function agentTouched(dir: string): Promise<string[]> {
  const edited = (await git(["diff", "--name-only"], dir)).stdout.split("\n").filter(Boolean);
  const added = (await git(["ls-files", "--others", "--exclude-standard"], dir)).stdout.split("\n").filter(Boolean);
  return [...new Set([...edited, ...added])];
}

async function removeStale(worktree: string): Promise<void> {
  // The mirror is the worktree's common dir; git finds it from inside.
  const common = (await git(["rev-parse", "--git-common-dir"], worktree)).stdout.trim();
  if (common) await removeWorktree(common, worktree).catch(() => {});
}

const ROUND_ICON: Record<RoundLine["action"], string> = { fixed: "✅", replied: "💬", declined: "🚫", "needs-human": "✋" };
const ROUND_KIND = { thread: "attend.leftKind.thread", review: "attend.leftKind.review", comment: "attend.leftKind.comment", conflict: "attend.leftKind.conflict", ci: "attend.leftKind.ci" } as const;

/** One comment that says what a round did with each item, so a reviewer sees it without opening every resolved thread. */
function roundBody(t: Translator, lines: readonly RoundLine[], owner: string, commit: string | undefined, version: string, number: number): string {
  const head = commit ? t.t("attend.round.head", { sha: commit.slice(0, 7) }) : t.t("attend.round.headNoCommit");
  const out = [`**${head}**`, ""];
  for (const l of lines) {
    const where = l.path ? `\`${l.path}${l.line ? `:${l.line}` : ""}\`` : t.t(ROUND_KIND[l.kind]);
    const by = l.author ? ` (@${l.author})` : "";
    const what = l.action === "needs-human" ? t.t("attend.round.left", { owner }) : t.t(`attend.round.${l.action}`);
    out.push(`- ${ROUND_ICON[l.action]} ${what} · ${where}${by}${l.reason ? ` — ${l.reason}` : ""}`);
  }
  out.push("", `<sub>🤖 ${t.t("attend.footer", { crewreview: crewreviewLink("comment") })}</sub>`, makeMarker({ kind: "round", ref: String(number), version }));
  return out.join("\n");
}

const isWriter = (p: Permission) => p === "write" || p === "admin";

/**
 * The login the repository's review account posts as, when one posts our findings and a thread starts with what looks
 * like one of them that isn't yours: a finding marker counts only on a comment Crewreview wrote.
 */
async function reviewAccount(x: PrTarget, threads: readonly { comments: readonly { author: string; body: string }[] }[], me: string): Promise<string[]> {
  const poster = x.poster;
  if (!poster || "error" in poster) return [];
  const other = threads.some((th) => {
    const first = th.comments[0];
    return first && first.author.toLowerCase() !== me.toLowerCase() && parseMarker(first.body)?.kind === "finding";
  });
  if (!other) return [];
  const login = await poster.whoami().catch(() => undefined);
  return login ? [login] : [];
}

/** Push the commit (if any), post the replies, resolve fixed threads and ask reviewers to look again. */
export async function publishAttend(d: AttendDeps, x: PrTarget, attendId: number): Promise<AttendOutcome> {
  // Past this point cancelling does nothing: the push and the replies may already be on their way.
  if (d.lock && !d.lock()) return { kind: "cancelled", attendId };
  const row = d.store.getAttend(attendId);
  // Two approvals at once (the dashboard and the terminal, a double click) must not push and reply twice: the first
  // one takes the row, the other finds it taken.
  if (row?.status === "posting") return { kind: "waiting", reason: "busy" };
  if (!row?.payload || !row.worktree || (row.status !== "pending" && row.status !== "running")) return { kind: "failed", attendId, error: d.ui.t("error.nothingToPublish") };
  if (!d.store.claimAttend(attendId, row.status)) return { kind: "waiting", reason: "busy" };
  try {
    return await publishClaimed(d, x, row as AttendRow & { payload: string; worktree: string });
  } finally {
    // Whatever happened, the row doesn't stay taken: publishing set where it went, or it goes back.
    if (d.store.getAttend(attendId)?.status === "posting") d.store.updateAttend(attendId, { status: row.status === "pending" ? "pending" : "failed" });
  }
}

async function publishClaimed(d: AttendDeps, x: PrTarget, row: AttendRow & { payload: string; worktree: string }): Promise<AttendOutcome> {
  const attendId = row.id;
  const payload = JSON.parse(row.payload) as AttendPayload;
  const { repo, host } = x;
  const s = repo.attend;
  const pr = await host.getPullRequest(row.number);
  const finish = async () => removeStale(row.worktree!);
  // A retry after a failure further down finds our own commit already on the branch: that isn't stale.
  const alreadyPushed = Boolean(row.commitSha) && pr.headSha === row.commitSha;
  if (pr.headSha !== row.headSha && !alreadyPushed) {
    d.store.updateAttend(attendId, { status: "stale" });
    await finish();
    return { kind: "stale", attendId };
  }
  // The title was proposed for the one the pull request had then: someone changed it since, so the answer is redone.
  if (payload.title && !payload.titled && !payload.titleFailed && pr.title !== payload.title.from && pr.title !== payload.title.to) {
    d.store.updateAttend(attendId, { status: "stale" });
    await finish();
    return { kind: "stale", attendId };
  }
  try {
    if (row.commitSha && !alreadyPushed) {
      const pushed = await pushHead(row.worktree, pr.headRef, gitAuthEnv(repo.ref, x.token));
      if (!pushed.ok) {
        d.store.updateAttend(attendId, { status: "stale", error: pushed.error });
        await finish();
        return { kind: "stale", attendId, error: pushed.error };
      }
    }
    // The title first, so the replies and the new CI run already see it. A run that only changes the title has no push.
    if (payload.title && !payload.titled && !payload.titleFailed) {
      if (pr.title !== payload.title.to) {
        if (!host.updateTitle) throw new Error("this host can't change the title of a pull request");
        try {
          await host.updateTitle(pr, redactSecrets(payload.title.to));
          payload.titled = true;
        } catch (e) {
          // A host that says no (no permission, a locked pull request) is no reason to hold the replies back: only the
          // item the title was for goes to a person, with why, and a retry doesn't ask the host again.
          const why = languageFor(repo, d).t.t("attend.titleRefused.failed", { error: (e instanceof Error ? e.message : String(e)).replace(/\s+/g, " ").slice(0, 200) });
          payload.titleFailed = true;
          payload.decisions = payload.decisions.map((x) => (x.key === payload.title!.for ? { ...x, action: "needs-human" as const, reply: why } : x));
        }
      } else payload.titled = true;
      d.store.updateAttend(attendId, { payload: JSON.stringify(payload) });
    }
    const { t } = languageFor(repo, d);
    // A retry must not post a reply twice. The saved list covers a failure after some replies went out;
    // the markers on the host cover a crash between posting a reply and saving that list.
    const posted = new Set(payload.replied ?? []);
    const alreadyResolved = new Set<string>();
    const login = await host.whoami();
    const me = login.toLowerCase();
    let roundComment: string | undefined;
    for (const thread of await host.listThreads(row.number)) {
      if (thread.resolved) alreadyResolved.add(thread.id);
      for (const comment of thread.comments) {
        const marker = parseMarker(comment.body);
        // Only our own replies: anyone can paste a marker into a comment to keep a reply from going out.
        if (marker?.kind === "reply" && marker.ref && comment.author.toLowerCase() === me) posted.add(marker.ref);
        // The summary this account left on an earlier round: updated in place, not posted again.
        if (marker?.kind === "round" && !thread.resolvable && comment.author.toLowerCase() === me) roundComment = comment.id;
      }
    }
    let replies = 0;
    let resolved = 0;
    // A run that publishes from the start keeps which threads it resolved, even none. One that went out partly before
    // this was kept would be wrong as "known, empty", so it stays without the list and statistics estimate it.
    if (!payload.resolved && !payload.replied?.length && posted.size === 0) payload.resolved = [];
    const unresolved: string[] = [];
    for (const dec of payload.decisions) {
      // A needs-human item still gets its one-line reason, so the reviewer isn't left with silence; it stays open.
      if (!dec.reply.trim()) continue;
      const item = payload.items.find((i) => i.key === dec.key);
      if (!item) continue;
if (!posted.has(dec.key)) {
        const fixedIn = dec.action === "fixed" && row.commitSha ? ` · ${t.t("attend.fixedIn", { sha: row.commitSha.slice(0, 7) })}` : "";
        const crewreview = crewreviewLink("comment");
        // Redacted like what goes into prompts: an agent can quote a secret it read in the checkout.
        const body = `${redactSecrets(dec.reply.trim())}\n\n<sub>🤖 ${t.t("attend.footer", { crewreview })}${fixedIn}</sub>\n${makeMarker({ kind: "reply", ref: dec.key, version: d.version })}`;
        if (item.threadId) await host.reply(pr, item.threadId, body);
        else if (host.comment) await host.comment(pr, body);
        else continue;
        replies++;
        posted.add(dec.key);
        payload.replied = [...(payload.replied ?? []), dec.key];
        d.store.updateAttend(attendId, { payload: JSON.stringify(payload) });
      }
      if (dec.action === "fixed" && item.kind === "thread" && item.threadId && s.resolve && !alreadyResolved.has(item.threadId)) {
        // Resolving is a courtesy: the fix and the reply are already out. A failure is reported, not fatal.
        await host.resolve(pr, item.threadId).then(
          () => {
            resolved++;
            // Saved now, like the replies: a failure further on must not lose what is already on the host.
            if (payload.resolved) {
              payload.resolved = [...payload.resolved, dec.key];
              d.store.updateAttend(attendId, { payload: JSON.stringify(payload) });
            }
          },
          (e) => unresolved.push(e instanceof Error ? e.message : String(e)),
        );
      }
    }
    if (s.summary === "auto" && !payload.summarized) {
      const lines = roundSummary(payload.items, payload.decisions);
      if (lines) {
        // A courtesy, like resolving: a failure is reported, not fatal.
        const body = redactSecrets(roundBody(t, lines, login, row.commitSha ?? undefined, d.version, row.number));
        const sent = roundComment && host.editComment ? host.editComment(pr, roundComment, body) : host.comment?.(pr, body);
        await Promise.resolve(sent).then(
          () => {
            payload.summarized = true;
            d.store.updateAttend(attendId, { payload: JSON.stringify(payload) });
          },
          (e) => unresolved.push(e instanceof Error ? e.message : String(e)),
        );
      }
    }
    const handled = payload.decisions.filter((x) => x.action !== "needs-human").map((x) => x.key);
    const human = payload.decisions.filter((x) => x.action === "needs-human").map((x) => x.key);
    d.store.markItems(repo.id, row.number, handled, "handled");
    d.store.markItems(repo.id, row.number, human, "needs-human");
    // Undone with a merge that couldn't finish: an attempt, not a verdict; given up after maxAttempts like a failure.
    if (payload.retry?.length) d.store.failItems(repo.id, row.number, payload.retry, s.maxAttempts, Date.now(), payload.retryReason);
    // A conflict nobody resolved: a failed try with its own reason. Past the last one the round left it to you instead.
    if (payload.conflictTry) d.store.failItems(repo.id, row.number, [payload.conflictTry.key], s.maxAttempts, Date.now(), payload.conflictTry.reason);

    let reReview = false;
    if (s.reReview && (row.commitSha || replies > 0)) {
      const askers = payload.items.filter((i) => !i.fromCrew && i.author).map((i) => i.author);
      const targets = reReviewTargets({ who: s.reReviewWho, reviews: await host.listReviews(row.number), askers, me: await host.whoami().catch(() => undefined) });
      reReview = await host.requestReReview(pr, targets).catch(() => false);
    }
    d.store.updateAttend(attendId, { status: "done", payload: JSON.stringify(payload), error: unresolved[0]?.slice(0, 2000) ?? null });
    // Once the base is in after a merge below, later merges compare from the usual place again.
    if (payload.sync?.why === "restack" && row.commitSha) d.store.dropStackLink(repo.id, row.number);
    await finish();
    const synced = payload.sync && row.commitSha ? { synced: payload.sync } : {};
    // Which items are yours now, so you don't have to work out which threads were skipped.
    const left = leftForOwner(payload.items, payload.decisions);
    return { kind: "done", attendId, commit: row.commitSha ?? undefined, replies, resolved, unresolved: unresolved.length, resolveError: unresolved[0], reReview, needsHuman: human.length, ...synced, ...(left.length ? { left } : {}), ...(payload.title && payload.titled ? { title: payload.title.to } : {}) };
  } catch (e) {
    const error = attendErrorText(e);
    d.store.updateAttend(attendId, { error: error.slice(0, 2000), status: row.status === "pending" ? "pending" : "failed" });
    return { kind: "failed", attendId, error };
  }
}

/**
 * What an error in a round says. The host asking to slow down is not the comment's fault, so no item loses an attempt:
 * "rate-limit:<epoch ms>" says when writes may resume.
 */
function attendErrorText(e: unknown): string {
  if (e instanceof HostError && e.kind === "rate-limit") return `rate-limit:${e.retryAt ?? ""}: ${e.message}`;
  return e instanceof Error ? e.message : String(e);
}

/** Throw away a waiting fix: its items won't be picked up again. */
export async function discardAttend(d: PrDeps, attendId: number): Promise<boolean> {
  const row = d.store.getAttend(attendId);
  if (!row || row.status !== "pending") return false;
  const payload = row.payload ? (JSON.parse(row.payload) as AttendPayload) : undefined;
  if (payload) d.store.markItems(row.repo, row.number, payload.items.map((i) => i.key), "ignored");
  d.store.updateAttend(attendId, { status: "discarded" });
  if (row.worktree) await removeStale(row.worktree);
  return true;
}
