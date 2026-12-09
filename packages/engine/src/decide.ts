import { decideReview, forcedFirst, needsCiNow, orderWork, type CiState, type DecisionInput, type Eligibility, type PullRequest, type ReviewRules, type WorkOrder } from "@crewreview/core";
import type { LinkedRepo } from "./repos.ts";
import type { Store } from "./state.ts";

/** The milliseconds of a host timestamp, or `fallback` when it isn't one. */
export const when = (iso: string, fallback: number) => Date.parse(iso) || fallback;

/** What the daemon, the preview and the review queue all feed into the decision, read from the same places. */
export function decisionInput(store: Store, repo: LinkedRepo, pr: PullRequest, o: { me: string; rules: ReviewRules; firstSeenAt: number; now: number }): DecisionInput {
  return {
    pr,
    me: o.me,
    rules: o.rules,
    reviewedSha: store.lastDone(repo.id, pr.number)?.headSha,
    failuresOnHead: store.failures(repo.id, pr.number, pr.headSha),
    firstSeenAt: o.firstSeenAt,
    now: o.now,
    ci: undefined,
    marked: store.handsOff(repo.id, pr.number),
    handsOffLabels: repo.attend.skipLabels,
    reviewNow: isReviewNow(store, repo.id, pr),
  };
}

/** Whether you asked to review this head now (a new commit cancels the ask). */
export function isReviewNow(store: Store, repo: string, pr: PullRequest): boolean {
  return store.reviewNowSha(repo, pr.number) === pr.headSha;
}

/**
 * The crew's decision on one pull request, the same everywhere. CI costs a host request, so it's asked for only when
 * everything else says yes; `ci` may answer nothing (a budget of requests ran out), and the decision then goes
 * without it.
 */
export async function decidePull(i: DecisionInput, ci: () => Promise<CiState | undefined>): Promise<{ decision: Eligibility; ci?: CiState }> {
  const first = decideReview(i);
  if (!needsCiNow(first, i.rules, i.reviewNow)) return { decision: first };
  const state = await ci();
  return state === undefined ? { decision: first } : { decision: decideReview({ ...i, ci: state }), ci: state };
}

/** What the start order needs to know about one eligible pull request. */
export interface Startable {
  repo: string;
  pr: PullRequest;
  firstSeen: number;
  /** You asked for it now. */
  forced: boolean;
}

/**
 * The order reviews start in, for the daemon and for the queue the dashboard shows: the order the settings ask for
 * (a stack still goes bottom up), with the pull requests you asked for now first.
 */
export function startOrder<T>(items: readonly T[], order: WorkOrder, view: (x: T) => Startable): T[] {
  const sorted = orderWork(items, order, (x) => {
    const v = view(x);
    return { pr: v.pr, repo: v.repo, opened: when(v.pr.createdAt ?? "", v.firstSeen), updated: when(v.pr.updatedAt, v.firstSeen) };
  });
  return forcedFirst(sorted, (x) => view(x).forced);
}
