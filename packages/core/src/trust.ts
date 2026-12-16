import { classifyFailingChecks } from "./ci.ts";
import type { CiState, Finding, LensResult } from "./model.ts";
import { unreviewedFiles } from "./verdict.ts";

/**
 * Two questions, answered apart, by code from what happened, never by the model.
 *
 * Review confidence (`level`, `reasons`): can the review itself be relied on? It depends on the review only.
 * - trusted: every lens finished, every changed file was read, the verifier ran.
 * - partial: the review is honest but not whole. Read what it says it didn't cover.
 * - untrusted: the change is too large for a review to stand for it.
 *
 * Merge readiness (`merge`): can the change go in? It depends on CI and on what the review left open.
 * - ready: CI is green or absent, nothing blocker or major is open.
 * - attention: something to look at first: a major open, CI not done, or red on checks that look unrelated.
 * - blocked: a blocker is open, or CI is red on a check that may be about the change.
 *
 * A red CI says nothing about how well the review read the change, so it only moves `merge`.
 */
export type TrustLevel = "trusted" | "partial" | "untrusted";
export type MergeLevel = "ready" | "attention" | "blocked";

/** Why the review itself is less than whole. */
export type TrustReason = "too-large" | "lens-failed" | "files-unread" | "verifier-missing" | "verifier-skipped" | "some-lenses";

/** Why the change may not be ready to merge. */
export type MergeReason = "blocker-open" | "major-open" | "ci-red" | "ci-red-unrelated" | "ci-pending";

export interface TrustInput {
  /** Every finding still in the code, the ones already discussed included. */
  findings: readonly Pick<Finding, "severity">[];
  lenses: readonly LensResult[];
  ci: CiState;
  /** Names of the checks that failed, when CI is red. */
  ciFailing?: readonly string[];
  changedLines: number;
  /** Above this, no review stands for the change. */
  maxChangedLines: number;
  verifierRan: boolean;
  /** The verifier was left out on purpose (only nits past the cap), not one that failed to run. */
  verifierSkipped?: boolean;
  /** Only some lenses were asked for. */
  partial: boolean;
}

export interface MergeReadiness {
  level: MergeLevel;
  reasons: MergeReason[];
  /** The checks that failed, when CI is red. */
  failing: string[];
}

export interface Trust {
  level: TrustLevel;
  reasons: TrustReason[];
  merge: MergeReadiness;
}

export function trustLevel(i: TrustInput): Trust {
  return { ...reviewConfidence(i), merge: mergeReadiness(i) };
}

function reviewConfidence(i: TrustInput): { level: TrustLevel; reasons: TrustReason[] } {
  if (i.changedLines > i.maxChangedLines) return { level: "untrusted", reasons: ["too-large"] };
  const partial: TrustReason[] = [];
  if (i.lenses.some((l) => l.status === "failed" || l.status === "hallucinated" || (l.coverage === "partial" && l.uncovered.length === 0))) partial.push("lens-failed");
  if (unreviewedFiles(i.lenses).length) partial.push("files-unread");
  if (!i.verifierRan) partial.push(i.verifierSkipped ? "verifier-skipped" : "verifier-missing");
  if (i.partial) partial.push("some-lenses");
  return partial.length ? { level: "partial", reasons: partial } : { level: "trusted", reasons: [] };
}

function mergeReadiness(i: TrustInput): MergeReadiness {
  const blocked: MergeReason[] = [];
  const attention: MergeReason[] = [];
  const failing = i.ci === "red" ? [...(i.ciFailing ?? [])] : [];
  if (i.findings.some((f) => f.severity === "blocker")) blocked.push("blocker-open");
  if (i.ci === "red") {
    if (classifyFailingChecks(failing).probablyUnrelated) attention.push("ci-red-unrelated");
    else blocked.push("ci-red");
  }
  if (i.findings.some((f) => f.severity === "major")) attention.push("major-open");
  if (i.ci === "running" || i.ci === "unknown") attention.push("ci-pending");
  if (blocked.length) return { level: "blocked", reasons: [...blocked, ...attention], failing };
  return { level: attention.length ? "attention" : "ready", reasons: attention, failing };
}
