import { requestSelfReview } from "./request-self.ts";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DEFAULT_RULES, isServed, stackWait, Limiter, handsOff, orderWork, holdsStack, stackOrder, stackParents, type StackStanding, type PullRequest, type ReviewRules, type SkipReason } from "@crewreview/core";
import { createHost, HostError, hostTransport, reposWithOpenPullRequests, resolveToken, type HostAdapter } from "@crewreview/hosts";
import { posterFor } from "./account.ts";
import { defaultConcurrency, type Config } from "./config.ts";
import { decidePull, decisionInput, startOrder, when } from "./decide.ts";
import { attendPullRequest, type AttendDeps, type AttendOutcome } from "./attend.ts";
import { autoMergeStep, type AutoMergeEvent } from "./automerge.ts";
import { reviewPullRequest, type PrDeps, type PrOutcome, type PrTarget } from "./pr.ts";
import { expandOrgs, isOrg, type LinkedRepo } from "./repos.ts";

import type { TaskEvent } from "./tasks.ts";

export type DaemonEvent =
  | { type: "repo-error"; repo: string; error: string; code?: "no-token" }
  /** The terminal's `crewreview` now points at the app's, so one update covers both. `was`: the copy it replaced. */
  | { type: "cli-linked"; path: string; was?: string }
  | { type: "skip"; repo: string; number: number; reason: SkipReason }
  | { type: "start"; repo: string; number: number; title: string; sha: string }
  | { type: "outcome"; repo: string; number: number; outcome: PrOutcome }
  | { type: "attend-start"; repo: string; number: number; title: string }
  | { type: "attend-outcome"; repo: string; number: number; outcome: AttendOutcome }
  /** The host's auto-merge turned on (or the pull request merged right away), off again, or refused. */
  | AutoMergeEvent
  /** `offline`: links the host couldn't be reached for (no network), said once here instead of an error each. */
  | { type: "cycle"; repos: number; reviewed: number; waiting: number; offline?: string[] }
  | { type: "update"; version: string; installed: boolean; error?: string }
  /** A harness updated and proved its new version by itself before the cycle. */
  | { type: "reproved"; harness: string; version: string; passed: boolean }
  /** A crew mode task reached a milestone: planned, a step committed, reviewed, opened, waiting, asking, failed. */
  | { type: "task"; repo: string; task: string; title: string; event: TaskEvent };

export function rulesFor(repo: LinkedRepo, config: Config): ReviewRules {
  return {
    ...DEFAULT_RULES,
    authors: repo.review.authors,
    skipLabels: repo.review.skipLabels,
    baseBranches: repo.review.baseBranches,
    reviewDrafts: repo.review.reviewDrafts,
    reviewBots: repo.review.reviewBots,
    settleMs: config.review.settle,
    ciMaxWaitMs: config.review.ciMaxWait,
    ci: repo.review.ci ?? config.review.ci,
    conflicts: repo.review.conflicts ?? config.review.conflicts,
    trigger: repo.review.trigger ?? config.review.trigger,
    askLabel: repo.review.askLabel ?? config.review.askLabel,
    maxFailures: config.review.maxFailures,
  };
}

/** Connect to a linked repository's host with a token found on this machine. */
export async function connect(repo: LinkedRepo, version: string): Promise<PrTarget | { error: "no-token" }> {
  const tk = await resolveToken(repo.ref);
  if (!tk) return { error: "no-token" };
  const host: HostAdapter = createHost(repo.ref, hostTransport(repo.ref, tk.token, `crewreview/${version}`));
  return { repo, host, token: tk.token, poster: await posterFor(repo, version) };
}

export class NoToken extends Error {}

/** The repositories of an organization link with open pull requests, read with a token found on this machine. */
export async function openInOrg(org: LinkedRepo, version: string): Promise<string[]> {
  const tk = await resolveToken(org.ref);
  if (!tk) throw new NoToken();
  return reposWithOpenPullRequests(org.ref, hostTransport(org.ref, tk.token, `crewreview/${version}`));
}

