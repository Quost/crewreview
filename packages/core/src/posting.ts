import type { ThreadCaps } from "./goals.ts";
import { SEVERITIES, type Finding, type Severity } from "./model.ts";

/** Why a finding the review produced isn't posted as its own comment. */
export type LeftOutReason = "already-raised" | "over-nit-cap" | "over-minor-cap" | "unconfirmed" | "no-evidence" | "unread" | "verifier" | "over-thread-cap";

/** One line of the summary: how many findings were left out for one reason. */
export interface LeftOut {
  reason: LeftOutReason;
  count: number;
  /** How many of each severity, most severe first; only severities that occur. Absent when unknown. */
  severities?: { severity: Severity; count: number }[];
  /** For over-nit-cap and over-minor-cap: how many may go inline. */
  cap?: number;
}

export interface PostPlanInput {
  /** Fresh findings: not covered by the discussion. */
  findings: readonly Finding[];
  /** Findings the discussion already raised; they still count in the verdict. */
  repeated: readonly Finding[];
  /** At most this many nits get their own comment. */
  maxNits: number;
  /** At most this many minors get their own comment; the rest are listed in the summary. Unset: no limit. */
  maxMinors?: number;
  /** Ask low-confidence findings the verifier didn't confirm as questions in the summary. Off: they are left out and counted. */
  askUnconfirmed?: boolean;
  /** Findings the verifier dropped after checking the code. */
  verifierDropped: number;
  /** Findings dropped for citing a file or line that doesn't exist. */
  droppedByEvidence: number;
  /** Findings on files their own lens said it couldn't read. */
  droppedUnread: number;
  /** Limits on inline threads beyond the nit cap. Unset: everything that matters is posted. */
  caps?: ThreadCaps;
}

export interface PostPlan {
  /** Commented on their line, or listed as outside the diff. */
  posted: Finding[];
  /** Low confidence and not confirmed, with askUnconfirmed on: asked as questions in the summary, not stated on a line. */
  unconfirmed: Finding[];
  /** Nits past the cap: listed once in the summary. */
  extraNits: Finding[];
  /** Minors past the cap: listed once in the summary. Blockers and majors are never capped. */
  extraMinors: Finding[];
  /** Past a thread limit: listed as one line in the summary, never dropped from the verdict. */
  extraThreads: Finding[];
  /** Raised before and still in the code (blocker, major and minor), as one line each. */
  stillOpen: Finding[];
  /** What the post doesn't comment on, one entry per reason, in a fixed order. Empty reasons are left out. */
  leftOut: LeftOut[];
}

/**
 * Which findings go past the thread limits. Blockers always get their thread. Majors and minors are cut to their own
 * limit, then the total (blockers included) takes the most severe first; within a severity, the order they came in.
 */
export function overThreadCaps(findings: readonly Finding[], caps: ThreadCaps = {}): Finding[] {
  const limit = (n: number | undefined) => (n === undefined ? Number.POSITIVE_INFINITY : Math.max(0, n));
  const per: Partial<Record<Severity, number>> = { major: limit(caps.major), minor: limit(caps.minor) };
  const seen: Partial<Record<Severity, number>> = {};
  const over = new Set<Finding>();
  const kept: Finding[] = [];
  for (const f of findings) {
    const n = (seen[f.severity] = (seen[f.severity] ?? 0) + 1);
    if (n > (per[f.severity] ?? Number.POSITIVE_INFINITY)) over.add(f);
    else kept.push(f);
  }
  let room = limit(caps.total) - kept.filter((f) => f.severity === "blocker").length;
  for (const severity of SEVERITIES) {
    if (severity === "blocker") continue;
    for (const f of kept.filter((k) => k.severity === severity)) {
      if (room > 0) room--;
      else over.add(f);
    }
  }
  return findings.filter((f) => over.has(f));
}

function bySeverity(list: readonly Finding[]): { severity: Severity; count: number }[] {
  return SEVERITIES.map((severity) => ({ severity, count: list.filter((f) => f.severity === severity).length })).filter((s) => s.count > 0);
}

/**
 * Decide what a review posts and count what it leaves out, so a re-review says what it didn't repeat instead of
 * looking like it found less. Nothing is decided by the model here: the cap, the confidence and the discussion do.
 */
export function planPost(i: PostPlanInput): PostPlan {
  const cap = Math.max(0, i.maxNits);
  // Past the cap, nits are listed once in the summary instead of each getting a comment: they're the noise.
  const extraNits = i.findings.filter((f) => f.severity === "nit").slice(cap);
  const extra = new Set(extraNits);
  // A finding its lens marked low confidence and the verifier didn't confirm is a guess: left out and counted, unless
  // the setting asks for the old behavior (a question in the summary). One the verifier checked is stated as usual.
  const guesses = i.findings.filter((f) => f.confidence === "low" && !extra.has(f) && (i.askUnconfirmed || !f.verification));
  const unconfirmed = i.askUnconfirmed ? guesses : [];
  const unconfirmedLeftOut = i.askUnconfirmed ? 0 : guesses.length;
  const asked = new Set(guesses);
  const minorCap = Math.max(0, i.maxMinors ?? Number.POSITIVE_INFINITY);
  const extraMinors = i.findings.filter((f) => f.severity === "minor" && !asked.has(f)).slice(minorCap);
  const extraMin = new Set(extraMinors);
  const fresh = i.findings.filter((f) => !extra.has(f) && !asked.has(f) && !extraMin.has(f));
  const extraThreads = overThreadCaps(fresh, i.caps);
  const over = new Set(extraThreads);
  const posted = fresh.filter((f) => !over.has(f));
  const stillOpen = i.repeated.filter((f) => f.severity !== "nit");

  const leftOut: LeftOut[] = [];
  if (i.repeated.length) leftOut.push({ reason: "already-raised", count: i.repeated.length, severities: bySeverity(i.repeated) });
  if (extraNits.length) leftOut.push({ reason: "over-nit-cap", count: extraNits.length, cap });
  if (extraMinors.length) leftOut.push({ reason: "over-minor-cap", count: extraMinors.length, cap: minorCap });
  if (extraThreads.length) leftOut.push({ reason: "over-thread-cap", count: extraThreads.length, severities: bySeverity(extraThreads) });
  if (i.droppedByEvidence > 0) leftOut.push({ reason: "no-evidence", count: i.droppedByEvidence });
  if (unconfirmedLeftOut > 0) leftOut.push({ reason: "unconfirmed", count: unconfirmedLeftOut });
  if (i.droppedUnread > 0) leftOut.push({ reason: "unread", count: i.droppedUnread });
  if (i.verifierDropped > 0) leftOut.push({ reason: "verifier", count: i.verifierDropped });
  return { posted, unconfirmed, extraNits, extraMinors, extraThreads, stillOpen, leftOut };
}
