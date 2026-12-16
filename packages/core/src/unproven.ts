// Running an agent that hasn't passed Crewreview's read-only proof, because the person chose to. The choice is theirs,
// but it is narrow: only for reading (reviews and the verifier), never for writing code, and never for an agent that
// has no read-only lock at all. Decided here, so the rule can't drift between the daemon, the CLI and the dashboard.

/** What the proof says about an agent that would review: see `reviewable` in the engine. */
export type ProofState = "ok" | "not-read-only" | "needs-conformance" | "failed-conformance";

export type ReviewDecision =
  /** Proven, or trusted by its flags: runs as always. */
  | "run"
  /** Not proven, or failed the proof, and the person allowed it by name: runs, and says so wherever it shows. */
  | "run-unproven"
  /** Not allowed: the proof is missing or failed and nobody allowed it, or the agent has no read-only lock. */
  | "blocked";

/** Whether an agent may review, given what its proof says and whether the person allowed it without one. */
export function reviewDecision(state: ProofState, allowedUnproven: boolean): ReviewDecision {
  if (state === "ok") return "run";
  // No lock at all is not a missing proof: there is nothing to prove, so it is never allowed.
  if (state === "not-read-only") return "blocked";
  return allowedUnproven ? "run-unproven" : "blocked";
}

/** An agent id as it is written in `harness.unproven`: the same pattern as the agent ids themselves. */
export const UNPROVEN_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;
