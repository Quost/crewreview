import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { resolveHarness, runConformance, type Harness, type HarnessEvent } from "@crewreview/harness";
import { acceptInvitations, createHost, githubUser, hostTransport, inviteCollaborator, repoRef, resolveAccountToken, resolveToken } from "@crewreview/hosts";
import { createTranslator, matchLocale, type Translator } from "@crewreview/i18n";
import { attendPullRequest, discardAttend, publishAttend, type AttendDeps, type AttendOutcome, type AttendPayload } from "./attend.ts";
import { previewLabels } from "./publish.ts";
import { AgentRuns, type AgentEvent, type AgentRun } from "./agent-events.ts";
import { type ResetScope, blobUrl, codeWindow, normalizeRepoPath, periodStart, summarizeFeedback, type CodeWindow, type FeedbackSummary, type FeedbackValue, type Finding, type ReviewEdits, type Trust, type Verdict } from "@crewreview/core";
import { cleanLabels, DEFAULT_PRESET, handsOff, profileDeltaFirst, profileVerifyScope, type LabelOverrides, type RequestSelf, type ReviewProfile, type SeverityStyle, normalizeTeam, seatChoices, stackParents, stackPlaces, TASK_SKILLS, type AttendItem, type CiState, type ReviewSummary, type SeatChoices, type SkipReason, type Skill, type StackPlace } from "@crewreview/core";
import { loadConfig, parseConfig, type Config } from "./config.ts";
import type { ConformanceStore } from "./conformance-store.ts";
import { hostAccess, resolveLink, type HostAccess } from "./access.ts";
import { checkAccount, saveAccountToken, type AccountProblem, type TokenSaved } from "./account.ts";
import { editConfig, editTeam, type EditableKey } from "./config-edit.ts";
import { AccountSignIn, type SignInState } from "./account-setup.ts";
import { keepAwake, type KeepAwake } from "./awake.ts";
import { JobControl } from "./cancel.ts";
import { connect, nextInterval, openInOrg, rulesFor, runCycle, sleep, type DaemonEvent } from "./daemon.ts";
import { decidePull, decisionInput } from "./decide.ts";
import { ReviewQueue, type ReviewQueueView } from "./queue.ts";
import { reviewable, signInOf } from "./harnesses.ts";
import { prepareLink } from "./link.ts";
import { configFile, type AppDirs } from "./paths.ts";
import { PullFactsCache } from "./pull-status.ts";
import { postReview, preparePost, type JobRef, type PrOutcome } from "./pr.ts";
import { git } from "./git.ts";
import { mirrorPath } from "./mirror.ts";
import { previewLink, type Preview } from "./preview.ts";
import { QuotaBook } from "./quota.ts";
import { saveToDownloads } from "./save-download.ts";
import { createTechReport, type TechReportOptions, type TechReportResult } from "./tech-report.ts";
import { builtinSkills } from "./skills.ts";
import { duplicateLens, exportLens, importLens, listLenses, MAX_USER_LENSES, previewImport, removeLens, saveLens, type LensInput, type LensStoreError } from "./lens-files.ts";
import { userLensDir } from "./lenses.ts";
import { applyReset, latestBackup, planReset, restoreBackup } from "./reset.ts";
import { readStats } from "./stats.ts";
import { SeatBook, seatSpec, type Role, type SeatSpec } from "./seats.ts";
import { approveTask, cancelTask, createTask, listTasks, loadTask, runTask, saveTask, type TaskDeps, type TaskEvent, type TaskRecord } from "./tasks.ts";

const ROLES: readonly Role[] = ["review", "verify", "attend", "plan", "build"];

export interface TeamView {
  roles: {
    role: Role;
    /** The seats it takes: its own in [roles], or another job's when it inherits them. */
    seats: string[];
    balance: "order" | "spread" | "cheapest";
    /** Whether [roles] names this job itself. */
    configured: boolean;
    /** The job whose seats this one takes when [roles] leaves it out; verify follows review. */
    inheritedFrom?: Role;
  }[];
  seats: (SeatSpec & {
    /** Declared in [seats]; otherwise a harness standing for itself. */
    named: boolean;
    runsToday: number;
    pausedUntil?: number;
    reason?: string;
    roles: Role[];
    working: { role: string; repo: string; number: number }[];
  })[];
  configPath?: string;
  /** A job uses "auto": the first installed harness that can do it. */
  auto: boolean;
  /** The harness ids a seat can be put on. */
  harnesses: string[];
  /** The models and efforts to suggest for a seat of each harness. */
  choices: Record<string, SeatChoices>;
}
import { findLinked, isOrg, loadRepos, newRepoEntry, RepoEntrySchema, reposFile, saveRepos, type LinkedRepo, type RepoEntry, type RepoTune, type ReviewMode } from "./repos.ts";
import type { ReviewEvent, ReviewReport } from "./review.ts";
import type { Store } from "./state.ts";

/** A GitHub login: letters, digits and single hyphens, never an option. */
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;

/** Milliseconds as the shortest way to write them in config.toml: 3m, 45s, 1h, 1500ms. */
export function durationText(ms: number): string {
  if (ms % 3_600_000 === 0) return `${ms / 3_600_000}h`;
  if (ms % 60_000 === 0) return `${ms / 60_000}m`;
  if (ms % 1000 === 0) return `${ms / 1000}s`;
  return `${ms}ms`;
}

/** One agent working right now, as the live board shows it. */
export interface LiveAgent {
  id: string;
  job: JobRef;
  role: string;
  harness: string;
  /** The seat it holds, when [roles] routes its job. */
  seat?: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "ok" | "failed";
  lastTool?: string;
  tools: number;
  detail?: string;
}

export interface LogEntry {
  at: number;
  event: DaemonEvent;
}

export type CrewEvent =
  | { type: "agents"; agents: LiveAgent[] }
  | { type: "log"; entry: LogEntry }
  | { type: "status"; status: CrewStatus }
  /** One step of a live agent run (a tool, a status line, its start or end); messages aren't pushed, ask for them. */
  | { type: "agent-event"; id: string; event: AgentEvent }
  | { type: "changed"; what: "inbox" | "repos" | "history" | "settings" | "harnesses" | "tasks" | "pulls" | "reviews" | "lenses" };

export interface CrewStatus {
  version: string;
  pid: number;
  startedAt: number;
  cycleRunning: boolean;
  lastCycleAt?: number;
  nextCycleAt?: number;
  inbox: number;
}

export interface CrewOptions {
  dirs: AppDirs;
  config: Config;
  version: string;
  ui: Translator;
  store: Store;
  conformance: ConformanceStore;
  registry: Map<string, Harness>;
  signing?: AttendDeps["signing"];
  configPath?: string;
  /** How to reach a repository's host; the default looks for a token on this machine. Tests give a fake one. */
  connect?: typeof connect;
  /** Checks for a newer release; returns its version, installs it when asked. Wired by the CLI. */
  updater?: { check(): Promise<string | undefined>; install(): Promise<void> };
}

const KEEP_FINISHED_MS = 60_000;
const LOG_SIZE = 200;
/** A file larger than this isn't read to show the lines around a finding. */
const MAX_CONTEXT_FILE = 2_000_000;

/** The running crew: the loop, what its agents are doing, and the actions the dashboard can take. */
/** A waiting item of a pull request, as the pull requests page shows it. */
export interface BlockedItemView {
  key: string;
  status: string;
  attempts: number;
  at: number;
  kind: AttendItem["kind"];
  path?: string;
  line?: number;
  author?: string;
  /** What the reviewer asked (or the conflict / CI), cut short. */
  text?: string;
  /** The agent's last word on it. */
  reason?: string;
}

export interface PullView {
  repo: string;
  repoUrl: string;
  mode: string;
  paused: boolean;
  error?: string;
  /** Stacks bottom first, so the page reads in the order they merge. */
  pulls: PullItemView[];
}

export interface PullStatusView {
  loading: boolean;
  /** Every request to the host failed the last time. */
  failed: boolean;
  /** Parts shown from an earlier read, because the last try for them failed. */
  stale: ("review" | "openThreads" | "ci")[];
  review?: ReviewSummary;
  ci?: { state: CiState; failing: string[] };
  openThreads?: number;
}

export interface PullItemView {
  number: number;
  title: string;
  url: string;
  headRef: string;
  baseRef: string;
  draft: boolean;
  conflicts: boolean;
  busy: boolean;
  /** Left alone by the crew: marked by you, or carrying a skip label. */
  handsOff?: "marked" | "label";
  /** The host's auto-merge is on; `byCrew`: the crew turned it on, so the crew may turn it off again. */
  autoMerge: { on: boolean; byCrew: boolean };
  /** When the host last saw activity on it (epoch ms), when it says. */
  updatedAt?: number;
  /**
   * Reviews, CI and open threads. Read from the host a few at a time and kept for a minute: `loading` until the
   * first read lands, and a part is absent when the host couldn't give it. Not read at all (`loading` stays
   * true) unless the caller asks for the status.
   */
  status: PullStatusView;
  /** Where it sits in its stack; absent when it stands on its own. */
  stack?: StackPlace;
  last?: { status: string; at: number; commit?: string };
  blocked: BlockedItemView[];
}

/** The review criteria a repository may set for itself, over the global review.* ones. */
type RepoCriteria = "ci" | "conflicts" | "trigger" | "askLabel";

