import { stackOrder, type StackPr } from "./stack.ts";

/**
 * Which pull request the crew takes first:
 * - oldest: the one opened (first seen) longest ago. The default.
 * - newest: the one opened last.
 * - stale: the one that went longest without activity, so the least recently updated first.
 * - recent: the one with the latest activity first.
 */
export const WORK_ORDERS = ["oldest", "newest", "stale", "recent"] as const;
export type WorkOrder = (typeof WORK_ORDERS)[number];

/** What the order needs to know about one piece of work: its pull request and two moments, in milliseconds. */
export interface WorkTimes {
  pr: StackPr;
  /** Which repository it belongs to: stacks are only ever inside one. */
  repo: string;
  /** When it was opened, or first seen by the crew. */
  opened: number;
  /** The last activity on it. */
  updated: number;
}

/**
 * The work in the order asked for. Ties go to the lower number. Within a repository a pull request never comes
 * before the one it sits on: each stack still goes bottom up, taking the places its members would have had.
 */
export function orderWork<T>(items: readonly T[], order: WorkOrder, times: (item: T) => WorkTimes): T[] {
  const key = (t: WorkTimes): number => (order === "oldest" ? t.opened : order === "newest" ? -t.opened : order === "stale" ? t.updated : -t.updated);
  const sorted = items
    .map((item) => ({ item, t: times(item) }))
    .sort((a, b) => key(a.t) - key(b.t) || a.t.repo.localeCompare(b.t.repo) || a.t.pr.number - b.t.pr.number);
  // Per repository, the stack rule over what the sort chose, then back into the slots that repository held.
  const byRepo = new Map<string, typeof sorted>();
  for (const s of sorted) byRepo.set(s.t.repo, [...(byRepo.get(s.t.repo) ?? []), s]);
  const fixed = new Map<string, T[]>();
  for (const [repo, list] of byRepo) {
    const byNumber = new Map(list.map((s) => [s.t.pr.number, s.item]));
    fixed.set(repo, stackOrder(list.map((s) => s.t.pr)).map((p) => byNumber.get(p.number)!));
  }
  const next = new Map<string, number>();
  return sorted.map((s) => {
    const i = next.get(s.t.repo) ?? 0;
    next.set(s.t.repo, i + 1);
    return fixed.get(s.t.repo)![i]!;
  });
}

/** A pull request the user told the crew to leave alone: marked by hand, or carrying one of the skip labels. */
export function handsOff(o: { marked: boolean; labels: readonly string[]; skipLabels: readonly string[] }): "marked" | "label" | undefined {
  if (o.marked) return "marked";
  const skip = new Set(o.skipLabels.map((l) => l.toLowerCase()));
  return o.labels.some((l) => skip.has(l.toLowerCase())) ? "label" : undefined;
}
