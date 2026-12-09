import type { QueueItem, QueueRepo } from "./api.ts";

export type QueueFilter = "all" | "queued" | "skipped" | "reviewed";
export const QUEUE_FILTERS: QueueFilter[] = ["all", "queued", "skipped", "reviewed"];

/** Which filter a pull request belongs to: a review that's running counts as queued, it's the head of the line. */
export const inFilter = (p: QueueItem, f: QueueFilter): boolean => f === "all" || (f === "queued" ? p.state === "queued" || p.state === "reviewing" : p.state === f);

export function countByFilter(repos: readonly QueueRepo[]): Record<QueueFilter, number> {
  const out: Record<QueueFilter, number> = { all: 0, queued: 0, skipped: 0, reviewed: 0 };
  for (const r of repos) for (const p of r.pulls) for (const f of QUEUE_FILTERS) if (inFilter(p, f)) out[f]++;
  return out;
}

/** The repositories with something running or waiting first (the one with the earliest place leads), the rest by name. */
export function sortRepos(repos: readonly QueueRepo[]): QueueRepo[] {
  const lead = (r: QueueRepo) => Math.min(...r.pulls.map((p) => (p.state === "reviewing" ? 0 : (p.position ?? Infinity))), Infinity);
  return [...repos].sort((a, b) => lead(a) - lead(b) || a.repo.localeCompare(b.repo));
}

/** The user's words for why a pull request isn't in line, as translation key and values. */
export function whyKey(p: QueueItem): string {
  if (p.state === "reviewing") return "web.queue.why.reviewing";
  if (p.state === "queued") return p.forced ? "web.queue.why.queuedNow" : "web.queue.why.queued";
  if (p.state === "reviewed") return "web.queue.why.already-reviewed";
  return `web.queue.why.${p.reason ?? "closed"}`;
}