interface Due {
  target: PrTarget;
  pr: PullRequest;
  firstSeen: number;
  /** You asked for it now: it goes first. */
  forced: boolean;
}

/** Said once per commit and reason: a pull request skipped every few minutes isn't news. */
function saySkip(d: PrDeps, log: (e: DaemonEvent) => void, repo: string, pr: PullRequest, reason: SkipReason): void {
  const said = `${pr.headSha}:${reason}`;
  const key = `${repo}#${pr.number}`;
  if (d.skipsSaid?.get(key) !== said) log({ type: "skip", repo, number: pr.number, reason });
  d.skipsSaid?.set(key, said);
}

/** The labels a pull request carries now (the listing may be minutes old); the listed ones when the host can't say. */
async function freshLabels(item: Due): Promise<string[]> {
  return (await item.target.host.getPullRequest(item.pr.number).catch(() => item.pr)).labels;
}

/** One pass over every linked repository: find what's due, review the oldest first, up to the cycle limit. */
export async function runCycle(
  d: PrDeps,
  links: readonly LinkedRepo[],
  log: (e: DaemonEvent) => void,
  now = () => Date.now(),
  /** How to reach each repository's host (tests swap in an in-memory one). */
  connectTo: (repo: LinkedRepo) => Promise<PrTarget | { error: "no-token" }> = (r) => connect(r, d.version),
  /** Which repositories of an organization link have open pull requests (tests swap this too). */
  listOrg: (org: LinkedRepo) => Promise<string[]> = (o) => openInOrg(o, d.version),
): Promise<{ reviewed: number; waiting: number }> {
  // A host out of reach (no network, the computer just woke up) isn't an error of that repository: it's said once,
  // in the cycle's summary, and tried again on the next cycle.
  const offline = new Set<string>();
  const failed = (repo: string, e: unknown) => {
    if (e instanceof HostError && e.kind === "network") offline.add(repo);
    else log({ type: "repo-error", repo, error: e instanceof Error ? e.message : String(e) });
  };
  // Organizations become their repositories with open pull requests, found with one search each. A paused
  // organization isn't searched; a paused repository stays paused even inside an active organization.
  const expanded = await expandOrgs(
    links.filter((l) => !(isOrg(l) && l.paused)),
    listOrg,
    (org, e) => (e instanceof NoToken ? log({ type: "repo-error", repo: org.id, error: "no-token", code: "no-token" }) : failed(org.id, e)),
  );
  const repos = expanded.filter((r) => !r.paused);
  const due: Due[] = [];
  const targets = new Map<string, PrTarget | { error: "no-token" }>();
  const reach = async (repo: LinkedRepo) => {
    if (!targets.has(repo.id)) targets.set(repo.id, await connectTo(repo));
    return targets.get(repo.id)!;
  };

  // Answer reviews on your own pull requests first: people are waiting on those.
  let attended = 0;
  for (const repo of repos.filter((r) => r.attend.mode !== "off")) {
    const target = await reach(repo);
    if ("error" in target) {
      log({ type: "repo-error", repo: repo.id, error: "no-token", code: "no-token" });
      continue;
    }
    try {
      const me = (await target.host.whoami()).toLowerCase();
      const open = await target.host.listOpenPullRequests();
      // Stacks bottom up: a branch that takes in the one below goes first, so the one above sees it this same check.
      const parents = stackParents(open);
      for (const pr of stackOrder(open)) {
        const parent = parents.get(pr.number);
        // Remember what each of your pull requests sits on: once the one below is merged, the link is all that's left.
        if (parent && pr.author.toLowerCase() === me) d.store.setStackLink(repo.id, pr.number, { parent: parent.number, parentRef: parent.headRef, parentSha: parent.headSha });
      }
      // The pull request that merges first leads its stack: while it holds the stack, the ones above it wait.
      const held = new Set<number>();
      for (const pr of orderWork(open, d.config.schedule.order, (p) => ({ pr: p, repo: repo.id, opened: when(p.createdAt ?? "", p.number), updated: when(p.updatedAt, 0) }))) {
        if (attended >= d.config.attend.maxPerCycle || d.signal?.aborted) break;
        // Whose pull requests (attend.authors): yours by default; a colleague's too when the repository asks for it.
        if (pr.draft || !isServed(repo.attend.authors, pr.author.toLowerCase() === me)) continue;
        // Marked by you, or carrying the skip label: the crew doesn't answer it and doesn't auto-merge it. What it
        // had turned on in the host's auto-merge goes off again. It doesn't hold the pull requests above it.
        const off = handsOff({ marked: d.store.handsOff(repo.id, pr.number), labels: pr.labels, skipLabels: repo.attend.skipLabels });
        if (off) {
          saySkip(d, log, repo.id, pr, off === "marked" ? "hands-off" : "label");
          if (pr.autoMerge && d.store.autoMergeByCrew(repo.id, pr.number)) {
            try {
              const merge = await autoMergeStep(d, target, pr, { me, stacked: false, outcome: { kind: "nothing" }, handsOff: true });
              if (merge) log(merge);
            } catch (err) {
              failed(repo.id, err);
            }
          }
          continue;
        }
        // You cancelled the answer on this commit: it waits for a new commit, or for "answer now".
        if (d.store.attendCancelledAt(repo.id, pr.number) === pr.headSha) continue;
        const job = { repo: repo.id, number: pr.number, title: pr.title, kind: "attend" as const };
        const parent = parents.get(pr.number);
        if (repo.attend.stackInOrder && parent) {
          // The one below leads, but not for ever: after the patience, this one is answered even if it is still busy.
          const key = `${repo.id}#${pr.number}`;
          const w = stackWait({ parentHolds: held.has(parent.number), since: d.stackWaits?.get(key), now: now(), patience: d.config.attend.stackPatience });
          if (w.since === undefined) d.stackWaits?.delete(key);
          else d.stackWaits?.set(key, w.since);
          if (w.wait) {
            held.add(pr.number);
            // Said once per wait, so a person looking at the log knows why nothing happens on this one.
            if (d.skipsSaid?.get(`stack:${key}`) !== String(w.since)) log({ type: "attend-outcome", repo: repo.id, number: pr.number, outcome: { kind: "waiting", reason: "stack", on: parent.number } });
            d.skipsSaid?.set(`stack:${key}`, String(w.since));
            continue;
          }
        }
        const opts = { ...(parent ? { parent: { number: parent.number, headRef: parent.headRef, headSha: parent.headSha } } : {}), authors: repo.attend.authors };
        const outcome = await attendPullRequest({ ...(d as AttendDeps), onEvent: (e) => d.onJobEvent?.(job, e) ?? d.onEvent?.(e) }, target, pr.number, repo.attend.mode === "auto" ? "auto" : "inbox", opts);
        try {
          // Still on the branch of a pull request below, even one merged since: not the bottom of a stack yet.
          const link = d.store.stackLink(repo.id, pr.number);
          const stacked = !!parent || (!!link && link.parentRef === pr.baseRef);
          const merge = await autoMergeStep(d, target, pr, { me, stacked, outcome });
          if (merge) log(merge);
        } catch (err) {
          failed(repo.id, err);
        }
        // CI left to you after its rounds of fixes is said once: the head is marked, so the next check is quiet.
        // A conflict left to you is said once per head too: the next check of the same head is quiet.
        if (outcome.kind === "nothing" && outcome.conflictLeft) {
          const key = `attend-conflict:${repo.id}#${pr.number}`;
          if (d.skipsSaid?.get(key) !== pr.headSha) log({ type: "attend-outcome", repo: repo.id, number: pr.number, outcome });
          d.skipsSaid?.set(key, pr.headSha);
          continue;
        }
        if ((outcome.kind === "nothing" && outcome.ciCapped === undefined) || (outcome.kind === "waiting" && outcome.reason === "not-yours")) continue;
        if (outcome.kind === "harness") {
          // No harness can answer here: that's about the repository, not this pull request. Said once until it changes.
          const key = `attend-harness:${repo.id}`;
          const said = `${outcome.error.error}:${"name" in outcome.error ? outcome.error.name : ""}`;
          if (d.skipsSaid?.get(key) !== said) log({ type: "attend-outcome", repo: repo.id, number: pr.number, outcome });
          d.skipsSaid?.set(key, said);
          // The next one may only need its base merged in, which needs no harness.
          continue;
        }
        if (outcome.kind !== "waiting") d.skipsSaid?.delete(`attend-harness:${repo.id}`);
        log({ type: "attend-outcome", repo: repo.id, number: pr.number, outcome });
        if (outcome.kind !== "waiting") attended++;
        const fix = repo.attend.fix;
        const standing: StackStanding = {
          outcome,
          conflicts: fix && repo.attend.conflicts ? pr.conflicts === true : undefined,
          ci: fix && repo.attend.ci ? (await target.host.getChecks(pr)).state : undefined,
        };
        if (holdsStack(standing)) held.add(pr.number);
      }
    } catch (err) {
      failed(repo.id, err);
    }
  }

  const active = repos.filter((r) => r.review.mode !== "off");
  for (const repo of active) {
    const target = await reach(repo);
    if ("error" in target) {
      log({ type: "repo-error", repo: repo.id, error: "no-token", code: "no-token" });
      continue;
    }
    try {
      const me = await target.host.whoami();
      const rules = rulesFor(repo, d.config);
      for (const pr of await target.host.listOpenPullRequests()) {
        // A head the crew sees for the first time dates from the host's last update, not from now: a repository
        // linked a moment ago has pull requests pushed days ago, which don't need to settle.
        const firstSeen = d.store.firstSeen(repo.id, pr.number, pr.headSha, Math.min(now(), Date.parse(pr.updatedAt) || now()));
        const input = decisionInput(d.store, repo, pr, { me, rules, firstSeenAt: firstSeen, now: now() });
        // The same decision the review queue shows. Only ask for CI when everything else says yes: it costs a request.
        const { decision: e } = await decidePull(input, async () => (await target.host.getChecks(pr)).state);
        if (!e.eligible) {
          // Said once per commit and reason: a draft skipped every few minutes isn't news.
          const said = `${pr.headSha}:${e.reason}`;
          const key = `${repo.id}#${pr.number}`;
          if (e.reason !== "already-reviewed" && e.reason !== "own" && e.reason !== "not-own" && d.skipsSaid?.get(key) !== said) log({ type: "skip", repo: repo.id, number: pr.number, reason: e.reason });
          d.skipsSaid?.set(key, said);
          continue;
        }
        due.push({ target, pr, firstSeen, forced: input.reviewNow === true });
        // review.requestSelf = "on-queue": the crew shows it will review this head before it starts.
        await requestSelfReview(d, target, pr, "queue");
      }
    } catch (err) {
      failed(repo.id, err);
    }
  }
  // In the order the settings ask for (the oldest first by default); a stack still goes bottom up.
  const queue = startOrder(due, d.config.schedule.order, (x) => ({ repo: x.target.repo.id, pr: x.pr, firstSeen: x.firstSeen, forced: x.forced }));
  let reviewed = 0;
  let dropped = 0;
  const items = queue.slice(0, d.config.schedule.maxReviewsPerCycle);
  // One pool of agent slots for every review of this cycle: the cap is the crew's, not each review's.
  const slots = d.agentSlots ?? new Limiter(d.config.limits.maxConcurrentAgents ?? defaultConcurrency(cpus().length));
  let next = 0;
  let stopped = false;
  // Starting is one at a time and in queue order, even though the reviews then run side by side.
  let gate: Promise<unknown> = Promise.resolve();
  const claim = (): Promise<Due | undefined> => {
    const p = gate.then(async () => {
      while (!stopped && !d.signal?.aborted && next < items.length) {
        const item = items[next++]!;
        // You may have marked it (or labelled it on the host) since it was listed, while the reviews before it ran.
        const off = handsOff({ marked: d.store.handsOff(item.target.repo.id, item.pr.number), labels: await freshLabels(item), skipLabels: item.target.repo.attend.skipLabels });
        if (off) {
          saySkip(d, log, item.target.repo.id, item.pr, off === "marked" ? "hands-off" : "label");
          dropped++;
          continue;
        }
        // What you asked for now is answered by starting it: it doesn't hold the next heads too.
        if (item.forced) d.store.setReviewNow(item.target.repo.id, item.pr.number, undefined);
        log({ type: "start", repo: item.target.repo.id, number: item.pr.number, title: item.pr.title, sha: item.pr.headSha });
        return item;
      }
      return undefined;
    });
    gate = p.catch(() => {});
    return p;
  };
  const worker = async () => {
    for (let item = await claim(); item; item = await claim()) {
      const mode = item.target.repo.review.mode === "auto" ? "auto" : "inbox";
      const job = { repo: item.target.repo.id, number: item.pr.number, title: item.pr.title, kind: "review" as const };
      let outcome: PrOutcome;
      try {
        outcome = await reviewPullRequest({ ...d, agentSlots: slots, onEvent: (e) => d.onJobEvent?.(job, e) ?? d.onEvent?.(e) }, item.target, item.pr.number, mode);
      } catch (err) {
        // One pull request that can't be reviewed (a host hiccup, a comment it can't read) mustn't stop the rest.
        failed(item.target.repo.id, err);
        continue;
      }
      log({ type: "outcome", repo: item.target.repo.id, number: item.pr.number, outcome });
      if (outcome.kind === "harness") {
        stopped = true; // no reviewer available: no point starting the rest
        continue;
      }
      reviewed++;
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(d.config.schedule.parallelReviews, items.length)) }, worker));
  const waiting = Math.max(0, queue.length - reviewed - dropped);
  const checked = new Set([...active, ...repos.filter((r) => r.attend.mode !== "off")].map((r) => r.id));
  for (const id of offline) checked.delete(id);
  log({ type: "cycle", repos: checked.size, reviewed, waiting, ...(offline.size ? { offline: [...offline] } : {}) });
  return { reviewed, waiting };
}

