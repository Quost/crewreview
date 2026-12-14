import { parseMarker } from "./markers.ts";

/** A review or comment already on the pull request, as far as this decision needs it. */
export interface HostReview {
  author: string;
  body: string;
  /** Review state; unset for a conversation comment. */
  state?: "approved" | "changes_requested" | "commented" | "dismissed" | "pending";
}

export interface HeadCoverageInput {
  head: string;
  /** The account this crew posts as. */
  me: string;
  /** This crew would be allowed to approve: approving is on and the account isn't the pull request's author. */
  canApprove: boolean;
  /** Reviews and comments on the pull request, from every account. */
  posted: readonly HostReview[];
}

/**
 * Whether the pull request's head is already covered, so this crew has nothing to add. Crews of several people can
 * share one pull request, and they should complement each other:
 * - a review of mine on this head always covers it;
 * - a teammate's crew review that approved or requested changes covers it (nothing is left to decide);
 * - a teammate's crew review that only commented covers it unless I can approve: an account that can't (the author's,
 *   or one with approving off) must not keep the one that can from giving the approval.
 * Only Crewreview's own hidden marker counts; anyone can type text, and a marker is no proof, but the worst a forged one
 * does is skip a review a person can still ask for with `force`.
 */
export function headCovered(i: HeadCoverageInput): boolean {
  const me = i.me.toLowerCase();
  const mates = i.posted.filter((r) => {
    const m = parseMarker(r.body);
    return m?.kind === "review" && m.ref === i.head;
  });
  if (mates.length === 0) return false;
  if (mates.some((r) => r.author.toLowerCase() === me)) return true;
  if (mates.some((r) => r.state === "approved" || r.state === "changes_requested")) return true;
  return !i.canApprove;
}
