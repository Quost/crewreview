import type { ExistingComment } from "./dedupe.ts";
import { findingText, parseMarker } from "./markers.ts";
import { SEVERITIES, type Severity } from "./model.ts";

/** What became of a finding an earlier review raised. */
export type EarlierStatus = "fixed" | "still-open" | "no-longer-applies";

/** A finding an earlier review of this change posted, read back from its comment. */
export interface EarlierFinding {
  severity: Severity;
  path: string;
  line: number;
  title: string;
  /** The author or a person closed the thread. */
  resolved: boolean;
  /** This review raised it again (a finding of its own matched the thread). */
  refound: boolean;
}

export interface EarlierOutcome extends EarlierFinding {
  status: EarlierStatus;
}

/**
 * The earlier blockers, majors and minors among the discussion: Crewreview's own finding comments that carry their
 * severity in the marker. Older comments without it, nits and conversation comments aren't listed.
 */
export function earlierFindings(threads: readonly ExistingComment[], refound: ReadonlySet<ExistingComment> = new Set()): EarlierFinding[] {
  const out: EarlierFinding[] = [];
  for (const t of threads) {
    const m = parseMarker(t.body);
    if (m?.kind !== "finding" || !m.severity || m.severity === "nit" || t.path === undefined) continue;
    const first = findingText(t.body).split("\n")[0] ?? "";
    const title = first.replace(/^[\s*_]+|[\s*_]+$/g, "").slice(0, 140);
    out.push({ severity: m.severity, path: t.path, line: t.line ?? 1, title, resolved: t.resolved, refound: refound.has(t) });
  }
  return out;
}

export interface EarlierContext {
  /** Files the change since the last review touched. Unset: there was no delta (a first or full read). */
  deltaPaths?: ReadonlySet<string>;
  /** The review only read the delta closely, so not seeing a point again proves little. */
  deltaFirst: boolean;
  /** Files the change no longer has (deleted, or back to the base). */
  gonePaths: ReadonlySet<string>;
}

/**
 * Decide, from the threads, the delta and what this review found, what happened to each earlier finding. The model
 * isn't asked: a closed thread is fixed; a finding raised again is still open; a file that left the change makes it
 * moot; code the delta touched and no review raised again was addressed; code nobody touched stays open after a
 * delta-first read (it wasn't looked at again), and no longer applies after a full read that didn't raise it.
 */
export function classifyEarlier(earlier: readonly EarlierFinding[], ctx: EarlierContext): EarlierOutcome[] {
  return earlier.map((e): EarlierOutcome => {
    let status: EarlierStatus;
    if (e.resolved) status = "fixed";
    else if (e.refound) status = "still-open";
    else if (ctx.gonePaths.has(e.path)) status = "no-longer-applies";
    else if (ctx.deltaPaths?.has(e.path)) status = "fixed";
    else status = ctx.deltaFirst ? "still-open" : "no-longer-applies";
    return { ...e, status };
  });
}

const STATUS_ORDER: EarlierStatus[] = ["still-open", "fixed", "no-longer-applies"];

/** Most severe first within each status; still open before fixed before no longer applies. */
export function sortEarlier(list: readonly EarlierOutcome[]): EarlierOutcome[] {
  return [...list].sort(
    (a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.path.localeCompare(b.path) || a.line - b.line,
  );
}
