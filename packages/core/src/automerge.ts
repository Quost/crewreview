import type { CiState } from "./model.ts";

/** How a pull request the crew finds ready is merged; `off` leaves merging to you. */
export type AutoMergeMethod = "off" | "squash" | "merge" | "rebase";

export const AUTO_MERGE_METHODS: readonly AutoMergeMethod[] = ["off", "squash", "merge", "rebase"];

/** What's known about one of your pull requests when the crew decides whether to let the host merge it. */
export interface AutoMergeInput {
  method: AutoMergeMethod;
  /** Your login: your own reviews don't count as approval. */
  me: string;
  pr: { draft: boolean; fromFork: boolean; conflicts?: boolean; author: string; headSha: string };
  /** It sits on another open pull request: the bottom of the stack goes first, the rest follow once it lands. */
  stacked: boolean;
  /** The attendant has nothing left to do on it: no new item, none in flight, none waiting on you. */
  attendIdle: boolean;
  threads: { resolvable: boolean; resolved: boolean }[];
  /** `commitId`: the commit a review was given on, when the host says (GitHub does, GitLab doesn't). */
  reviews: { author: string; authorIsBot?: boolean; state: string; submittedAt?: string; commitId?: string }[];
  ci: CiState;
  /** The head has been around long enough that no CI (`none`) means no CI, not checks still being registered. */
  ciSettled: boolean;
  /** The host already merges it on its own when its checks pass. */
  enabled: boolean;
  /** The crew turned it on (not you), so the crew may turn it off again. */
  enabledByCrew: boolean;
  /** You told the crew to leave this pull request alone: it never turns auto-merge on, and takes back what it turned on. */
  handsOff?: boolean;
}

export type AutoMergeBlock = "hands-off" | "off" | "not-yours" | "draft" | "fork" | "stacked" | "busy" | "threads" | "changes-requested" | "no-approval" | "conflicts" | "ci-red" | "ci-pending";

/** CI states the host's auto-merge may wait on. Anything else, or no CI on a head just pushed, isn't known yet. */
const CI_OK: readonly CiState[] = ["green", "green-with-warnings", "running"];

export type AutoMergeDecision =
  | { action: "enable"; method: Exclude<AutoMergeMethod, "off"> }
  /** Something reopened after the crew turned it on: a new thread, a change request, a conflict, a red CI. */
  | { action: "disable"; why: AutoMergeBlock }
  | { action: "none"; why?: AutoMergeBlock };

/** What a host says about one review, as far as the verdict of a person is concerned. */
export interface ReviewSay {
  author: string;
  authorIsBot?: boolean;
  state: string;
  submittedAt?: string;
  commitId?: string;
}

/** A person's standing on a pull request: `stale` is an approval given on an older commit. */
export type ReviewVerdict = "approved" | "changes_requested" | "dismissed" | "stale";

/**
 * Each person's latest say that counts: an approval or a change request (a dismissal takes back either). Comments
 * don't replace either. Bots and the logins in `skip` (you, or the author) don't count. An approval given on an
 * older commit isn't one for this head: the code changed since that person looked.
 */
export function reviewVerdicts(reviews: readonly ReviewSay[], skip: readonly string[], head: string): Map<string, ReviewVerdict> {
  const skipped = new Set(skip.map((s) => s.toLowerCase()));
  const latest = new Map<string, { state: ReviewVerdict; at: string }>();
  for (const r of reviews) {
    const who = r.author.toLowerCase();
    if (!who || skipped.has(who) || r.authorIsBot) continue;
    if (r.state !== "approved" && r.state !== "changes_requested" && r.state !== "dismissed") continue;
    const at = r.submittedAt ?? "";
    const prev = latest.get(who);
    if (!prev || at >= prev.at) latest.set(who, { state: r.state === "approved" && r.commitId && r.commitId !== head ? "stale" : r.state, at });
  }
  return new Map([...latest].map(([who, v]) => [who, v.state]));
}

/** Why the pull request isn't ready to merge yet, or undefined when it is. */
export function autoMergeBlock(i: AutoMergeInput): AutoMergeBlock | undefined {
  const me = i.me.toLowerCase();
  if (i.handsOff) return "hands-off";
  if (i.method === "off") return "off";
  if (i.pr.author.toLowerCase() !== me) return "not-yours";
  if (i.pr.draft) return "draft";
  if (i.pr.fromFork) return "fork";
  if (i.stacked) return "stacked";
  if (i.pr.conflicts === true) return "conflicts";
  if (i.ci === "red") return "ci-red";
  if (!(CI_OK.includes(i.ci) || (i.ci === "none" && i.ciSettled))) return "ci-pending";
  if (i.threads.some((t) => t.resolvable && !t.resolved)) return "threads";
  const v = [...reviewVerdicts(i.reviews, [me], i.pr.headSha).values()];
  if (v.includes("changes_requested")) return "changes-requested";
  if (!v.includes("approved")) return "no-approval";
  if (!i.attendIdle) return "busy";
  return undefined;
}

/**
 * Whether to turn on the host's auto-merge for one of your pull requests. It goes on when the pull request is round:
 * not a draft, the bottom of its stack, no open thread, approved on this head by a person other than you with no
 * change request standing, no conflict, CI green or running (or none at all), and nothing left for the attendant.
 * CI may still be running: the host merges only once the required checks pass. It goes off again, only when the
 * crew turned it on, if one of those stops holding, or the setting is turned off.
 */
export function autoMergeDecision(i: AutoMergeInput): AutoMergeDecision {
  const why = autoMergeBlock(i);
  if (!why) return i.enabled ? { action: "none" } : { action: "enable", method: i.method as Exclude<AutoMergeMethod, "off"> };
  // The attendant working on it isn't a reason to undo: it pushes, and the host waits for the new checks anyway.
  const undo = why !== "busy" && why !== "ci-pending";
  if (i.enabled && i.enabledByCrew && undo) return { action: "disable", why };
  return { action: "none", why };
}
