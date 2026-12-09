import { handsOff } from "./order.ts";
import { reviewEligibility, type Eligibility, type EligibilityInput, type ReviewRules, type SkipReason } from "./eligibility.ts";

/** Everything the crew weighs before it reviews a pull request: the rules' input, and what you told it by hand. */
export interface DecisionInput extends EligibilityInput {
  /** You marked this pull request (leave it alone). */
  marked: boolean;
  /** The labels that keep the crew away from a pull request (the attendant's skip labels). */
  handsOffLabels: readonly string[];
  /** You asked for this head to be reviewed now: only the soft waits are skipped. */
  reviewNow?: boolean;
}

/** The waits "review now" skips: the crew is only being patient, or nobody asked yet. Everything else stays. */
export const SOFT_WAITS: readonly SkipReason[] = ["settling", "ci-running", "not-asked", "too-many-failures"];

/** The rules with their soft waits taken out. A red CI, a conflict, a draft or a closed pull request still stop it. */
export function withoutSoftWaits(rules: ReviewRules): ReviewRules {
  return {
    ...rules,
    settleMs: 0,
    ciMaxWaitMs: 0,
    maxFailures: Number.POSITIVE_INFINITY,
    trigger: "all",
    // "only green" waits for a running CI without a limit; red still stops it.
    ci: rules.ci === "passing" ? "not-failing" : rules.ci,
  };
}

/**
 * Should the crew review this pull request now? The one decision the daemon, the preview and the review queue share:
 * your hand-off first, then the rules. `ci` is read only when it can change the answer (see `needsCiNow`).
 */
export function decideReview(i: DecisionInput): Eligibility {
  const off = handsOff({ marked: i.marked, labels: i.pr.labels, skipLabels: i.handsOffLabels });
  if (off) return { eligible: false, reason: off === "marked" ? "hands-off" : "label" };
  return reviewEligibility(i.reviewNow ? { ...i, rules: withoutSoftWaits(i.rules) } : i);
}

/** Whether to ask the host for CI: everything else says yes, and the rules look at CI. */
export function needsCiNow(first: Eligibility, rules: ReviewRules, reviewNow = false): boolean {
  const r = reviewNow ? withoutSoftWaits(rules) : rules;
  return first.eligible && (r.ciMaxWaitMs > 0 || r.ci !== "any");
}

/** Whether "review now" can do something for a pull request with this decision. */
export function canReviewNow(d: Eligibility): boolean {
  return d.eligible || SOFT_WAITS.includes(d.reason);
}

/**
 * When the crew looks at a waiting pull request again, if that's known: a head settles after the settle time, and
 * the crew stops waiting for a running CI after its limit. Other reasons end by something happening, not by time.
 */
export function reconsiderAt(reason: SkipReason, i: Pick<EligibilityInput, "firstSeenAt" | "rules">): number | undefined {
  if (reason === "settling") return i.firstSeenAt + i.rules.settleMs;
  if (reason === "ci-running" && i.rules.ci !== "passing" && i.rules.ciMaxWaitMs > 0) return i.firstSeenAt + i.rules.ciMaxWaitMs;
  return undefined;
}

/** The pull requests you asked for first, then the rest, each part in the order it came. */
export function forcedFirst<T>(items: readonly T[], forced: (item: T) => boolean): T[] {
  return [...items.filter(forced), ...items.filter((x) => !forced(x))];
}
