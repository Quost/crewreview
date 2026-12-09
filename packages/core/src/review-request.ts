/**
 * When the crew adds its own account as a requested reviewer, so people see it is on the pull request:
 * - off: never (the default; nothing changes).
 * - on-start: when it starts reviewing a head.
 * - on-queue: as soon as it sees a head it will review, before it starts.
 * Either way once per head: a push is a new head and asks again (a request goes away when the reviewer submits).
 */
export const REQUEST_SELF = ["off", "on-start", "on-queue"] as const;
export type RequestSelf = (typeof REQUEST_SELF)[number];

export type RequestMoment = "queue" | "start";

export interface RequestSelfInput {
  setting: RequestSelf;
  moment: RequestMoment;
  /** The account the reviews are posted as. */
  me: string;
  author: string;
  /** Who the host lists as asked already. */
  requestedReviewers: readonly string[];
  /** The crew already asked for this head. */
  askedForHead: boolean;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Whether the crew asks for itself now. A request at the queue also covers the start: it's once per head. */
export function shouldRequestSelf(i: RequestSelfInput): boolean {
  if (i.setting === "off" || !i.me) return false;
  if (i.setting === "on-start" && i.moment !== "start") return false;
  // The host refuses to ask the author to review their own pull request.
  if (same(i.me, i.author)) return false;
  if (i.askedForHead) return false;
  return !i.requestedReviewers.some((u) => same(u, i.me));
}

/** Who the attendant asks to look again after it answers: reviewers who commented, or everyone who reviewed. */
export const RE_REVIEW_WHO = ["commented", "all"] as const;
export type ReReviewWho = (typeof RE_REVIEW_WHO)[number];

export interface ReReviewReview {
  author: string;
  authorIsBot?: boolean;
  state: "approved" | "changes_requested" | "commented" | "dismissed" | "pending";
}

/**
 * The people to ask. "commented": reviewers whose last word asked for changes, as before. "all": anyone who left a
 * review. Always the people who wrote the items answered, never the crew's own account or a bot.
 */
export function reReviewTargets(i: { who: ReReviewWho; reviews: readonly ReReviewReview[]; askers: readonly string[]; me?: string }): string[] {
  const reviewers = i.reviews.filter((r) => !r.authorIsBot && (i.who === "all" ? r.state !== "pending" : r.state === "changes_requested")).map((r) => r.author);
  const out: string[] = [];
  for (const u of [...reviewers, ...i.askers]) {
    if (!u || /\[bot\]$/i.test(u) || (i.me && same(u, i.me)) || out.some((o) => same(o, u))) continue;
    out.push(u);
  }
  return out;
}
