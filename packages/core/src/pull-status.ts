import { reviewVerdicts, type ReviewSay } from "./automerge.ts";

/** Where a pull request stands with its reviewers. */
export type ReviewState = "approved" | "changes-requested" | "waiting";

export interface ReviewSummary {
  /** Changes requested wins over an approval; with neither, the pull request waits for a review. */
  state: ReviewState;
  /** People whose latest say is an approval of this head. */
  approvedBy: string[];
  /** People whose latest say is a change request. */
  changesBy: string[];
  /** People who approved an older commit: the code changed since, so it doesn't count. */
  staleBy: string[];
  /** People still asked for a review. */
  requested: string[];
  /** Teams still asked for a review. */
  teams: string[];
}

export interface ReviewSummaryInput {
  reviews: readonly ReviewSay[];
  /** The pull request's author: reviewing your own pull request doesn't count. */
  author: string;
  /** More logins whose reviews don't count: you, when you look at the pull request. */
  skip?: readonly string[];
  headSha: string;
  requestedReviewers?: readonly string[];
  requestedTeams?: readonly string[];
}

/** GitHub and GitLab name bots `something[bot]`; Copilot's reviewer shows up as plain `Copilot` in some APIs. */
export function isBotLogin(login: string): boolean {
  const l = login.trim().toLowerCase();
  return l.endsWith("[bot]") || l === "copilot";
}

/**
 * Reads the reviews of a pull request into what a person wants to know at a glance. It shares the rules of the
 * auto-merge decision: each person's latest approval or change request counts, a dismissal takes it back, bots and
 * the author (and `skip`) are left out, and an approval on an older commit is stale. A person who approved this head isn't listed
 * as still requested (GitLab keeps approvers in its reviewers list; GitHub drops them).
 */
export function summarizeReviews(i: ReviewSummaryInput): ReviewSummary {
  const verdicts = reviewVerdicts(i.reviews, [i.author, ...(i.skip ?? [])], i.headSha);
  const shown = new Map(i.reviews.map((r) => [r.author.toLowerCase(), r.author]));
  const by = (v: string) => [...verdicts].filter(([, x]) => x === v).map(([who]) => shown.get(who) ?? who).sort((a, b) => a.localeCompare(b));
  const approvedBy = by("approved");
  const changesBy = by("changes_requested");
  const author = i.author.toLowerCase();
  const done = new Set(approvedBy.map((u) => u.toLowerCase()));
  // Bots (Copilot) are asked for a review on every push: listing them would only be noise.
  const requested = [...new Set((i.requestedReviewers ?? []).filter((u) => u && !isBotLogin(u) && u.toLowerCase() !== author && !done.has(u.toLowerCase())))];
  return {
    state: changesBy.length > 0 ? "changes-requested" : approvedBy.length > 0 ? "approved" : "waiting",
    approvedBy,
    changesBy,
    staleBy: by("stale"),
    requested,
    teams: [...new Set((i.requestedTeams ?? []).filter(Boolean))],
  };
}

/** Threads someone still has to answer: resolvable and not resolved. Plain conversation comments don't count. */
export function countOpenThreads(threads: readonly { resolvable: boolean; resolved: boolean }[]): number {
  return threads.filter((t) => t.resolvable && !t.resolved).length;
}
