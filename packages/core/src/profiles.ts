import type { ContextSize, GoalSpec, ThreadCaps, VerifyScope } from "./goals.ts";
import { planFromGoals } from "./goals.ts";
import { mergeLabels, type LabelOverrides, type SeverityStyle } from "./labels.ts";
import type { Severity } from "./model.ts";
import type { VerdictPolicy } from "./verdict.ts";

/**
 * How much a review does, and how much it takes to approve:
 * - fast: the lenses without the contracts and docs ones, and a verifier that only confirms, lowers or drops. Cheapest.
 * - standard: every lens, a verifier that weighs severity both ways with proof. The default.
 * - gate: standard, and an approval only when the review is trusted (every file read, nothing left out, CI green).
 * - lean: every lens, but two agents instead of one per lens (code, design), and the verifier only for blocker and major findings.
 * - solo: every lens in one agent that reads the change once, and the same verifier rule. Cheapest.
 */
export const REVIEW_PROFILES = ["fast", "standard", "gate", "lean", "solo"] as const;
export type ReviewProfile = (typeof REVIEW_PROFILES)[number];

export interface ReviewKnobs {
  profile: ReviewProfile;
  lenses: string[];
  verifierRaise: boolean;
  policy: VerdictPolicy;
  severityStyle: SeverityStyle;
  /** What was changed about the icons and names in posts (see review.labels). */
  labels: LabelOverrides;
  maxNits: number;
  /** At most this many minors get their own comment; the rest are listed in the summary. */
  maxMinors: number;
  /** Whether the verifier runs at all. */
  verifier: boolean;
  /** Unset: the profile decides (lean and solo check only serious findings). */
  verifyScope?: VerifyScope;
  /** Unset: the profile decides (lean and solo start a re-review from what changed). */
  deltaFirst?: boolean;
  context: ContextSize;
  threads: ThreadCaps;
}

/** What the profile decides when no setting says: lean and solo check only serious findings and start from the delta. */
export const profileVerifyScope = (profile: ReviewProfile): VerifyScope => (profile === "lean" || profile === "solo" ? "serious" : "all");
export const profileDeltaFirst = (profile: ReviewProfile): boolean => profile === "lean" || profile === "solo";

/** What a repository may set over the global settings; anything unset follows them. */
export interface RepoReviewKnobs {
  profile?: ReviewProfile;
  lenses?: string[];
  allowApprove?: boolean;
  requestChangesAt?: Severity | "never";
  requireTrusted?: boolean;
  /** Above this many changed lines, no automatic approval. */
  approveMaxChangedLines?: number;
  severityStyle?: SeverityStyle;
  labels?: LabelOverrides;
  maxNits?: number;
  maxMinors?: number;
  verify?: boolean;
  verifyScope?: VerifyScope;
  deltaFirst?: boolean;
  context?: ContextSize;
  threads?: ThreadCaps;
  verifierRaise?: boolean;
  /** This repository's own goals: what they set stands in for the global values, below its explicit ones. */
  goals?: GoalSpec;
}

/** What a plan means for one repository's review settings. */
function planKnobs(goals: GoalSpec): RepoReviewKnobs {
  const p = planFromGoals(goals);
  return { profile: p.profile, lenses: p.lenses, maxNits: p.maxNits, maxMinors: p.maxMinors, verify: p.verifier, verifierRaise: p.verifierRaise, verifyScope: p.verifyScope, deltaFirst: p.deltaFirst, context: p.context, threads: p.threads };
}

/** The repository's own values over its plan's; thread limits merge one by one. */
function mergeOwn(plan: RepoReviewKnobs, own: RepoReviewKnobs): RepoReviewKnobs {
  const threads = plan.threads || own.threads ? { ...plan.threads, ...defined(own.threads ?? {}) } : undefined;
  return { ...plan, ...defined(own), ...(threads ? { threads } : {}) };
}

const defined = <T extends object>(o: T): Partial<T> => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;

/** The settings one repository's reviews run with: its own over the global ones, then its profile on top. */
export function resolveReview(global: ReviewKnobs, own: RepoReviewKnobs = {}): ReviewKnobs {
  // The repository's own values, then what its goals set, then the global ones.
  const repo: RepoReviewKnobs = own.goals ? mergeOwn(planKnobs(own.goals), own) : own;
  const profile = repo.profile ?? global.profile;
  const lenses = repo.lenses ?? global.lenses;
  const policy: VerdictPolicy = {
    ...global.policy,
    ...(repo.allowApprove !== undefined ? { allowApprove: repo.allowApprove } : {}),
    ...(repo.requestChangesAt !== undefined ? { requestChangesAt: repo.requestChangesAt } : {}),
    ...(repo.requireTrusted !== undefined ? { requireTrusted: repo.requireTrusted } : {}),
    ...(repo.approveMaxChangedLines !== undefined ? { approveMaxChangedLines: repo.approveMaxChangedLines } : {}),
  };
  const out: ReviewKnobs = {
    profile,
    lenses,
    verifierRaise: repo.verifierRaise ?? global.verifierRaise,
    policy,
    severityStyle: repo.severityStyle ?? global.severityStyle,
    labels: mergeLabels(global.labels, repo.labels),
    maxNits: repo.maxNits ?? global.maxNits,
    maxMinors: repo.maxMinors ?? global.maxMinors,
    verifier: repo.verify ?? global.verifier,
    verifyScope: repo.verifyScope ?? global.verifyScope,
    deltaFirst: repo.deltaFirst ?? global.deltaFirst,
    context: repo.context ?? global.context,
    threads: repo.threads ?? global.threads,
  };
  if (profile === "fast") {
    // A repository that lists its lenses keeps them; the profile only trims the default set.
    if (!repo.lenses) out.lenses = lenses.filter((l) => l !== "contracts" && l !== "docs");
    out.verifierRaise = false;
  }
  // The profile decides what no setting says.
  out.verifyScope ??= profileVerifyScope(profile);
  out.deltaFirst ??= profileDeltaFirst(profile);
  if (profile === "gate" && repo.requireTrusted === undefined) out.policy = { ...out.policy, requireTrusted: true };
  return out;
}
