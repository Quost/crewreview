import type { CiState } from "./model.ts";

/** What a git host tells us about a pull request (GitHub) or merge request (GitLab). */
export interface PullRequest {
  number: number;
  title: string;
  body: string;
  author: string;
  authorIsBot: boolean;
  draft: boolean;
  state: "open" | "closed" | "merged";
  headSha: string;
  headRef: string;
  baseRef: string;
  baseSha?: string;
  labels: string[];
  updatedAt: string;
  /** When the host says it was opened (ISO). Optional: the crew falls back to when it first saw it. */
  createdAt?: string;
  url: string;
  fromFork: boolean;
  /** GitLab needs these to place inline comments. */
  diffRefs?: { baseSha: string; startSha: string; headSha: string };
  /** The host says the branch can't merge cleanly into its base. Unknown when the host hasn't worked it out. */
  conflicts?: boolean;
  /** The host merges it by itself once its checks pass (GitHub auto-merge, GitLab merge when the pipeline succeeds). */
  autoMerge?: boolean;
  /** People the host is waiting on for a review (logins). */
  requestedReviewers?: string[];
  /** Teams the host is waiting on for a review (GitHub; the team's slug). */
  requestedTeams?: string[];
  /** The host's global id, when it has one apart from the number (GitHub's GraphQL node id). */
  nodeId?: string;
}

export type AuthorFilter = "others" | "all" | "mine";

/** What CI must say before a review starts: anything (only waiting for a running one), not red, or green. */
export const CI_REQUIREMENTS = ["any", "not-failing", "passing"] as const;
export type CiRequirement = (typeof CI_REQUIREMENTS)[number];

/** Review every pull request, or only the ones somebody asked the crew for. */
export const REVIEW_TRIGGERS = ["all", "asked"] as const;
export type ReviewTrigger = (typeof REVIEW_TRIGGERS)[number];

export const CONFLICT_POLICIES = ["review", "skip"] as const;
export type ConflictPolicy = (typeof CONFLICT_POLICIES)[number];

export interface ReviewRules {
  /** Whose pull requests to review. Reviewing your own is a self-check before asking people. */
  authors: AuthorFilter;
  /** A label that keeps the crew away. */
  skipLabels: string[];
  /** Only pull requests into these branches (empty: any). */
  baseBranches: string[];
  /** Wait this long after a new head appears, so a series of pushes lands first. */
  settleMs: number;
  /** Don't review while CI runs, up to this long after the head appeared. 0 never waits. */
  ciMaxWaitMs: number;
  /** Give up on a head after this many failed runs. */
  maxFailures: number;
  reviewDrafts: boolean;
  reviewBots: boolean;
  /** any: today's behavior. not-failing: skip while CI is red. passing: wait for green (or no CI), however long. */
  ci: CiRequirement;
  /** skip: leave pull requests the host says can't merge cleanly. Unknown counts as mergeable. */
  conflicts: ConflictPolicy;
  /** asked: only pull requests the crew's account was requested on, or that carry `askLabel`; follow-ups included. */
  trigger: ReviewTrigger;
  askLabel: string;
}

export const DEFAULT_RULES: ReviewRules = {
  authors: "others",
  skipLabels: ["no-ai-review"],
  baseBranches: [],
  settleMs: 3 * 60_000,
  ciMaxWaitMs: 45 * 60_000,
  maxFailures: 2,
  reviewDrafts: false,
  reviewBots: false,
  ci: "any",
  conflicts: "review",
  trigger: "all",
  askLabel: "crewreview",
};

/** Whether deciding needs the CI state, so the caller knows to ask the host for it. */
export const needsCi = (rules: ReviewRules): boolean => rules.ciMaxWaitMs > 0 || rules.ci !== "any";

export type SkipReason =
  | "closed"
  | "draft"
  | "bot-author"
  | "own"
  | "not-own"
  | "label"
  /** You marked it by hand: the crew leaves it alone until you unmark it. */
  | "hands-off"
  | "base-branch"
  | "already-reviewed"
  | "too-many-failures"
  | "settling"
  | "ci-running"
  /** CI is red and the rules ask for a pull request that isn't failing. */
  | "ci-failing"
  /** The host says it conflicts with its base and the rules leave those alone. */
  | "conflicts"
  /** Nobody asked the crew for this one (no review request, no ask label). */
  | "not-asked";

export interface EligibilityInput {
  pr: PullRequest;
  me: string;
  rules: ReviewRules;
  /** Head we last reviewed (from our state or from our own marker on the host). */
  reviewedSha?: string;
  failuresOnHead: number;
  /** When we first saw this head. */
  firstSeenAt: number;
  now: number;
  ci: CiState | undefined;
}

export type Eligibility = { eligible: true } | { eligible: false; reason: SkipReason };

const no = (reason: SkipReason): Eligibility => ({ eligible: false, reason });

/** Was the crew asked: its account is a requested reviewer, the pull request has the ask label, or it reviewed an earlier head. */
function asked(i: EligibilityInput): boolean {
  const me = i.me.toLowerCase();
  const { pr, rules } = i;
  if ((pr.requestedReviewers ?? []).some((r) => r.toLowerCase() === me)) return true;
  const label = rules.askLabel.toLowerCase();
  if (label && pr.labels.some((l) => l.toLowerCase() === label)) return true;
  return i.reviewedSha !== undefined && i.reviewedSha !== pr.headSha;
}

/** Should the crew review this pull request now? Pure: same input, same answer. */
export function reviewEligibility(i: EligibilityInput): Eligibility {
  const { pr, rules } = i;
  if (pr.state !== "open") return no("closed");
  if (pr.draft && !rules.reviewDrafts) return no("draft");
  if (pr.authorIsBot && !rules.reviewBots) return no("bot-author");
  const mine = pr.author.toLowerCase() === i.me.toLowerCase();
  if (rules.authors === "others" && mine) return no("own");
  if (rules.authors === "mine" && !mine) return no("not-own");
  const skip = new Set(rules.skipLabels.map((l) => l.toLowerCase()));
  if (pr.labels.some((l) => skip.has(l.toLowerCase()))) return no("label");
  if (rules.baseBranches.length > 0 && !rules.baseBranches.includes(pr.baseRef)) return no("base-branch");
  if (i.reviewedSha === pr.headSha) return no("already-reviewed");
  if (i.failuresOnHead >= rules.maxFailures) return no("too-many-failures");
  if (rules.conflicts === "skip" && pr.conflicts === true) return no("conflicts");
  if (rules.trigger === "asked" && !asked(i)) return no("not-asked");
  const age = i.now - i.firstSeenAt;
  if (age < rules.settleMs) return no("settling");
  if (i.ci === "red" && rules.ci !== "any") return no("ci-failing");
  if (rules.ci === "passing") {
    // Green, green with warnings, or no CI at all. Running (or not yet known) waits, with no time limit.
    if (i.ci === "running" || i.ci === "unknown") return no("ci-running");
  } else if (i.ci === "running" && rules.ciMaxWaitMs > 0 && age < rules.ciMaxWaitMs) return no("ci-running");
  return { eligible: true };
}

/** Where an inline comment can go: a line on the new side of the diff. Others go into the summary. */
export function splitInline<T extends { path: string; line: number }>(
  items: readonly T[],
  rightLines: (path: string) => ReadonlySet<number> | undefined,
): { inline: T[]; outside: T[] } {
  const inline: T[] = [];
  const outside: T[] = [];
  for (const it of items) (rightLines(it.path)?.has(it.line) ? inline : outside).push(it);
  return { inline, outside };
}
