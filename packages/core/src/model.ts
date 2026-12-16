/** Most severe first. The order is the ranking: index 0 is the most severe. */
export const SEVERITIES = ["blocker", "major", "minor", "nit"] as const;
export type Severity = (typeof SEVERITIES)[number];

export const CONFIDENCES = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

/** 0 is the most severe. */
export function severityRank(severity: Severity): number {
  return SEVERITIES.indexOf(severity);
}

/** True when `a` is at least as severe as `b`. */
export function atLeast(a: Severity, b: Severity): boolean {
  return severityRank(a) <= severityRank(b);
}

/** True when `a` is strictly less severe than `b`. */
export function lessSevere(a: Severity, b: Severity): boolean {
  return severityRank(a) > severityRank(b);
}

export function mostSevere(list: readonly Severity[]): Severity | undefined {
  let best: Severity | undefined;
  for (const s of list) if (best === undefined || atLeast(s, best)) best = s;
  return best;
}

export type VerifierAction = "confirm" | "downgrade" | "upgrade" | "drop" | "duplicate";

export interface Verification {
  action: VerifierAction;
  reason: string;
  /** Severity before a downgrade or an upgrade. */
  from?: Severity;
  /** For an upgrade: the place (path:line) that shows the impact. */
  evidence?: string;
  /** For a duplicate: the id of the finding it repeats. */
  of?: string;
}

export interface Finding {
  /** Stable within one review: F1, F2… */
  id: string;
  /** The lens that reported it first. */
  lens: string;
  /** Every lens that reported it (after dedupe). */
  lenses: string[];
  /** Repository-relative POSIX path. */
  path: string;
  line: number;
  endLine?: number;
  severity: Severity;
  title: string;
  body: string;
  evidence?: string;
  /** For blocker and major: what has to be true, what someone does, and the wrong result. */
  scenario?: string;
  suggestion?: string;
  /** A short id the model gives findings with one root cause, so they become one comment (see mergeByCause). */
  cause?: string;
  confidence: Confidence;
  /** Lowered by Crewreview itself, not the verifier: a blocker or major that came without a scenario. */
  capped?: { from: Severity; reason: "no-scenario" };
  verification?: Verification;
}

/**
 * A statement the review checked against the code: a claim the author made (in the description, a commit, a doc or a
 * decision record), or one of the project's written rules. "holds" and "fails" need the place that shows it.
 */
export type CheckStatus = "holds" | "fails" | "unverified";
export interface Check {
  kind: "claim" | "rule";
  /** The statement, short. */
  text: string;
  /** Where it was made: "pr", a commit, or a path. */
  source?: string;
  status: CheckStatus;
  /** path:line in the reviewed tree that shows it holds or fails. */
  evidence?: string;
  /** Lowered to "unverified" by Crewreview: the place it gave isn't a real line. */
  unproven?: boolean;
}

export type LensStatus = "ok" | "failed" | "hallucinated" | "skipped";

export interface Usage {
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
}

export interface LensResult {
  lens: string;
  harness: string;
  /** The seat that ran it, when the review job routes through seats. */
  seat?: string;
  model?: string;
  status: LensStatus;
  findings: Finding[];
  coverage: "full" | "partial";
  uncovered: string[];
  /** Claims and project rules the lens checked (the docs lens fills this). */
  checks?: Check[];
  durationMs: number;
  error?: string;
  usage?: Usage;
}

/** CI state of the reviewed head. `green-with-warnings`: an allowed-to-fail job failed. */
export type CiState = "green" | "green-with-warnings" | "running" | "red" | "none" | "unknown";

export type VerdictEvent = "approve" | "comment" | "request_changes";