/** Peak hours on weekdays get the short interval; nights and weekends the long one. */
export function nextInterval(config: Config, at = new Date()): number {
  const [from, to] = config.schedule.peakHours.split("-").map(Number) as [number, number];
  const day = at.getDay();
  const hour = at.getHours();
  const peak = day >= 1 && day <= 5 && (from <= to ? hour >= from && hour < to : hour >= from || hour < to);
  return peak ? config.schedule.interval : config.schedule.offHoursInterval;
}

export class LockedError extends Error {
  constructor(readonly pid: number) {
    super(`another crewreview is running (pid ${pid})`);
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** One daemon per machine: a pid file in the state folder, taken over when its process is gone. */
export async function acquireLock(stateDir: string): Promise<() => Promise<void>> {
  const file = join(stateDir, "daemon.pid");
  await mkdir(stateDir, { recursive: true });
  // Created only if absent, so two daemons starting at once can't both take it. A file left by a process
  // that's gone is removed and the take tried once more.
  for (let attempt = 0; ; attempt++) {
    try {
      await writeFile(file, String(process.pid), { flag: "wx" });
      break;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      let pid = 0;
      try {
        pid = Number(readFileSync(file, "utf8").trim());
      } catch {}
      if (pid === process.pid) break;
      if (pid && alive(pid)) throw new LockedError(pid);
      if (attempt > 0) throw new LockedError(pid);
      await rm(file, { force: true });
    }
  }
  return async () => {
    try {
      if (readFileSync(file, "utf8").trim() === String(process.pid)) await rm(file, { force: true });
    } catch {}
  };
}

/** Sleep that wakes up early when the signal aborts. */
export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}
