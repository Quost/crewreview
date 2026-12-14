/**
 * What you thought of one finding: it helped, or it was noise. Kept on this machine only, to see which lenses and
 * which harnesses earn their place. Nothing here is sent anywhere.
 */
export const FEEDBACK_VALUES = ["useful", "noise"] as const;
export type FeedbackValue = (typeof FEEDBACK_VALUES)[number];

export function isFeedbackValue(v: unknown): v is FeedbackValue {
  return (FEEDBACK_VALUES as readonly unknown[]).includes(v);
}

/** One finding's feedback, with what it's counted by. */
export interface FeedbackRow {
  /** The lens (or role) that reported the finding first. */
  lens: string;
  /** The harness that ran that lens. */
  harness: string;
  value: FeedbackValue;
  /** When it was given, ms. */
  at: number;
}

export interface FeedbackCount {
  key: string;
  useful: number;
  noise: number;
}

export interface FeedbackSummary {
  /** Start of the window in ms, null for all time. */
  since: number | null;
  useful: number;
  noise: number;
  byLens: FeedbackCount[];
  byHarness: FeedbackCount[];
}

function group(rows: readonly FeedbackRow[], key: (r: FeedbackRow) => string): FeedbackCount[] {
  const m = new Map<string, FeedbackCount>();
  for (const r of rows) {
    const k = key(r) || "?";
    const c = m.get(k) ?? { key: k, useful: 0, noise: 0 };
    c[r.value]++;
    m.set(k, c);
  }
  // Most feedback first: the lines with something to say. Ties by name, so the order never jumps.
  return [...m.values()].sort((a, b) => b.useful + b.noise - (a.useful + a.noise) || a.key.localeCompare(b.key));
}

/** Count feedback given since `since` (ms, null for all of it), per lens and per harness. */
export function summarizeFeedback(rows: readonly FeedbackRow[], since: number | null): FeedbackSummary {
  const kept = rows.filter((r) => isFeedbackValue(r.value) && (since === null || r.at >= since));
  return {
    since,
    useful: kept.filter((r) => r.value === "useful").length,
    noise: kept.filter((r) => r.value === "noise").length,
    byLens: group(kept, (r) => r.lens),
    byHarness: group(kept, (r) => r.harness),
  };
}
