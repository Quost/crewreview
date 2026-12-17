import type { ReviewProfile } from "@crewreview/core/profiles";
import type { LabelOverrides, SeverityStyle } from "@crewreview/core/labels";
import type { ReReviewWho, RequestSelf } from "@crewreview/core/review-request";
import type { FeedbackSummary, FeedbackValue } from "@crewreview/core/feedback";
// Talks to the local daemon. The token arrives once in the URL fragment and stays in this tab only.

const KEY = "crewreview.token";

export function takeToken(): string | null {
  const m = /(?:^#|&)token=([A-Za-z0-9_-]+)/.exec(location.hash);
  if (m) {
    sessionStorage.setItem(KEY, m[1]!);
    history.replaceState(null, "", location.pathname + location.search + location.hash.replace(/(^#|&)token=[A-Za-z0-9_-]+/, "").replace(/^#$/, ""));
  }
  return sessionStorage.getItem(KEY);
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: any,
  ) {
    super(typeof body?.error === "string" ? body.error : `HTTP ${status}`);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method,
    headers: { authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ""}`, "x-crewreview": "1", ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data as T;
}

/** True inside the desktop app (Tauri), where `target="_blank"` and blob downloads don't work. */
export const inDesktopApp = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** The technical report as text, from the daemon. Throws if the daemon refuses or can't be reached. */
export async function fetchReport(): Promise<string> {
  const res = await fetch("/api/report", { headers: { authorization: `Bearer ${sessionStorage.getItem(KEY) ?? ""}`, "x-crewreview": "1" } });
  if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
  return res.text();
}

/** The request never reached the daemon: it stopped, or the page outlived it. */
export const unreachable = (err: unknown) => err instanceof TypeError;

export const api = {
  get: <T,>(path: string) => call<T>("GET", path),
  post: <T,>(path: string, body?: unknown) => call<T>("POST", path, body ?? {}),
  patch: <T,>(path: string, body: unknown) => call<T>("PATCH", path, body),
  put: <T,>(path: string, body: unknown) => call<T>("PUT", path, body),
  del: <T,>(path: string) => call<T>("DELETE", path),
};

export function connectEvents(onMessage: (data: any) => void, onState: (open: boolean) => void): () => void {
  let ws: WebSocket | undefined;
  let stopped = false;
  let delay = 1000;
  const open = () => {
    // A reconnect scheduled before stop() must not open a second connection.
    if (stopped) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/api/events?token=${encodeURIComponent(sessionStorage.getItem(KEY) ?? "")}`);
    ws.onopen = () => {
      delay = 1000;
      onState(true);
    };
    ws.onmessage = (e) => {
      try {
        onMessage(JSON.parse(e.data));
      } catch {}
    };
    ws.onclose = () => {
      onState(false);
      if (!stopped) setTimeout(open, (delay = Math.min(delay * 2, 15000)));
    };
  };
  open();
  return () => {
    stopped = true;
    ws?.close();
  };
}

// ---- shapes sent by the daemon ----

export type Severity = "blocker" | "major" | "minor" | "nit";

export interface Status {
  version: string;
  pid: number;
  startedAt: number;
  cycleRunning: boolean;
  lastCycleAt?: number;
  nextCycleAt?: number;
  inbox: number;
}

export interface LiveAgent {
  id: string;
  job: { repo: string; number: number; title: string; kind: "review" | "attend" | "task"; task?: string };
  seat?: string;
  role: string;
  harness: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "ok" | "failed";
  lastTool?: string;
  tools: number;
  detail?: string;
}

export interface LogEntry {
  at: number;
  event: any;
}

export interface Repo {
  id: string;
  url: string;
  webUrl: string;
  kind: "github" | "gitlab";
  host: string;
  /** `org`: every repository of a GitHub organization or GitLab group. */
  scope?: "repo" | "org";
  include?: string[];
  exclude?: string[];
  /** Linked but left alone: no reviews or answers until resumed. */
  paused?: boolean;
  /** `account`: reviews post as this account (a gh login, or env:VARIABLE) instead of you. `allowApprove` unset: the setting for all. */
  review: {
    mode: "off" | "inbox" | "auto";
    authors: "others" | "all" | "mine";
    account?: string;
    allowApprove?: boolean;
    reviewDrafts: boolean;
    reviewBots: boolean;
    baseBranches: string[];
    /** The review criteria: unset (or null just after saving) follows the global one. */
    ci?: "any" | "not-failing" | "passing" | null;
    conflicts?: "review" | "skip" | null;
    trigger?: "all" | "asked" | null;
    askLabel?: string | null;
    profile?: ReviewProfile;
    /** The repository's own style and knobs; unset follows the global ones. */
    goals?: { preset?: "thorough" | "balanced" | "lean" | "minimal"; cost?: number; quality?: number; speed?: number };
    lenses?: string[];
    verify?: boolean;
    verifierRaise?: boolean;
    verifyScope?: "all" | "serious";
    deltaFirst?: boolean;
    context?: "full" | "compact";
    maxNits?: number;
    maxMinors?: number;
    threads?: { total?: number; major?: number; minor?: number };
    /** How comments look: unset follows the global settings. */
    severityStyle?: SeverityStyle;
    labels?: LabelOverrides;
    requestSelf?: RequestSelf;
    commentLanguage?: string;
  };
  attend: { reReview: boolean; reReviewWho: ReReviewWho; mode: "off" | "inbox" | "auto"; authors: "mine" | "all" | "others"; fromCrew: boolean; maxPolishRounds: number; stackInOrder: boolean; validate: string[]; conflicts: boolean; ci: boolean; maxCiRounds: number; autoMerge?: "off" | "squash" | "merge" | "rebase"; protectedFiles: "approve" | "auto"; decide: "ask" | "own"; autonomy: "standard" | "full" };
}

/** A crew mode task, as the daemon keeps it (tasks/<id>/state.json). */
export interface TaskInfo {
  id: string;
  repo: string;
  text: string;
  stage: "planning" | "approval" | "building" | "reviewing" | "ready" | "opening" | "done" | "failed" | "cancelled";
  mode: "inbox" | "auto";
  as?: "you" | "crew";
  base: string;
  branch: string;
  createdAt: number;
  updatedAt: number;
  waitingUntil?: number;
  error?: string;
  turns: number;
  reviewRounds: number;
  plan?: {
    title?: string;
    summary: string;
    steps: { id: string; title: string; detail?: string; files: string[]; check?: string; status: "todo" | "doing" | "done" | "blocked" }[];
    risks: string[];
  };
  handoffs: { n: number; role: "plan" | "build" | "review"; seat: string; at: number; done: string[]; next: string; blockers: string[]; notes: string; files: string[]; cut?: string }[];
  lastReview?: { findings: number; blocking: number; event: string; items?: { severity: string; path: string; line: number; title: string }[] };
  pr?: { number: number; url: string };
}

/** One entry of the skills catalog: the instructions a role follows, or a built-in review lens. */
export interface SkillInfo {
  id: string;
  title: string;
  description: string;
  kind: "role" | "method" | "lens";
  roles: TeamRole[];
  source: "builtin" | "user";
  body: string;
}

/** A lens as the Lenses page shows it (see GET /api/lenses). */
export interface LensInfo {
  id: string;
  title: string;
  rubric: string;
  source: "builtin" | "user";
  builtin: boolean;
  modified: boolean;
  factory?: { title: string; rubric: string };
  applies: "always" | "code" | "ui";
  basedOn?: string;
}

export interface LensesView {
  lenses: LensInfo[];
  skipped: { id: string; error: string }[];
  /** The ids the review runs. */
  enabled: string[];
  max: number;
  dir: string;
}

export interface LensImportPreview {
  id: string;
  lens: { id: string; title: string; applies: "always" | "ui"; basedOn?: string; rubric: string };
  replaces: "builtin" | "yours" | null;
}

export interface SkillsCatalog {
  skills: SkillInfo[];
  /** Ids of the skills a crew mode task uses. */
  tasks: string[];
}

export type TeamRole = "review" | "verify" | "attend" | "plan" | "build";

export interface TeamView {
  roles: {
    role: TeamRole;
    seats: string[];
    balance: "order" | "spread" | "cheapest";
    /** Whether [roles] names this job itself; otherwise it inherits seats and nothing is written for it. */
    configured: boolean;
    inheritedFrom?: TeamRole;
  }[];
  seats: {
    id: string;
    harness: string;
    model?: string;
    effort?: string;
    dailyRuns?: number;
    named: boolean;
    runsToday: number;
    pausedUntil?: number;
    reason?: string;
    roles: TeamRole[];
    working: { role: string; repo: string; number: number }[];
  }[];
  configPath?: string;
  auto: boolean;
  /** The harness ids a seat can be put on. */
  harnesses: string[];
  /** The models and efforts to suggest for a seat of each harness. */
  choices: Record<string, { models: string[]; efforts: string[] }>;
}

/** The team as the team page saves it: every seat, and the seats each job takes. */
export interface TeamDraft {
  seats: Record<string, { harness: string; model?: string; effort?: string; dailyRuns?: number }>;
  roles: Partial<Record<TeamRole, { seats: string[]; balance: "order" | "spread" | "cheapest" }>>;
}

export interface Preview {
  link: string;
  org: boolean;
  repos: number;
  repoNames: string[];
  /** For an organization or group: every repository in it, subgroups included. */
  totalRepos?: number;
  pullRequests: number;
  wouldReview: { repo: string; number: number; title: string; url: string }[];
  skipped: Record<string, number>;
  perCycle: number;
  agentRuns: number;
  ownOpen: number;
  budget?: { used: number; limit: number };
  errors: { repo: string; error: string }[];
}

/** Whether Crewreview can reach a git host from this machine, and as whom. */
export interface HostAccess {
  kind: "github" | "gitlab";
  host: string;
  source?: "env" | "gh" | "glab";
  user?: string;
  error?: string;
}

export interface InboxItem {
  id: string;
  kind: "review" | "fix";
  repo: string;
  number: number;
  title: string;
  url: string;
  createdAt: number;
  event?: string;
  findings?: number;
  fixed?: number;
  replies?: number;
  forced?: string;
  /** Reviews: what you said of each finding, by finding id. */
  feedback?: Record<string, FeedbackValue>;
}

export interface Finding {
  id: string;
  lens: string;
  lenses: string[];
  path: string;
  line: number;
  endLine?: number;
  severity: Severity;
  title: string;
  body: string;
  confidence: string;
  verification?: { action: string; reason: string; from?: Severity };
}

export interface ReviewReport {
  target: { branch: string; base: string; headSha: string };
  files: { path: string }[];
  changedLines: number;
  lenses: { lens: string; harness: string; status: string; findings: unknown[]; durationMs: number; error?: string }[];
  findings: Finding[];
  repeated?: Finding[];
  verifier: { ran: boolean; harness?: string; ok?: boolean; dropped: unknown[]; downgraded: number };
  verdict: { event: string; reasons: string[]; counts: Record<Severity, number> };
  usage: { inputTokens?: number; outputTokens?: number; costUsd?: number };
}

export interface AttendPayload {
  items: { key: string; kind: string; path?: string; line?: number; author: string; text: string; fromCrew: boolean }[];
  decisions: { key: string; action: "fixed" | "replied" | "declined" | "needs-human"; reply: string }[];
  summary: string;
  changed: string[];
  sensitive: string[];
  validation: { command: string; ok: boolean; output: string }[];
  harness: string;
  forcedInbox?: string;
  links?: string[];
  noChange?: boolean;
  /** The new pull request title that goes out with the answer, and why a proposed one was refused. */
  title?: { from: string; to: string };
  titleRefused?: string;
}

export type InboxDetail = { kind: "review"; row: any; report: ReviewReport; feedback: Record<string, FeedbackValue> } | { kind: "fix"; row: any; payload: AttendPayload; diff: string };

export interface HistoryRow {
  id: string;
  kind: "review" | "fix";
  repo: string;
  number: number;
  title: string;
  url: string;
  status: string;
  event?: string | null;
  findings?: number;
  commit?: string | null;
  note?: string | null;
  error?: string | null;
  at: number;
  /** Reviews: what you said of each finding, by finding id. */
  feedback?: Record<string, FeedbackValue>;
}

export interface HarnessInfo {
  id: string;
  name: string;
  kind: string;
  installed: boolean;
  version?: string;
  capabilities: { readOnly: string; write: boolean; costReport: boolean };
  conformance?: { readOnly: string; writeScope?: string; structured: string; at: string };
  signIn?: { state: "yes" | "no" | "unknown"; reason?: string; expiresAt?: string };
  loginCommand?: string;
  /** The one command that installs it. */
  installCommand?: string;
  /** Where to download or sign up for it. */
  signupUrl?: string;
  /** Paused at its usage limit until then. */
  pausedUntil?: number;
  /** The one reviews use: the configured harness, or with \`auto\` the first installed one. */
  chosen?: boolean;
  /** Whether it may review now, or first proves its read-only lock here (ACP and custom agents). */
  review?: "ok" | "not-read-only" | "needs-conformance" | "failed-conformance";
  /** Allowed by you to review without a passing read-only proof (harness.unproven). */
  unproven?: boolean;
  /** The proof runs right now. */
  proving?: boolean;
}

export interface Limits {
  limits: { maxConcurrentAgents?: number; agentTimeout: number; stallTimeout: number; fullTimeout: number; maxDiffLines: number; dailyRuns?: number };
  schedule: { interval: number; offHoursInterval: number; peakHours: string; maxReviewsPerCycle: number; parallelReviews: number; order: string };
  review: { settle: number; ciMaxWait: number; maxFailures: number; lenses: string[]; policy: { allowApprove: boolean; requestChangesAt: string } };
  attend: { quiet: number; validateTimeout: number; maxPerCycle: number };
  harness: { default: string; verifier?: string; fallback?: string[] };
  quota?: { runsToday: number; paused: { harness: string; until: number; reason: string }[] };
  usageToday: { reviews: number; inputTokens: number; outputTokens: number; costUsd: number };
  configPath?: string;
}

export interface BlockedItem {
  key: string;
  status: "needs-human" | "gave-up" | "ignored" | "trying";
  attempts: number;
  at: number;
  kind: "thread" | "review" | "comment" | "conflict" | "ci";
  path?: string;
  line?: number;
  author?: string;
  text?: string;
  reason?: string;
  /** A red CI left to you after this many rounds in a row of fixes. */
  ciCapped?: number;
}

/** What the crew does with one open pull request (GET /api/reviews). */
export interface QueueItem {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  conflicts?: boolean;
  ci?: "green" | "green-with-warnings" | "running" | "red" | "none" | "unknown";
  state: "reviewing" | "queued" | "reviewed" | "skipped";
  position?: number;
  reason?: string;
  retryAt?: number;
  reviewedAt?: number;
  result?: string;
  resultUrl?: string;
  forced: boolean;
  canNow: boolean;
  handsOff?: "marked" | "label";
  updatedAt?: number;
}

export interface QueueRepo {
  repo: string;
  repoUrl: string;
  mode: "inbox" | "auto";
  paused: boolean;
  me?: string;
  trigger: "all" | "asked";
  askLabel: string;
  error?: string;
  pulls: QueueItem[];
}

export interface ReviewQueue {
  at: number;
  perCycle: number;
  parallel: number;
  repos: QueueRepo[];
}

export interface PullsRepo {
  repo: string;
  repoUrl: string;
  mode: string;
  paused: boolean;
  error?: string;
  /** Stacks bottom first, in the order they merge. */
  pulls: PullItem[];
}

/** Where a pull request sits in its stack: 1 is the bottom, the one that merges first. */
export interface PullStack {
  id: number;
  position: number;
  total: number;
  base: string;
  parent?: number;
  branched: boolean;
  loop: boolean;
}

export interface PullReviewSummary {
  state: "approved" | "changes-requested" | "waiting";
  approvedBy: string[];
  changesBy: string[];
  staleBy: string[];
  requested: string[];
  teams: string[];
}

/** What the host says about a pull request beyond the listing; a part is missing when it couldn't be read. */
export interface PullStatus {
  loading: boolean;
  failed: boolean;
  /** Parts shown from an earlier read, because the last try for them failed. */
  stale?: ("review" | "openThreads" | "ci")[];
  review?: PullReviewSummary;
  ci?: { state: "green" | "green-with-warnings" | "running" | "red" | "none" | "unknown"; failing: string[] };
  openThreads?: number;
}

export interface PullItem {
  number: number;
  title: string;
  url: string;
  headRef: string;
  baseRef: string;
  draft: boolean;
  conflicts: boolean;
  busy: boolean;
  /** Left alone by the crew: you marked it, or a skip label on the host does. */
  handsOff?: "marked" | "label";
  autoMerge: { on: boolean; byCrew: boolean };
  /** Epoch ms of the host's last activity on it. */
  updatedAt?: number;
  status: PullStatus;
  stack?: PullStack;
  last?: { status: string; at: number; commit?: string };
  blocked: BlockedItem[];
}

/** What "Reset to recommended defaults" fills in, as the daemon's schema defines it (GET /api/settings/defaults). */
export interface Defaults {
  /** Every setting on the Settings page, as GET /api/settings writes it. */
  values: Record<string, unknown>;
  labels: LabelOverrides;
  /** The review style a reset picks. */
  style: { preset: "thorough" | "balanced" | "lean" | "minimal" };
  /** A repository's own values (the rest follows the global ones). */
  repo: {
    review: { mode: "off" | "inbox" | "auto"; authors: "others" | "all" | "mine"; reviewDrafts: boolean; reviewBots: boolean; baseBranches: string[] };
    attend: { mode: "off" | "inbox" | "auto"; authors: "mine" | "all" | "others"; fromCrew: boolean; conflicts: boolean; ci: boolean; protectedFiles: "approve" | "auto"; decide: "ask" | "own"; autonomy: "standard" | "full"; reReview: boolean; reReviewWho: "commented" | "all" };
  };
}

export const getDefaults = () => api.get<Defaults>("/api/settings/defaults");

// ---- the review workflow: edits before posting, preview, code context, feedback, agent run events ----

export type { FeedbackSummary, FeedbackValue };

/** What a person changes before approving a review. The verdict is never sent: the daemon decides it again. */
export interface ReviewEdits {
  /** Finding ids to leave out. */
  drop?: string[];
  /** Findings to reword or re-rate; absent fields stay as the review wrote them. */
  edit?: { id: string; title?: string; body?: string; severity?: Severity }[];
}

export type VerdictEvent = "approve" | "comment" | "request_changes";

/** Exactly what approving would post (POST /api/inbox/:id/preview). */
export interface PostPreview {
  /** The verdict sent to the host. GitHub still turns it into a comment on your own pull request. */
  event: VerdictEvent;
  verdict: { event: VerdictEvent; reasons: string[]; counts: Record<Severity, number> };
  trust?: { level: "trusted" | "partial" | "untrusted"; reasons: string[] };
  headSha: string;
  /** The summary, as Markdown. */
  body: string;
  comments: { path: string; line: number; body: string; oldPath?: string; oldLine?: number }[];
  /** Findings on lines the diff doesn't show: in the summary, not inline. */
  outside: { id: string; path: string; line: number }[];
  /** The findings after the edits. */
  findings: Finding[];
  repeated: Finding[];
}

/** The answer of an approval: posted, failed, stale, missing, and so on (see PrOutcome in the engine). */
export type ApproveResult = { kind: string; reviewId?: number; url?: string; event?: string; findings?: number; error?: string };

export interface FindingContext {
  path: string;
  line: number;
  /** The commit the review read. */
  sha: string;
  /** That line on the host, at that commit; null when it can't be built safely. */
  url: string | null;
  /** Null when the mirror, the commit or the file isn't there, or the file is binary or too large. */
  context: { start: number; line: number; lines: string[]; total: number } | null;
}

export interface AgentEvent {
  at: number;
  kind: "start" | "tool" | "message" | "status" | "end";
  text: string;
}

export interface AgentRun {
  id: string;
  role: string;
  harness: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "ok" | "failed";
  events: AgentEvent[];
  /** Older events that fell out of the buffer. */
  dropped: number;
}

/** Pushed over the WebSocket for each tool call, status line, start and end of a live agent (messages aren't). */
export interface AgentEventMessage {
  type: "agent-event";
  id: string;
  event: AgentEvent;
}

const enc = encodeURIComponent;

export const previewPost = (id: string, edits?: ReviewEdits) => api.post<PostPreview>(`/api/inbox/${enc(id)}/preview`, edits ? { edits } : {});
export const approveItem = (id: string, edits?: ReviewEdits) => api.post<ApproveResult>(`/api/inbox/${enc(id)}/approve`, edits ? { edits } : {});
export const findingContext = (item: string, finding: string, radius?: number) =>
  api.get<FindingContext>(`/api/findings/${enc(item)}/${enc(finding)}/context${radius === undefined ? "" : `?radius=${radius}`}`);
/** null takes the feedback back. */
export const setFindingFeedback = (item: string, finding: string, value: FeedbackValue | null) =>
  api.post<{ ok: true; value: FeedbackValue | null }>(`/api/findings/${enc(item)}/${enc(finding)}/feedback`, { value });
export const getFeedbackSummary = (o: { days?: number | "all"; repo?: string } = {}) => {
  const q = new URLSearchParams();
  if (o.days !== undefined) q.set("days", String(o.days));
  if (o.repo) q.set("repo", o.repo);
  return api.get<FeedbackSummary & { days: number | "all" }>(`/api/feedback${q.size ? `?${q}` : ""}`);
};
export const getAgentEvents = (agentId: string) => api.get<AgentRun>(`/api/agents/${enc(agentId)}/events`);