/** Every setting the dashboard can change, as it would write it, for this config. */
export function settingValues(c: Config): Record<EditableKey, unknown> {
  const values: Record<EditableKey, unknown> = {
    "schedule.interval": durationText(c.schedule.interval),
    "schedule.offHoursInterval": durationText(c.schedule.offHoursInterval),
    "schedule.peakHours": c.schedule.peakHours,
    "schedule.maxReviewsPerCycle": c.schedule.maxReviewsPerCycle,
    "schedule.parallelReviews": c.schedule.parallelReviews,
    "schedule.keepAwake": c.schedule.keepAwake,
    "schedule.order": c.schedule.order,
    "limits.maxConcurrentAgents": c.limits.maxConcurrentAgents ?? null,
    "limits.agentTimeout": durationText(c.limits.agentTimeout),
    "limits.stallTimeout": durationText(c.limits.stallTimeout),
    "limits.fullTimeout": durationText(c.limits.fullTimeout),
    "limits.maxDiffLines": c.limits.maxDiffLines,
    "limits.dailyRuns": c.limits.dailyRuns ?? null,
    "review.settle": durationText(c.review.settle),
    "review.ciMaxWait": durationText(c.review.ciMaxWait),
    "review.maxFailures": c.review.maxFailures,
    "review.ci": c.review.ci,
    "review.conflicts": c.review.conflicts,
    "review.trigger": c.review.trigger,
    "review.askLabel": c.review.askLabel,
    "review.profile": c.review.profile,
    "review.goals.preset": c.review.goals?.preset ?? null,
    "review.goals.cost": c.review.goals?.cost ?? null,
    "review.goals.quality": c.review.goals?.quality ?? null,
    "review.goals.speed": c.review.goals?.speed ?? null,
    "review.lenses": c.review.lenses,
    "review.verifier": c.review.verifier,
    "review.verifierRaise": c.review.verifierRaise,
    // What the profile decides is shown as the value in effect, so it reads the same as the style's.
    "review.verifyScope": c.review.verifyScope ?? profileVerifyScope(c.review.profile),
    "review.deltaFirst": c.review.deltaFirst ?? profileDeltaFirst(c.review.profile),
    "review.context": c.review.context,
    "review.maxNits": c.review.maxNits,
    "review.maxMinors": c.review.maxMinors,
    "review.askUnconfirmed": c.review.askUnconfirmed,
    "review.threads.total": c.review.threads.total ?? null,
    "review.threads.major": c.review.threads.major ?? null,
    "review.threads.minor": c.review.threads.minor ?? null,
    "review.severityStyle": c.review.severityStyle,
    "review.requestSelf": c.review.requestSelf,
    "review.policy.allowApprove": c.review.policy.allowApprove,
    "review.policy.requireTrusted": c.review.policy.requireTrusted,
    "review.policy.requireVerifier": c.review.policy.requireVerifier,
    "review.policy.approveMaxChangedLines": c.review.policy.approveMaxChangedLines,
    "attend.validateTimeout": durationText(c.attend.validateTimeout),
    "task.maxTurns": c.task.maxTurns,
    "task.maxReviewRounds": c.task.maxReviewRounds,
    "updates.auto": c.updates.auto,
    "attend.quiet": durationText(c.attend.quiet),
    "attend.stackPatience": durationText(c.attend.stackPatience),
    "attend.maxPerCycle": c.attend.maxPerCycle,
    "harness.default": c.harness.default,
    "harness.verifier": c.harness.verifier ?? null,
    "harness.unproven": c.harness.unproven,
    "updates.check": c.updates.check,
    "stats.minutesPerReview": c.stats.minutesPerReview,
    "stats.minutesPerReply": c.stats.minutesPerReply,
    "stats.minutesPerFix": c.stats.minutesPerFix,
    "stats.minutesPerConflict": c.stats.minutesPerConflict,
    "git.name": c.git.name ?? null,
    "git.email": c.git.email ?? null,
    "git.signingKey": c.git.signingKey ?? null,
    "git.gpgFormat": c.git.gpgFormat ?? null,
    "git.sign": c.git.sign ?? null,
    "git.gpgProgram": c.git.gpgProgram ?? null,
  };
  return values;
}

export class CrewDaemon {
  readonly startedAt = Date.now();
  private agents = new Map<string, LiveAgent>();
  /** What each agent run did, step by step: the running ones and the last finished ones, in memory only. */
  private readonly runs = new AgentRuns();
  /** Holds the computer awake from the first agent of a cycle to its end (`schedule.keepAwake`). */
  private awake?: KeepAwake;
  private book?: QuotaBook;
  /** Paused harnesses and today's agent runs, shared with the CLI through a file. */
  get quota(): QuotaBook {
    return (this.book ??= QuotaBook.in(this.o.dirs.state));
  }

  private seatBook?: { config: Config; book: SeatBook };
  private readonly skipsSaid = new Map<string, string>();
  private readonly stackWaits = new Map<string, number>();
  /** The reviews and answers running, so one can be cancelled by itself. */
  readonly control = new JobControl();

  /** Hands out seats per job; a new one when the config changes, so it always follows the file. */
  get seats(): SeatBook {
    if (this.seatBook?.config !== this.o.config) this.seatBook = { config: this.o.config, book: new SeatBook(this.o.config, this.o.registry, this.o.conformance, this.quota) };
    return this.seatBook.book;
  }
  private log: LogEntry[] = [];
  private listeners = new Set<(e: CrewEvent) => void>();
  private cycleRunning = false;
  private lastCycleAt?: number;
  private nextCycleAt?: number;
  private wakeUp = new AbortController();
  /** `wake()` came while a cycle was running: the next one starts without sleeping. */
  private wakePending = false;
  private readonly queue = new ReviewQueue();

  constructor(readonly o: CrewOptions) {}

  subscribe(fn: (e: CrewEvent) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(e: CrewEvent): void {
    for (const fn of this.listeners) {
      try {
        fn(e);
      } catch {}
    }
  }

  status(): CrewStatus {
    return {
      version: this.o.version,
      pid: process.pid,
      startedAt: this.startedAt,
      cycleRunning: this.cycleRunning,
      lastCycleAt: this.lastCycleAt,
      nextCycleAt: this.nextCycleAt,
      inbox: this.o.store.inbox().length + this.o.store.attendInbox().length,
    };
  }

  liveAgents(): LiveAgent[] {
    const now = Date.now();
    for (const [k, a] of this.agents) if (a.endedAt && now - a.endedAt > KEEP_FINISHED_MS) this.agents.delete(k);
    return [...this.agents.values()].sort((a, b) => a.startedAt - b.startedAt);
  }

  recentLog(): LogEntry[] {
    return [...this.log];
  }

  /** Put something that happened outside the checks (the app linking the terminal's command) in the activity log. */
  note(event: DaemonEvent): void {
    this.record(event);
  }

  private record(event: DaemonEvent): void {
    const entry = { at: Date.now(), event };
    this.log.push(entry);
    if (this.log.length > LOG_SIZE) this.log.shift();
    this.emit({ type: "log", entry });
    if (event.type === "outcome" || event.type === "attend-outcome") {
      this.emit({ type: "changed", what: "inbox" });
      this.emit({ type: "changed", what: "history" });
    }
    if (event.type === "attend-outcome" || event.type === "attend-start") this.emit({ type: "changed", what: "pulls" });
    // What the review queue shows moves with these.
    if (event.type === "skip" || event.type === "start" || event.type === "outcome" || event.type === "cycle") this.emit({ type: "changed", what: "reviews" });
  }

  /** Turn pipeline events into the live board. */
  private onJobEvent(job: JobRef, e: ReviewEvent): void {
    const key = (role: string) => `${job.repo}#${job.task ?? job.number}:${role}`;
    const start = (role: string, harness: string, seat?: string) => {
      this.agents.set(key(role), { id: key(role), job, role, harness, ...(seat ? { seat } : {}), startedAt: Date.now(), status: "running", tools: 0 });
      this.runEvent(key(role), this.runs.start(key(role), role, harness));
      (this.awake ??= keepAwake({ enabled: this.o.config.schedule.keepAwake })).on();
    };
    const end = (role: string, ok: boolean, detail?: string) => {
      const a = this.agents.get(key(role));
      if (a) Object.assign(a, { status: ok ? "ok" : "failed", endedAt: Date.now(), detail });
      this.runEvent(key(role), this.runs.end(key(role), ok, detail));
    };
    if (e.type === "lens-start") {
      start(e.lens, e.harness, e.seat);
      this.emit({ type: "changed", what: "reviews" });
    }
    else if (e.type === "lens-done") end(e.agent ?? e.result.lens, e.result.status === "ok", e.result.status === "ok" ? `${e.result.findings.length}` : e.result.error);
    else if (e.type === "verifier-start") start("verifier", e.harness, e.seat);
    else if (e.type === "verifier-done") end("verifier", e.ok, e.ok ? `-${e.dropped}` : e.error);
    else if (e.type === "attendant-start") start("attendant", e.harness, e.seat);
    else if (e.type === "attendant-done") end("attendant", e.ok, e.error);
    else if (e.type === "agent") {
      this.runEvent(key(e.role), this.runs.event(key(e.role), e.event));
      const a = this.agents.get(key(e.role));
      if (a && (e.event as HarnessEvent).type === "tool") {
        a.tools++;
        a.lastTool = e.event.text.slice(0, 160);
      } else return; // text chunks don't change the board
    } else return;
    this.emit({ type: "agents", agents: this.liveAgents() });
  }

  private runEvent(id: string, event: AgentEvent | undefined): void {
    if (event) this.emit({ type: "agent-event", id, event });
  }

  /** What one agent run did, step by step: the one running under this id, or the latest that finished. */
  agentEvents(id: string): AgentRun | undefined {
    return this.runs.get(id);
  }

  private deps(signal?: AbortSignal): AttendDeps {
    const { dirs, config, store, conformance, registry, version, ui, signing } = this.o;
    return { dirs, config, store, conformance, registry, version, ui, signing, signal, quota: this.quota, seats: this.seats, skipsSaid: this.skipsSaid, stackWaits: this.stackWaits, control: this.control, onJobEvent: (job, e) => this.onJobEvent(job, e) };
  }

  /**
   * Stop the review or the answer running on one pull request: its agents are killed, its worktree goes, and the run
   * is recorded as cancelled, not failed. Returns how many jobs it stopped.
   */
  cancelJob(repo: string, number: number): number {
    const stopped = this.control.cancel(repo, number);
    if (stopped) {
      this.emit({ type: "agents", agents: this.liveAgents() });
      this.emit({ type: "changed", what: "reviews" });
    }
    return stopped;
  }

  /** Whether a job on this pull request has started publishing: cancelling it does nothing any more. */
  jobPublishing(repo: string, number: number): boolean {
    return this.control.publishing(repo, number);
  }

  /** Whether `repo` is a linked repository (one that has pull requests), as the dashboard names it. */
  async knowsRepo(repo: string): Promise<boolean> {
    return (await this.repos()).some((r) => r.id === repo && !isOrg(r)) || this.queue.repo(repo) !== undefined;
  }

  /**
   * Tell the crew to leave a pull request alone (or take it back): it isn't reviewed, answered or auto-merged until
   * you unmark it. Marking it also cancels whatever is running on it. Returns how many jobs that stopped.
   */
  setHandsOff(repo: string, number: number, on: boolean): number {
    this.o.store.setHandsOff(repo, number, on);
    const stopped = on ? this.cancelJob(repo, number) : 0;
    this.emit({ type: "changed", what: "pulls" });
    this.emit({ type: "changed", what: "reviews" });
    return stopped;
  }

  /** Run one cycle now (or right after the current one: a call during a cycle isn't lost). */
  wake(): void {
    if (this.cycleRunning) this.wakePending = true;
    this.wakeUp.abort();
  }

  async cycle(signal?: AbortSignal): Promise<void> {
    if (this.cycleRunning) return;
    this.cycleRunning = true;
    this.emit({ type: "status", status: this.status() });
    try {
      const repos = await loadRepos(reposFile(this.o.dirs));
      await this.reproveUpdated();
      await runCycle(this.deps(signal), repos, (e) => this.record(e));
    } catch (e) {
      this.record({ type: "repo-error", repo: "*", error: e instanceof Error ? e.message : String(e) });
    } finally {
      this.awake?.off();
      this.cycleRunning = false;
      this.lastCycleAt = Date.now();
      this.emit({ type: "status", status: this.status() });
    }
  }

  private lastUpdateCheck = 0;

  /** Once a day: tell about a new release, or install it (then the caller restarts). Returns true to restart. */
  private async maybeUpdate(): Promise<boolean> {
    const u = this.o.updater;
    if (!u || !this.o.config.updates.check || Date.now() - this.lastUpdateCheck < 24 * 3_600_000) return false;
    this.lastUpdateCheck = Date.now();
    try {
      const version = await u.check();
      if (!version) return false;
      if (!this.o.config.updates.auto) {
        this.record({ type: "update", version, installed: false });
        return false;
      }
      await u.install();
      this.record({ type: "update", version, installed: true });
      return true;
    } catch (e) {
      this.record({ type: "update", version: "?", installed: false, error: e instanceof Error ? e.message : String(e) });
      return false;
    }
  }

  // ---- crew mode tasks, carried forward in the background ----

  private tasksRunning = false;
  private tasksAgain = false;
  private loopSignal?: AbortSignal;

  /**
   * Take every task that can go on without you as far as it goes, one task at a time, in the background: reviews
   * don't wait for a task, and a task doesn't wait for the next cycle. Called after a cycle and on every change.
   */
  runTasks(): void {
    if (this.tasksRunning) {
      this.tasksAgain = true;
      return;
    }
    this.tasksRunning = true;
    void (async () => {
      try {
        do {
          this.tasksAgain = false;
          const now = Date.now();
          const ready = (await listTasks(this.o)).filter((t) => ["planning", "building", "reviewing", "opening"].includes(t.stage) && !(t.waitingUntil && t.waitingUntil > now));
          for (const t of ready.reverse()) {
            if (this.loopSignal?.aborted) return;
            await this.carryTask(t);
          }
        } while (this.tasksAgain && !this.loopSignal?.aborted);
      } catch (e) {
        this.record({ type: "repo-error", repo: "*", error: `tasks: ${e instanceof Error ? e.message : String(e)}` });
      } finally {
        this.tasksRunning = false;
      }
    })();
  }

  private async carryTask(t: TaskRecord): Promise<void> {
    const link = (await this.repos()).find((r) => r.id === t.repo);
    if (!link) return;
    const target = await connect(link, this.o.version);
    if ("error" in target) {
      this.record({ type: "repo-error", repo: link.id, error: "no-token", code: "no-token" });
      return;
    }
    const job: JobRef = { repo: t.repo, number: 0, title: t.text.split("\n")[0]!, kind: "task", task: t.id };
    const deps: TaskDeps = { ...this.deps(this.loopSignal), onTask: (e) => this.onTaskEvent(job, e) };
    await runTask(deps, target, t.id);
    this.emit({ type: "changed", what: "tasks" });
  }

  /** Task agents on the live board; milestones in the activity log. */
  private onTaskEvent(job: JobRef, e: TaskEvent): void {
    const role = (r: string, step?: string) => (r === "build" && step ? `build:${step}` : r);
    if (e.type === "agent-start") {
      if (e.role === "review") return; // the self-review's own lenses show up through the review events
      const id = `${job.repo}#${job.task}:${role(e.role, e.step)}`;
      this.agents.set(id, { id, job, role: role(e.role, e.step), harness: e.harness, ...(e.seat !== e.harness ? { seat: e.seat } : {}), startedAt: Date.now(), status: "running", tools: 0 });
      this.runEvent(id, this.runs.start(id, role(e.role, e.step), e.harness));
      (this.awake ??= keepAwake({ enabled: this.o.config.schedule.keepAwake })).on();
      this.emit({ type: "agents", agents: this.liveAgents() });
      return;
    }
    if (e.type === "agent-done") {
      for (const a of this.agents.values()) {
        if (a.job.task !== job.task || a.status !== "running" || !a.role.startsWith(e.role)) continue;
        Object.assign(a, { status: e.ok ? "ok" : "failed", endedAt: Date.now(), detail: e.error });
        this.runEvent(a.id, this.runs.end(a.id, e.ok, e.error));
      }
      this.emit({ type: "agents", agents: this.liveAgents() });
      return;
    }
    this.record({ type: "task", repo: job.repo, task: job.task!, title: job.title, event: e });
    this.emit({ type: "changed", what: "tasks" });
  }

  /** The skills catalog, and the ids a crew mode task uses. */
  async skills(): Promise<{ skills: Skill[]; tasks: string[] }> {
    return { skills: builtinSkills((await listLenses(userLensDir(this.o.dirs))).lenses), tasks: [...TASK_SKILLS] };
  }

  // ---- lenses: the ones that come with Crewreview and the person's own (<config>/lenses) ----

  /** Every lens in use, which of them the review runs, and the files that couldn't be read. */
  async lenses() {
    const { lenses, skipped } = await listLenses(userLensDir(this.o.dirs));
    return { lenses, skipped, enabled: this.o.config.review.lenses, max: MAX_USER_LENSES, dir: userLensDir(this.o.dirs) };
  }

  /** Keeps a lens (or the person's version of a built-in one) and tells the pages. */
  async saveLens(input: LensInput) {
    const r = await saveLens(userLensDir(this.o.dirs), input);
    if (!("error" in r)) this.emit({ type: "changed", what: "lenses" });
    return r;
  }

  /** What an uploaded file would become; `confirm` writes it. */
  async importLens(input: { text: string; fileName?: string; id?: string; confirm?: boolean }): Promise<Awaited<ReturnType<typeof previewImport>> | Awaited<ReturnType<typeof importLens>>> {
    const dir = userLensDir(this.o.dirs);
    const opts = { ...(input.fileName ? { fileName: input.fileName } : {}), ...(input.id ? { id: input.id } : {}) };
    if (!input.confirm) return previewImport(dir, input.text, opts);
    const r = await importLens(dir, input.text, opts);
    if (!("error" in r)) this.emit({ type: "changed", what: "lenses" });
    return r;
  }

  /** Removes a lens of the person's, or their version of a built-in one. */
  async removeLens(id: string): Promise<{ removed: true; builtin: boolean } | { error: LensStoreError }> {
    const r = await removeLens(userLensDir(this.o.dirs), id);
    if (!("error" in r)) this.emit({ type: "changed", what: "lenses" });
    return r;
  }

  exportLens(id: string) {
    return exportLens(userLensDir(this.o.dirs), id);
  }

  async duplicateLens(from: string, to: string, title?: string) {
    const r = await duplicateLens(userLensDir(this.o.dirs), from, to, title);
    if (!("error" in r)) this.emit({ type: "changed", what: "lenses" });
    return r;
  }

  /** What a reset would change, without changing it (the dialog shows this first). */
  async resetPlan(scope: ResetScope) {
    return planReset(this.o.dirs, scope, settingValues(this.o.config), settingValues(parseConfig({})));
  }

  /** Back to the recommended setup: a copy goes to backups/ first, then the settings and lens files are put back. */
  async reset(scope: ResetScope) {
    const plan = await this.resetPlan(scope);
    const r = await applyReset(this.o.dirs, plan, this.o.configPath ?? configFile(this.o.dirs));
    if ("error" in r) return r;
    if (r.config) this.o.config = r.config;
    if (r.changes) {
      this.emit({ type: "changed", what: "settings" });
      this.emit({ type: "changed", what: "lenses" });
      this.emit({ type: "status", status: this.status() });
    }
    return { backup: r.backup, changes: plan.changes };
  }

  /** Puts the newest backup back (today's setup is backed up first). */
  async undoReset() {
    const last = await latestBackup(this.o.dirs);
    if (!last) return { error: "no-backup" as const };
    const r = await restoreBackup(this.o.dirs, last, this.o.configPath ?? configFile(this.o.dirs));
    if ("error" in r) return r;
    this.o.config = (await loadConfig(this.o.configPath ?? configFile(this.o.dirs))).config;
    this.emit({ type: "changed", what: "settings" });
    this.emit({ type: "changed", what: "lenses" });
    this.emit({ type: "status", status: this.status() });
    return { restored: last };
  }

  /** The newest backup a reset left, if any. */
  async lastBackup() {
    return { backup: (await latestBackup(this.o.dirs)) ?? null };
  }

  async tasks(): Promise<TaskRecord[]> {
    return listTasks(this.o);
  }

  async task(id: string): Promise<TaskRecord | undefined> {
    return loadTask(this.o, id);
  }

  /** A new task on a linked repository; the crew starts planning it right away. */
  async newTask(repoId: string, text: string, opts: { mode?: "inbox" | "auto"; base?: string; as?: "you" | "crew" }): Promise<TaskRecord | { error: "not-found" | "org" | "no-token" | "empty" }> {
    if (!text.trim()) return { error: "empty" };
    const link = (await this.repos()).find((r) => r.id === repoId);
    if (!link) return { error: "not-found" };
    if (isOrg(link)) return { error: "org" };
    const target = await connect(link, this.o.version);
    if ("error" in target) return { error: "no-token" };
    const rec = await createTask(this.deps(this.loopSignal), target, text, opts);
    this.emit({ type: "changed", what: "tasks" });
    this.runTasks();
    return rec;
  }

  async taskAction(id: string, action: "approve" | "cancel" | "run"): Promise<TaskRecord | undefined> {
    const d = this.deps(this.loopSignal);
    const rec = action === "approve" ? await approveTask(d, id) : action === "cancel" ? await cancelTask(d, id) : await loadTask(d, id);
    if (rec && action === "run" && rec.waitingUntil) await saveTask(d, { ...rec, waitingUntil: undefined });
    this.emit({ type: "changed", what: "tasks" });
    if (rec && action !== "cancel") this.runTasks();
    return rec;
  }

  /** Cycle, sleep, repeat until the signal aborts. `wake()` cuts the sleep short. Resolves "restart" after an update. */
  async loop(signal: AbortSignal): Promise<"stopped" | "restart"> {
    this.loopSignal = signal;
    this.runTasks();
    while (!signal.aborted) {
      await this.cycle(signal);
      this.runTasks();
      if (signal.aborted) break;
      if (await this.maybeUpdate()) return "restart";
      if (this.wakePending) {
        this.wakePending = false;
        continue;
      }
      const wait = nextInterval(this.o.config);
      this.nextCycleAt = Date.now() + wait;
      this.emit({ type: "status", status: this.status() });
      this.wakeUp = new AbortController();
      await sleep(wait, AbortSignal.any([signal, this.wakeUp.signal]));
      this.nextCycleAt = undefined;
    }
    return "stopped";
  }

  // ---- actions for the dashboard ----

  async repos(): Promise<LinkedRepo[]> {
    return loadRepos(reposFile(this.o.dirs));
  }

  async updateRepo(
    id: string,
    patch: { tune?: RepoTune; review?: Partial<Pick<RepoEntry["review"], "mode" | "authors" | "reviewDrafts" | "reviewBots" | "baseBranches">> & { account?: string | null; allowApprove?: boolean | null; profile?: ReviewProfile | null; severityStyle?: SeverityStyle | null; labels?: LabelOverrides | null; requestSelf?: RequestSelf | null } & { [K in RepoCriteria]?: RepoEntry["review"][K] | null }; attend?: Partial<Pick<RepoEntry["attend"], "mode" | "authors" | "fromCrew" | "conflicts" | "ci" | "protectedFiles" | "decide" | "autonomy" | "reReview" | "reReviewWho">> & { autoMerge?: RepoEntry["attend"]["autoMerge"] | null }; paused?: boolean },
  ): Promise<LinkedRepo | undefined> {
    const repos = await this.repos();
    const idx = repos.findIndex((r) => r.id === id);
    if (idx === -1) return undefined;
    const entries = repos.map(({ ref: _ref, ...e }) => e);
    const e = entries[idx]!;
    const { account, allowApprove, profile, severityStyle, labels, requestSelf, ci, conflicts, trigger, askLabel, ...rest } = patch.review ?? {};
    const review = { ...e.review, ...rest };
    // The review criteria: a value for this repository, null to follow the setting for all of them (review.*).
    const criteria = { ci, conflicts, trigger, askLabel };
    for (const k of ["ci", "conflicts", "trigger", "askLabel"] as const) {
      if (criteria[k] === null) delete review[k];
      else if (criteria[k] !== undefined) (review as Record<string, unknown>)[k] = criteria[k];
    }
    if (account === null) delete review.account;
    else if (account !== undefined) review.account = account;
    // null: back to the setting for every repository (review.policy.allowApprove).
    if (allowApprove === null) delete review.allowApprove;
    else if (allowApprove !== undefined) review.allowApprove = allowApprove;
    // null: back to the profile in the settings (review.profile).
    if (profile === null) delete review.profile;
    else if (profile !== undefined) review.profile = profile;
    // Goals and knobs: a value for this repository, null back to the global ones.
    for (const [k, v] of Object.entries(patch.tune ?? {})) {
      if (v === null) delete (review as Record<string, unknown>)[k];
      else if (v !== undefined) (review as Record<string, unknown>)[k] = v;
    }
    // null: back to the settings for every repository (review.severityStyle, review.labels, review.requestSelf).
    if (severityStyle === null) delete review.severityStyle;
    else if (severityStyle !== undefined) review.severityStyle = severityStyle;
    if (requestSelf === null) delete review.requestSelf;
    else if (requestSelf !== undefined) review.requestSelf = requestSelf;
    if (labels === null) delete review.labels;
    else if (labels !== undefined) {
      const clean = cleanLabels(labels);
      if (Object.keys(clean).length) review.labels = clean;
      else delete review.labels;
    }
    const paused = patch.paused === undefined ? e.paused : patch.paused || undefined;
    const { autoMerge, ...attendRest } = patch.attend ?? {};
    const attend = { ...e.attend, ...attendRest };
    // null: back to the setting for every repository (attend.autoMerge).
    if (autoMerge === null) delete attend.autoMerge;
    else if (autoMerge !== undefined) attend.autoMerge = autoMerge;
    const merged = newRepoEntry(repos[idx]!.ref, { ...e, paused, review, attend });
    entries[idx] = merged;
    await saveRepos(reposFile(this.o.dirs), entries);
    this.emit({ type: "changed", what: "repos" });
    // Resumed: look at it now.
    if (e.paused && !paused) this.wake();
    return { ...merged, ref: repos[idx]!.ref };
  }

  /** Link a repository, or a whole organization or group. */
  async addRepo(url: string, mode: ReviewMode = "inbox"): Promise<{ repo: LinkedRepo; user: string; openRepos?: number } | { error: "url" | "exists" | "no-token" | "host"; message?: string }> {
    const repos = await this.repos();
    const p = await prepareLink(url, repos, { version: this.o.version, overrides: { review: { mode } } });
    if ("error" in p) return { error: p.error, message: p.message };
    await saveRepos(reposFile(this.o.dirs), [...repos.map(({ ref: _r, ...x }) => x), p.entry]);
    this.emit({ type: "changed", what: "repos" });
    // Look at it now: someone who just linked a repository shouldn't wait for the next cycle to see anything.
    this.wake();
    return { repo: { ...p.entry, ref: p.ref }, user: p.user, openRepos: p.openRepos };
  }

  // ---- settings the dashboard changes (config.toml) and the desktop app's own (open at login) ----

  /** Set by `run --desktop`: what the app said about itself, and how to ask it for a change. */
  desktop?: { autostart?: boolean; request: (msg: Record<string, unknown>) => void };

  /** The app told the crew something about itself (over stdin). */
  desktopSays(msg: { autostart?: unknown }): void {
    if (!this.desktop || typeof msg.autostart !== "boolean") return;
    this.desktop.autostart = msg.autostart;
    this.emit({ type: "changed", what: "settings" });
  }

  /** Every setting the dashboard can change, as it would write it, and the app's own when it runs inside it. */
  settings() {
    const c = this.o.config;
    const values = settingValues(c);
    return { values, labels: c.review.labels, harnesses: ["auto", ...this.o.registry.keys()], configPath: this.o.configPath, desktop: this.desktop ? { autostart: this.desktop.autostart ?? null } : null };
  }

  /**
   * What "Reset to recommended defaults" fills in: the schema's own defaults (an empty config, a freshly linked
   * repository), so the dashboard never keeps a copy of them. `style` is the review style a reset picks.
   */
  defaults() {
    const c = parseConfig({});
    const r = RepoEntrySchema.parse({ id: "defaults", url: "defaults" });
    return {
      values: settingValues(c),
      labels: c.review.labels,
      style: { preset: DEFAULT_PRESET },
      repo: {
        review: { mode: r.review.mode, authors: r.review.authors, reviewDrafts: r.review.reviewDrafts, reviewBots: r.review.reviewBots, baseBranches: r.review.baseBranches },
        attend: {
          mode: r.attend.mode,
          fromCrew: r.attend.fromCrew,
          conflicts: r.attend.conflicts,
          ci: r.attend.ci,
          protectedFiles: r.attend.protectedFiles,
          decide: r.attend.decide,
          autonomy: r.attend.autonomy,
          reReview: r.attend.reReview,
          reReviewWho: r.attend.reReviewWho,
        },
      },
    };
  }

  /** How a finding and the summary count read with the settings being edited (not saved yet), in the comment language. */
  previewLabels(input: { style: SeverityStyle; labels: LabelOverrides; repo?: string; language?: string }) {
    const code = input.language ?? this.o.config.review.commentLanguage ?? this.o.ui.locale;
    const t = createTranslator(matchLocale(code) ?? "en");
    return previewLabels(t, { severityStyle: input.style, labels: cleanLabels(input.labels), maxNits: Number.POSITIVE_INFINITY });
  }

  /**
   * Change settings: config.toml line by line, then the crew uses them at once (the next check, the next agent).
   * `autostart` goes to the desktop app, which answers with its new state.
   */
  async updateSettings(patch: { values?: Record<string, unknown>; autostart?: unknown }): Promise<{ ok: true } | { error: string; key?: string }> {
    if (patch.autostart !== undefined) {
      if (typeof patch.autostart !== "boolean") return { error: "autostart: on or off", key: "autostart" };
      if (!this.desktop) return { error: "not-desktop", key: "autostart" };
      this.desktop.request({ autostart: patch.autostart });
    }
    if (patch.values && Object.keys(patch.values).length) {
      const r = await editConfig(this.o.configPath ?? configFile(this.o.dirs), patch.values);
      if ("error" in r) return r;
      this.o.config = r.config;
      this.emit({ type: "changed", what: "settings" });
      this.emit({ type: "status", status: this.status() });
    }
    return { ok: true };
  }

  /**
   * The crew as a team: each job, the seats that do it and how they share it, and each seat's day (runs, pause, what
   * it's doing now). Without [roles], a job shows the harnesses it uses as before (configured: false).
   */
  team(): TeamView {
    const c = this.o.config;
    const st = this.quota.status();
    const legacy: Record<Role, string[]> = {
      review: [c.harness.default, ...(c.harness.fallback ?? [])],
      verify: [c.harness.verifier ?? c.harness.default],
      attend: [c.harness.default, ...(c.harness.fallback ?? [])],
      plan: [c.harness.default, ...(c.harness.fallback ?? [])],
      build: [c.harness.default, ...(c.harness.fallback ?? [])],
    };
    const roles = ROLES.map((role) => {
      // Only what [roles] names is this job's own: verify takes review's seats, but that is a hint, not a setting.
      const own = c.roles[role];
      const inherited = own ? undefined : role === "verify" ? c.roles.review : undefined;
      const effective = own ?? inherited;
      return {
        role,
        seats: effective ? [...effective.seats] : legacy[role],
        balance: effective?.balance ?? ("order" as const),
        configured: !!own,
        ...(inherited ? { inheritedFrom: "review" as const } : {}),
      };
    });
    const ids = [...new Set([...Object.keys(c.seats), ...roles.flatMap((r) => r.seats)])].filter((id) => id !== "auto");
    const live = this.liveAgents().filter((a) => a.status === "running");
    const seats = ids.map((id) => {
      const spec = seatSpec(c, id);
      const paused = st.seatsPaused.find((p) => p.seat === id) ?? (c.seats[id] ? undefined : st.paused.map((p) => ({ ...p, seat: p.harness })).find((p) => p.harness === id));
      return {
        ...spec,
        named: !!c.seats[id],
        runsToday: st.seatRuns[id] ?? (c.seats[id] ? 0 : (st.runs[id] ?? 0)),
        ...(paused ? { pausedUntil: paused.until, reason: paused.reason } : {}),
        roles: roles.filter((r) => r.seats.includes(id)).map((r) => r.role),
        working: live.filter((a) => (a.seat ?? a.harness) === id).map((a) => ({ role: a.role, repo: a.job.repo, number: a.job.number })),
      };
    });
    const harnesses = [...this.o.registry.keys()];
    const choices = Object.fromEntries(harnesses.map((id) => [id, seatChoices(id)]));
    return { roles, seats, configPath: this.o.configPath, auto: roles.some((r) => r.seats.includes("auto")), harnesses, choices };
  }

  /**
   * The team the dashboard saved: its seats and the seats each job takes, written to config.toml and used from the next
   * agent on. The page sends the whole team, so removing a seat or leaving a job out is the change.
   */
  async updateTeam(draft: unknown): Promise<{ team: TeamView } | { error: string; field?: string }> {
    const n = normalizeTeam(draft, { harnesses: [...this.o.registry.keys()] });
    if ("error" in n) return n;
    const r = await editTeam(this.o.configPath ?? configFile(this.o.dirs), n.team);
    if ("error" in r) return r;
    this.o.config = r.config;
    this.emit({ type: "changed", what: "settings" });
    return { team: this.team() };
  }

  /** Whether an account can post a repository's reviews, and who it is. */
  async checkAccount(id: string, account: string): Promise<{ user: string } | AccountProblem | undefined> {
    const link = (await this.repos()).find((r) => r.id === id);
    return link ? checkAccount(link.ref, account, this.o.version) : undefined;
  }

  // ---- a second account to post reviews as (the guided setup in the dashboard) ----

  private signIn?: AccountSignIn;

  /** The GitHub repositories these ids name, all on one host. */
  private async githubLinks(ids: readonly string[]): Promise<LinkedRepo[]> {
    const links = (await this.repos()).filter((r) => ids.includes(r.id) && r.ref.kind === "github" && r.scope !== "org");
    const host = links[0]?.ref.host;
    return links.filter((r) => r.ref.host === host);
  }

  /** A transport with your own token for a GitHub host. */
  private async yourTransport(host: string) {
    const ref = repoRef("github", host, "crewreview");
    const tk = await resolveToken(ref);
    return tk ? { ref, t: hostTransport(ref, tk.token, `crewreview/${this.o.version}`) } : undefined;
  }

  /** Whether a GitHub login exists. */
  async accountUser(login: string, host = "github.com"): Promise<{ login: string; type: string } | { error: "no-token" | "not-found" | "bad-name" | "same-account"; name?: string }> {
    if (!LOGIN.test(login)) return { error: "bad-name" };
    const you = await this.yourTransport(host);
    if (!you) return { error: "no-token" };
    const user = await githubUser(you.t, login);
    if (!user) return { error: "not-found" };
    // Your own account still couldn't approve your pull requests: say so now, not at the last step.
    const me = await createHost(you.ref, you.t).whoami().catch(() => undefined);
    return me?.toLowerCase() === user.login.toLowerCase() ? { error: "same-account", name: user.login } : user;
  }

  /** Invite the account to these repositories with write access, with your token. */
  async accountInvite(login: string, ids: readonly string[]): Promise<{ id: string; result?: "invited" | "already"; error?: string }[]> {
    if (!LOGIN.test(login)) return [];
    const links = await this.githubLinks(ids);
    const you = links[0] && (await this.yourTransport(links[0].ref.host));
    return Promise.all(
      links.map(async (r) => {
        if (!you) return { id: r.id, error: "no-token" };
        try {
          return { id: r.id, result: await inviteCollaborator(you.t, r.ref.slug, login) };
        } catch (e) {
          return { id: r.id, error: e instanceof Error ? e.message : String(e) };
        }
      }),
    );
  }

  /** Sign the account in to gh: returns the one-time code to show, then `signInStatus` follows it. */
  async accountSignIn(login: string, host = "github.com"): Promise<SignInState> {
    if (!LOGIN.test(login)) return { state: "failed", login, error: "failed", detail: "not a login" };
    const ref = repoRef("github", host, "crewreview");
    this.signIn?.cancel();
    this.signIn = new AccountSignIn(ref, { whoami: (token) => createHost(ref, hostTransport(ref, token, `crewreview/${this.o.version}`)).whoami() });
    return this.signIn.start(login);
  }

  signInStatus(): SignInState {
    return this.signIn?.status() ?? { state: "idle" };
  }

  cancelSignIn(): void {
    this.signIn?.cancel();
  }

  /** With the account's own token (from gh): accept its invitations to these repositories. */
  async accountAccept(login: string, ids: readonly string[]): Promise<{ accepted: string[] } | AccountProblem | { error: "none" }> {
    const links = await this.githubLinks(ids);
    if (!links[0]) return { error: "none" };
    const tk = await resolveAccountToken(links[0].ref, login);
    if ("error" in tk) return tk;
    try {
      return { accepted: await acceptInvitations(hostTransport(links[0].ref, tk.token, `crewreview/${this.o.version}`), links.map((r) => r.ref.slug)) };
    } catch (e) {
      return { error: "host", name: login, message: (e instanceof Error ? e.message : String(e)).slice(0, 200) };
    }
  }

  /**
   * A token pasted for a second account (a GitLab group or project access token, a bot's GitHub token): checked, kept
   * in the system keychain, and used for the chosen links on one host that it can reach.
   */
  async accountToken(ids: readonly string[], token: string, reviewOwn = false): Promise<(TokenSaved & { applied: string[] }) | AccountProblem | { error: "keychain" | "none"; message?: string }> {
    const chosen = (await this.repos()).filter((r) => ids.includes(r.id));
    const first = chosen[0]?.ref;
    const links = chosen.filter((r) => r.ref.kind === first?.kind && r.ref.host.toLowerCase() === first?.host.toLowerCase());
    const saved = await saveAccountToken(links, token, { version: this.o.version });
    if ("error" in saved) return saved;
    const applied: string[] = [];
    for (const w of saved.reach) {
      if (w.permission === "none" || w.permission === "error") continue;
      const link = links.find((l) => l.id === w.id)!;
      const authors = reviewOwn && link.review.authors === "others" ? { authors: "all" as const } : {};
      if (await this.updateRepo(w.id, { review: { account: saved.account, ...authors } })) applied.push(w.id);
    }
    return { ...saved, applied };
  }

  /** What the crew would do with a link right now, without doing it. */
  /** What the crew does with each open pull request of the repositories it reviews, in the order reviews start. */
  async reviewQueue(): Promise<ReviewQueueView> {
    const d = this.deps();
    return this.queue.view(d, await this.repos(), {
      connectTo: (r) => (this.o.connect ?? connect)(r, this.o.version),
      listOrg: (org) => openInOrg(org, this.o.version),
      reviewing: (repo, number) => this.control.running(repo, number) && !this.o.store.attending(repo, number),
    });
  }

  /**
   * Review a pull request now: it skips the waits that are only patience (a head still settling, CI running, nobody
   * asked yet, too many failed tries) and goes first. A closed or draft one, a red CI, a conflict, or what you told
   * the crew to leave alone, still stops it. The daemon starts it right away.
   */
  async reviewNow(repoId: string, number: number): Promise<{ ok: true } | { error: "not-found" | "off" | "paused" | "busy" | "no-token" | "host" } | { error: "refused"; reason: SkipReason }> {
    let repo = (await this.repos()).find((r) => r.id === repoId && !isOrg(r)) ?? this.queue.repo(repoId);
    if (!repo) {
      // A repository of an organization: found by the queue.
      await this.reviewQueue().catch(() => undefined);
      repo = this.queue.repo(repoId);
    }
    if (!repo) return { error: "not-found" };
    if (repo.review.mode === "off") return { error: "off" };
    if (repo.paused) return { error: "paused" };
    if (this.control.running(repoId, number)) return { error: "busy" };
    const target = await (this.o.connect ?? connect)(repo, this.o.version);
    if ("error" in target) return { error: "no-token" };
    const now = Date.now();
    try {
      const pr = await target.host.getPullRequest(number);
      const me = await target.host.whoami();
      const firstSeen = this.o.store.seenAt(repo.id, number, pr.headSha) ?? Math.min(now, Date.parse(pr.updatedAt) || now);
      const input = { ...decisionInput(this.o.store, repo, pr, { me, rules: rulesFor(repo, this.o.config), firstSeenAt: firstSeen, now }), reviewNow: true };
      const { decision } = await decidePull(input, async () => (await target.host.getChecks(pr)).state);
      if (!decision.eligible) return { error: "refused", reason: decision.reason };
      this.o.store.firstSeen(repo.id, number, pr.headSha, firstSeen);
      this.o.store.setReviewNow(repo.id, number, pr.headSha);
    } catch {
      return { error: "host" };
    }
    this.emit({ type: "changed", what: "reviews" });
    this.wake();
    return { ok: true };
  }

  async previewRepo(id: string): Promise<Preview | undefined> {
    const link = (await this.repos()).find((r) => r.id === id);
    return link ? previewLink(this.deps(), link) : undefined;
  }

  /** The same, for an address that may not be linked yet: what linking it would start. */
  async previewUrl(url: string): Promise<Preview | { error: "url"; message: string }> {
    const link = await resolveLink(url, await this.repos(), this.o.version);
    return "error" in link ? link : previewLink(this.deps(), link);
  }

  /** Whether this machine can reach GitHub, GitLab and the linked hosts, and as whom. */
  async hosts(): Promise<HostAccess[]> {
    return hostAccess(await this.repos(), { version: this.o.version });
  }

  async removeRepo(id: string): Promise<boolean> {
    const repos = await this.repos();
    if (!repos.some((r) => r.id === id)) return false;
    await saveRepos(reposFile(this.o.dirs), repos.filter((r) => r.id !== id).map(({ ref: _r, ...x }) => x));
    this.emit({ type: "changed", what: "repos" });
    return true;
  }

  inbox() {
    const rows = this.o.store.inbox();
    const feedback = this.o.store.feedbackOf(rows.map((r) => r.id));
    const reviews = rows.map((r) => ({ id: `r${r.id}`, kind: "review" as const, repo: r.repo, number: r.number, title: r.title, url: r.url, createdAt: r.createdAt, event: r.event, findings: r.findings, feedback: feedback.get(r.id) ?? {} }));
    const fixes = this.o.store.attendInbox().map((f) => {
      const p = f.payload ? (JSON.parse(f.payload) as AttendPayload) : undefined;
      return {
        id: `f${f.id}`,
        kind: "fix" as const,
        repo: f.repo,
        number: f.number,
        title: f.title,
        url: f.url,
        createdAt: f.createdAt,
        fixed: p?.decisions.filter((x) => x.action === "fixed").length ?? 0,
        replies: p?.decisions.filter((x) => x.action !== "needs-human" && x.reply).length ?? 0,
        forced: p?.forcedInbox,
      };
    });
    return [...reviews, ...fixes].sort((a, b) => a.createdAt - b.createdAt);
  }

  async inboxItem(id: string): Promise<{ kind: "review"; row: unknown; report: ReviewReport; feedback: Record<string, FeedbackValue> } | { kind: "fix"; row: unknown; payload: AttendPayload; diff: string } | undefined> {
    const n = Number(id.slice(1));
    if (id.startsWith("r")) {
      const row = this.o.store.get(n);
      if (!row?.jobDir) return undefined;
      return { kind: "review", row, report: JSON.parse(await readFile(join(row.jobDir, "report.json"), "utf8")), feedback: this.o.store.feedbackOf([n]).get(n) ?? {} };
    }
    if (id.startsWith("f")) {
      const row = this.o.store.getAttend(n);
      if (!row?.payload) return undefined;
      const diff = row.jobDir ? await readFile(join(row.jobDir, "diff.patch"), "utf8").catch(() => "") : "";
      return { kind: "fix", row, payload: JSON.parse(row.payload), diff };
    }
    return undefined;
  }

  /**
   * Post a waiting review, or publish a waiting fix. `edits` (reviews only): findings to drop, reword or re-rate first;
   * the verdict is decided again from what's left. An edit naming a finding the review doesn't have is refused.
   */
  async approve(id: string, edits?: ReviewEdits): Promise<PrOutcome | AttendOutcome | { kind: "missing" } | { kind: "no-token" } | { kind: "invalid"; error: "edits-on-fix" | "unknown-finding"; ids?: string[] }> {
    const n = Number(id.slice(1));
    const row = id.startsWith("r") ? this.o.store.get(n) : this.o.store.getAttend(n);
    if (!row || row.status !== "pending") return { kind: "missing" };
    if (edits && !id.startsWith("r")) return { kind: "invalid", error: "edits-on-fix" };
    const repo = findLinked(await this.repos(), row.repo, row.url);
    if (!repo) return { kind: "missing" };
    if (edits && row.jobDir) {
      // Checked before anything is taken or sent: a stale page can't post something other than what it showed.
      const report = JSON.parse(await readFile(join(row.jobDir, "report.json"), "utf8")) as ReviewReport;
      const prepared = await preparePost(this.o, repo, report, edits);
      if ("error" in prepared) return { kind: "invalid", error: prepared.error, ids: prepared.ids };
    }
    const target = await (this.o.connect ?? connect)(repo, this.o.version);
    if ("error" in target) return { kind: "no-token" };
    const result = id.startsWith("r") ? await postReview(this.deps(), target, n, edits) : await publishAttend(this.deps(), target, n);
    this.emit({ type: "changed", what: "inbox" });
    this.emit({ type: "changed", what: "history" });
    this.emit({ type: "status", status: this.status() });
    return result;
  }

  /** A review in the inbox or the history with its report and the repository it belongs to; undefined when any is gone. */
  private async reviewOf(id: string): Promise<{ row: NonNullable<ReturnType<Store["get"]>> & { jobDir: string }; report: ReviewReport; repo?: LinkedRepo } | undefined> {
    if (!/^r\d+$/.test(id)) return undefined;
    const row = this.o.store.get(Number(id.slice(1)));
    if (!row?.jobDir) return undefined;
    const report = await readFile(join(row.jobDir, "report.json"), "utf8").then((t) => JSON.parse(t) as ReviewReport, () => undefined);
    if (!report) return undefined;
    return { row: row as typeof row & { jobDir: string }, report, repo: findLinked(await this.repos(), row.repo, row.url) };
  }

  /**
   * Exactly what approving a review would post, with the edits applied: the summary, each inline comment, and the
   * verdict core decides. Rendered by the same code as the real post; nothing is sent to the host. The host can still
   * turn an approval or a change request into a comment (GitHub does on your own pull request).
   */
  async previewPost(id: string, edits?: ReviewEdits): Promise<
    | { event: Verdict["event"]; verdict: Verdict; trust?: Trust; headSha: string; body: string; comments: { path: string; line: number; body: string; oldPath?: string; oldLine?: number }[]; outside: { id: string; path: string; line: number }[]; findings: Finding[]; repeated: Finding[] }
    | { error: "not-found" }
    | { error: "unknown-finding"; ids: string[] }
  > {
    const r = await this.reviewOf(id);
    if (!r?.repo) return { error: "not-found" };
    const prepared = await preparePost(this.o, r.repo, r.report, edits);
    if ("error" in prepared) return prepared;
    const { rendered, report } = prepared;
    return {
      event: rendered.event,
      verdict: report.verdict,
      ...(report.trust ? { trust: report.trust } : {}),
      headSha: rendered.headSha,
      body: rendered.body,
      comments: rendered.comments,
      outside: rendered.outside.map((f) => ({ id: f.id, path: f.path, line: f.line })),
      findings: report.findings,
      repeated: report.repeated ?? [],
    };
  }

  /**
   * The code around a finding at the commit the review read, from the crew's own mirror of the repository, and a
   * link to that line on the host. `context` is null when the mirror, the commit or the file isn't there (or the
   * file is binary or too large); the path is checked before git sees it, so it can't leave the repository.
   */
  async findingContext(id: string, findingId: string, radius: number): Promise<{ path: string; line: number; sha: string; url: string | null; context: CodeWindow | null } | undefined> {
    const r = await this.reviewOf(id);
    const f = r && [...r.report.findings, ...(r.report.repeated ?? [])].find((x) => x.id === findingId);
    if (!r || !f) return undefined;
    const sha = r.report.target.headSha;
    const path = normalizeRepoPath(f.path);
    const url = r.repo && path ? blobUrl(r.repo.ref.kind, r.repo.ref.webUrl, sha, path, f.line) : null;
    const base = { path: path ?? f.path, line: f.line, sha, url };
    if (!r.repo || !path || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(sha)) return { ...base, context: null };
    const mirror = mirrorPath(this.o.dirs.data, r.repo.ref);
    if (!existsSync(join(mirror, "HEAD"))) return { ...base, context: null };
    const size = await git(["cat-file", "-s", `${sha}:${path}`], mirror);
    if (size.code !== 0 || Number(size.stdout.trim()) > MAX_CONTEXT_FILE) return { ...base, context: null };
    const file = await git(["cat-file", "blob", `${sha}:${path}`], mirror);
    return { ...base, context: file.code === 0 ? codeWindow(file.stdout, f.line, radius) : null };
  }

  /**
   * Say a finding of a review was useful or noise (null takes it back). Kept in the local database, never sent
   * anywhere. False when the review or the finding isn't there.
   */
  async setFeedback(id: string, findingId: string, value: FeedbackValue | null): Promise<boolean> {
    const r = await this.reviewOf(id);
    const f = r && [...r.report.findings, ...(r.report.repeated ?? [])].find((x) => x.id === findingId);
    if (!r || !f) return false;
    const harness = r.report.lenses.find((l) => l.lens === f.lens)?.harness ?? r.report.lenses[0]?.harness ?? "?";
    this.o.store.setFeedback(r.row.id, f.id, value, { repo: r.row.repo, lens: f.lens, harness, severity: f.severity });
    this.emit({ type: "changed", what: "history" });
    return true;
  }

  /** Feedback over the last `days` calendar days (or "all"), counted per lens and per harness. Reads only. */
  feedbackSummary(days: number | "all", repo?: string): FeedbackSummary & { days: number | "all" } {
    const since = periodStart(days, Date.now());
    return { days, ...summarizeFeedback(this.o.store.feedbackRows({ since, repo }), since) };
  }

  async discard(id: string): Promise<boolean> {
    const n = Number(id.slice(1));
    let ok = false;
    if (id.startsWith("r")) {
      const row = this.o.store.get(n);
      if (row?.status === "pending") {
        this.o.store.update(n, { status: "discarded" });
        ok = true;
      }
    } else if (id.startsWith("f")) ok = await discardAttend(this.deps(), n);
    if (ok) {
      this.emit({ type: "changed", what: "inbox" });
      this.emit({ type: "status", status: this.status() });
    }
    return ok;
  }

  /**
   * Your open pull requests in the linked repositories the attendant works on, each with what's waiting: the items
   * left for you or given up, with the item and the agent's last word on it. One host call per repository.
   * `status`: also read each pull request's reviews, threads and CI (the pull requests page does; the badge in the
   * navigation doesn't, as those cost host requests per pull request).
   */
  private readonly pullFacts = new PullFactsCache({ onChange: () => this.emit({ type: "changed", what: "pulls" }) });

  async pulls(o: { status?: boolean } = {}): Promise<PullView[]> {
    const out: PullView[] = [];
    const shown = (await this.repos()).filter((r) => !isOrg(r) && r.attend.mode !== "off");
    this.pullFacts.forgetRepos(shown.map((r) => r.id));
    for (const repo of shown) {
      const base = { repo: repo.id, repoUrl: repo.ref.webUrl, mode: repo.attend.mode, paused: Boolean(repo.paused) };
      const target = await (this.o.connect ?? connect)(repo, this.o.version);
      if ("error" in target) {
        out.push({ ...base, error: "no-token", pulls: [] });
        continue;
      }
      try {
        const me = (await target.host.whoami()).toLowerCase();
        const authors = repo.attend.authors ?? "mine";
        const listed = (await target.host.listOpenPullRequests()).filter((pr) => (authors === "all" ? true : authors === "mine" ? pr.author.toLowerCase() === me : pr.author.toLowerCase() !== me));
        // A listing doesn't say whether a pull request conflicts with its base (GitHub works it out per pull request).
        const open = await Promise.all(listed.slice(0, 30).map((pr) => (pr.conflicts === undefined ? target.host.getPullRequest(pr.number).catch(() => pr) : pr)));
        this.pullFacts.forget(repo.id, listed.map((p) => p.number));
        const { order, places } = stackPlaces(open);
        const pulls = order.map((pr): PullItemView => {
          const off = handsOff({ marked: this.o.store.handsOff(repo.id, pr.number), labels: pr.labels, skipLabels: repo.attend.skipLabels });
          const runs = this.o.store.attendsOf(repo.id, pr.number);
          const last = runs[0];
          const known = new Map<string, { item?: AttendItem; reason?: string }>();
          for (const r of [...runs].reverse()) {
            if (!r.payload) continue;
            const payload = JSON.parse(r.payload) as AttendPayload;
            for (const it of payload.items) known.set(it.key, { item: it, reason: payload.decisions.find((x) => x.key === it.key)?.reply.trim() || undefined });
          }
          const blocked = this.o.store.blockedItems(repo.id, pr.number).map((b) => {
            const k = known.get(b.key);
            const it = k?.item;
            const why = b.reason ?? k?.reason;
            return { key: b.key, status: b.status, attempts: b.attempts, at: b.updatedAt, kind: it?.kind ?? (b.key.split(":")[0] as AttendItem["kind"]), ...(it?.path ? { path: it.path } : {}), ...(it?.line ? { line: it.line } : {}), ...(it?.author ? { author: it.author } : {}), ...(it?.text ? { text: it.text.slice(0, 600) } : {}), ...(why ? { reason: why.slice(0, 400) } : {}), ...(!it && b.key.startsWith("ci:") && b.status === "needs-human" ? { ciCapped: repo.attend.maxCiRounds } : {}) };
          });
          const read = o.status ? this.pullFacts.read(repo.id, target.host, pr, me) : { facts: undefined, loading: true, failed: false, stale: [] };
          const updated = Date.parse(pr.updatedAt);
          return {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            headRef: pr.headRef,
            baseRef: pr.baseRef,
            draft: Boolean(pr.draft),
            conflicts: Boolean(pr.conflicts),
            busy: this.o.store.attending(repo.id, pr.number),
            ...(off ? { handsOff: off } : {}),
            autoMerge: { on: pr.autoMerge === true, byCrew: pr.autoMerge === true && Boolean(this.o.store.autoMergeByCrew(repo.id, pr.number)) },
            ...(Number.isFinite(updated) ? { updatedAt: updated } : {}),
            status: {
              loading: read.loading,
              failed: read.failed,
              stale: read.stale,
              ...(read.facts?.review ? { review: read.facts.review } : {}),
              ...(read.facts?.ci ? { ci: read.facts.ci } : {}),
              ...(read.facts?.openThreads !== undefined ? { openThreads: read.facts.openThreads } : {}),
            },
            ...(places.has(pr.number) ? { stack: places.get(pr.number) } : {}),
            ...(last ? { last: { status: last.status, at: last.updatedAt, commit: last.commitSha ?? undefined } } : {}),
            blocked,
          };
        });
        out.push({ ...base, pulls });
      } catch (e) {
        out.push({ ...base, error: e instanceof Error ? e.message.split("\n")[0]!.slice(0, 200) : String(e), pulls: [] });
      }
    }
    return out;
  }

  private attendingNow = new Set<string>();

  /**
   * Answer one pull request now, as the check would, in the repository's mode. It runs in the background: the activity
   * log and the pull requests page show how it went.
   */
  async attendNow(repoId: string, number: number): Promise<{ ok: true } | { error: "not-found" | "off" | "no-token" | "busy" | "hands-off" | "host" }> {
    const repo = (await this.repos()).find((r) => r.id === repoId && !isOrg(r));
    if (!repo) return { error: "not-found" };
    if (repo.attend.mode === "off") return { error: "off" };
    const key = `${repoId}#${number}`;
    if (this.attendingNow.has(key) || this.o.store.attending(repoId, number)) return { error: "busy" };
    // Marked by you: said plainly, not worked on. A skip label on the host counts the same.
    if (this.o.store.handsOff(repoId, number)) return { error: "hands-off" };
    const target = await connect(repo, this.o.version);
    if ("error" in target) return { error: "no-token" };
    // Without the pull request's labels there's no telling whether it carries the skip label: it isn't worked on blind.
    const current = await target.host.getPullRequest(number).catch(() => undefined);
    if (!current) return { error: "host" };
    if (handsOff({ marked: false, labels: current.labels, skipLabels: repo.attend.skipLabels })) return { error: "hands-off" };
    // Asking for it is the way back from a cancelled answer.
    this.o.store.setAttendCancelledAt(repoId, number, undefined);
    this.attendingNow.add(key);
    void (async () => {
      try {
        const open = await target.host.listOpenPullRequests();
        const pr = open.find((p) => p.number === number);
        const parent = stackParents(open).get(number);
        const job = { repo: repo.id, number, title: pr?.title ?? "", kind: "attend" as const };
        this.record({ type: "attend-start", repo: repo.id, number, title: job.title });
        const opts = { ...(parent ? { parent: { number: parent.number, headRef: parent.headRef, headSha: parent.headSha } } : {}), authors: repo.attend.authors };
        const d = this.deps();
        const outcome = await attendPullRequest({ ...d, onEvent: (e) => this.onJobEvent(job, e) }, target, number, repo.attend.mode === "auto" ? "auto" : "inbox", opts);
        this.record({ type: "attend-outcome", repo: repo.id, number, outcome });
      } catch (e) {
        this.record({ type: "repo-error", repo: repo.id, error: e instanceof Error ? e.message : String(e) });
      } finally {
        this.attendingNow.delete(key);
        this.emit({ type: "changed", what: "pulls" });
        this.emit({ type: "status", status: this.status() });
      }
    })();
    return { ok: true };
  }

  /** Give one waiting item another chance at the next check (or the next "answer now"). */
  retryAttendItem(repo: string, number: number, key: string): boolean {
    const ok = this.o.store.retryItem(repo, number, key);
    if (ok) this.emit({ type: "changed", what: "pulls" });
    return ok;
  }

  /** You took care of it: the item stops waiting and is never tried again. */
  dismissAttendItem(repo: string, number: number, key: string): boolean {
    const known = this.o.store.blockedItems(repo, number).some((b) => b.key === key);
    if (!known) return false;
    this.o.store.markItems(repo, number, [key], "handled");
    this.emit({ type: "changed", what: "pulls" });
    return true;
  }

  /** Give needs-human/gave-up/trying attend items on a pull request another chance. Returns how many were reset. */
  async resetAttendItems(repo: string, number: number): Promise<number> {
    const count = this.o.store.resetItems(repo, number);
    if (count > 0) {
      this.emit({ type: "changed", what: "pulls" });
      this.emit({ type: "changed", what: "inbox" });
      this.emit({ type: "status", status: this.status() });
    }
    return count;
  }

  history(limit = 50) {
    const rows = this.o.store.recent(limit);
    const feedback = this.o.store.feedbackOf(rows.map((r) => r.id));
    const reviews = rows.map((r) => ({ id: `r${r.id}`, kind: "review" as const, repo: r.repo, number: r.number, title: r.title, url: r.postedUrl ?? r.url, status: r.status, event: r.event, findings: r.findings, note: r.note, error: r.error, at: r.updatedAt, feedback: feedback.get(r.id) ?? {} }));
    const attends = this.o.store.recentAttends(limit).map((a) => ({ id: `f${a.id}`, kind: "fix" as const, repo: a.repo, number: a.number, title: a.title, url: a.url, status: a.status, commit: a.commitSha, note: a.note, error: a.error, at: a.updatedAt }));
    return [...reviews, ...attends].sort((a, b) => b.at - a.at).slice(0, limit);
  }

  /** What the crew did over the last `days` calendar days (or "all"), for one repository or all. Reads only. */
  stats(days: number | "all", repo?: string) {
    return readStats(this.o.store, this.o.config, { days, repo });
  }

  async harnesses() {
    const out = [];
    // The one reviews use: the configured harness, or with `auto` the first installed one.
    const chosen = await resolveHarness(this.o.registry, this.o.config.harness.default);
    for (const h of this.o.registry.values()) {
      const det = await h.detect();
      const conf = det.installed ? await this.o.conformance.get(h.id, det.version) : undefined;
      const signIn = det.installed ? await signInOf(h) : undefined;
      // Whether it may review now, or first has to prove its read-only lock on this machine (ACP and custom agents).
      const review = det.installed ? await reviewable(h, this.o.conformance) : undefined;
      out.push({
        id: h.id,
        name: h.name,
        kind: h.kind,
        installed: det.installed,
        version: det.version,
        capabilities: h.capabilities,
        conformance: conf,
        signIn,
        loginCommand: h.loginCommand,
        installCommand: h.installCommand,
        signupUrl: h.signupUrl,
        pausedUntil: this.quota.pausedUntil(h.id),
        chosen: h.id === chosen?.id,
        review,
        // Allowed by the person without a passing proof: it runs, and every screen says so.
        unproven: review !== undefined && review !== "ok" && review !== "not-read-only" && this.o.config.harness.unproven.includes(h.id),
        proving: this.proving.has(h.id),
      });
    }
    return out;
  }

  private proving = new Set<string>();
  private reproved = new Set<string>();

  /**
   * A harness that proved itself here and then updated has no result for its new version, so every job would stop
   * until someone proves it again by hand. Prove the new version before the cycle, once per version.
   */
  private async reproveUpdated(): Promise<void> {
    for (const h of this.o.registry.values()) {
      if (h.capabilities.readOnly !== "enforced" || this.proving.has(h.id)) continue;
      const det = await h.detect().catch(() => ({ installed: false, version: undefined }));
      if (!det.installed) continue;
      const key = `${h.id}@${det.version ?? "?"}`;
      if (this.reproved.has(key) || (await this.o.conformance.get(h.id, det.version))) continue;
      if (!(await this.o.conformance.provenBefore(h.id))) continue;
      this.reproved.add(key);
      this.proving.add(h.id);
      this.emit({ type: "changed", what: "harnesses" });
      try {
        const r = await runConformance(h, { write: h.capabilities.write });
        await this.o.conformance.put(r);
        const passed = r.readOnly === "pass" && (!h.capabilities.write || r.writeScope === "pass");
        this.record({ type: "reproved", harness: h.id, version: det.version ?? "?", passed });
      } catch {
        // Couldn't start: the dashboard's button still proves it by hand.
      } finally {
        this.proving.delete(h.id);
        this.emit({ type: "changed", what: "harnesses" });
      }
    }
  }

  /**
   * Prove a harness's locks from the dashboard, as `doctor --conformance` does: two tiny prompts on the user's plan.
   * It runs in the background; the harness list says `proving` meanwhile and shows the result after.
   */
  async prove(id: string): Promise<{ ok: true } | { error: "unknown" | "not-installed" | "not-read-only" | "busy" }> {
    const h = this.o.registry.get(id);
    if (!h) return { error: "unknown" };
    if (!(await h.detect()).installed) return { error: "not-installed" };
    if (h.capabilities.readOnly !== "enforced") return { error: "not-read-only" };
    if (this.proving.has(id)) return { error: "busy" };
    this.proving.add(id);
    this.emit({ type: "changed", what: "harnesses" });
    void (async () => {
      try {
        await this.o.conformance.put(await runConformance(h, { write: h.capabilities.write }));
      } catch {
        // A run that couldn't start leaves no result: the button stays, the next try runs again.
      } finally {
        this.proving.delete(id);
        this.emit({ type: "changed", what: "harnesses" });
      }
    })();
    return { ok: true };
  }

  /** Tokens and cost of today's reviews, from their reports. */
  async usageToday(): Promise<{ reviews: number; inputTokens: number; outputTokens: number; costUsd: number }> {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const rows = this.o.store.recent(500).filter((r) => r.createdAt >= start.getTime() && r.jobDir);
    const total = { reviews: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
    for (const r of rows) {
      try {
        const rep = JSON.parse(await readFile(join(r.jobDir!, "report.json"), "utf8")) as ReviewReport;
        total.reviews++;
        total.inputTokens += rep.usage.inputTokens ?? 0;
        total.outputTokens += rep.usage.outputTokens ?? 0;
        total.costUsd += rep.usage.costUsd ?? 0;
      } catch {}
    }
    return total;
  }

  /** The technical report, for the dashboard's download button. Nothing is sent anywhere. */
  async techReport(opts: TechReportOptions = {}): Promise<TechReportResult> {
    const o = this.o;
    return createTechReport({ dirs: o.dirs, config: o.config, version: o.version, store: o.store, conformance: o.conformance, registry: o.registry, repos: await this.repos() }, opts);
  }

  /** The same report, written into the Downloads folder under a name that isn't taken. Resolves to the path. */
  async saveTechReport(opts: TechReportOptions = {}): Promise<string> {
    const r = await this.techReport(opts);
    return saveToDownloads(r.fileName, r.markdown);
  }

  limits() {
    const c = this.o.config;
    return { configPath: this.o.configPath, limits: c.limits, schedule: c.schedule, review: { settle: c.review.settle, ciMaxWait: c.review.ciMaxWait, maxFailures: c.review.maxFailures, lenses: c.review.lenses, policy: c.review.policy }, attend: c.attend, harness: { default: c.harness.default, verifier: c.harness.verifier, fallback: c.harness.fallback }, quota: this.quota.status() };
  }
}
