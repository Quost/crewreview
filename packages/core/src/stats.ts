// Statistics: what the crew did, counted from rows the store already keeps. Pure: rows in, numbers out.
import type { LensResult } from "./model.ts";
import { unreviewedFiles } from "./verdict.ts";

/** A review as the store keeps it, reduced to what counting needs. `updatedAt` is when it reached its status. */
export interface StatsReview {
  repo: string;
  number: number;
  status: string;
  event: string | null;
  findings: number;
  updatedAt: number;
  url?: string;
  /** When the review job started. */
  createdAt?: number;
  /** When the agents finished, before any wait in the inbox. Absent in rows saved before it was kept. */
  finishedAt?: number | null;
  /** When the crew first saw the head this review is about. */
  headSeenAt?: number | null;
  /** What the agents did, read from the review's report. */
  agent?: StatsAgentWork | null;
  /** How whole the review was, read from its report. Absent when the report is missing or unreadable. */
  quality?: ReviewQuality | null;
}

/** The quality signals of one review, from its report: what went wrong inside it, whether or not it was posted. */
export interface ReviewQuality {
  /** A lens ended failed or hallucinated. */
  failedLens: boolean;
  /** Changed files no lens read (`unreviewedFiles`). */
  unreadFiles: boolean;
  /** The verifier did not run: skipped on purpose or not run at all. */
  verifierNotRun: boolean;
  /** Findings the verifier dropped after checking the code. */
  verifierDropped: number;
  /** Findings dropped for lack of evidence (no real place in the diff). */
  droppedNoEvidence: number;
  /** Findings dropped because they sit on files their own lens said it couldn't read. */
  droppedUnread: number;
}

/** Quality counts over a set of reviews that have a report. */
export interface QualityCounts {
  /** Reviews with a readable report: the base of every share. */
  reviews: number;
  failedLens: number;
  unreadFiles: number;
  verifierNotRun: number;
  verifierDropped: number;
  droppedNoEvidence: number;
  droppedUnread: number;
  /** Shares of `reviews`, 0 to 1; null when there are no reviews to divide by. */
  share: { failedLens: number | null; unreadFiles: number | null; verifierNotRun: number | null };
}

/** The agent work of one review, from its report: lenses plus the verifier when it ran. */
export interface StatsAgentWork {
  runs: number;
  /** Summed duration of those runs, in ms. */
  ms: number;
  /** Cost in USD when the harnesses reported it, else null. */
  costUsd: number | null;
  /** When the report says the review finished (ms), if it says. */
  finishedAt: number | null;
}

/** What an attendant run saved, reduced to what counting needs (see `statsPayload`). */
export interface StatsPayload {
  items: { key: string; kind: string; fromCrew: boolean; createdAt: string }[];
  decisions: { key: string; action: string; reply: string }[];
  /** Keys whose reply went out. */
  replied: string[];
  /** Keys whose thread was resolved on the host. Absent in runs saved before this was kept. */
  resolved?: string[];
  harness?: string;
}

export interface StatsAttend {
  repo: string;
  number: number;
  status: string;
  commitSha: string | null;
  updatedAt: number;
  url?: string;
  /** When the run started. */
  createdAt?: number;
  /** When the agent finished, before any wait in the inbox. Absent in rows saved before it was kept. */
  finishedAt?: number | null;
  /** The agent named in what the run saved; set even when the payload is not read (only published runs read it). */
  harness?: string;
  payload: StatsPayload | null;
}

/** One item the attendant tracks on a pull request, in the state it is in now (not when it got there). */
export interface StatsItem {
  repo: string;
  number: number;
  status: string;
  updatedAt: number;
}

/** A pull request head the crew saw for the first time. */
export interface StatsHead {
  repo: string;
  number: number;
  firstSeen: number;
}

/** Minutes of a person's time one unit of work is worth. These are guesses, set in `[stats]`. */
export interface StatsMinutes {
  review: number;
  reply: number;
  fix: number;
  conflict: number;
}

export const DEFAULT_STATS_MINUTES: StatsMinutes = { review: 15, reply: 3, fix: 10, conflict: 10 };

/** The most days a period may span. */
export const MAX_STATS_DAYS = 3650;

export interface StatsInput {
  reviews: readonly StatsReview[];
  attends: readonly StatsAttend[];
  items: readonly StatsItem[];
  heads: readonly StatsHead[];
  now: number;
  /** Calendar days back, today included (1 is today); "all" for no limit. */
  days: number | "all";
  /** Only this repository. */
  repo?: string;
  minutes?: StatsMinutes;
}

export interface TimeSavedLine {
  key: keyof StatsMinutes;
  count: number;
  minutesEach: number;
  minutes: number;
}

/** One pull request's time, kept to name the shortest and the longest. */
export interface DurationExtreme {
  ms: number;
  repo: string;
  number: number;
  url: string | null;
}

/** Count, mean, median, 90th percentile (nearest rank), shortest and longest of a set of durations in ms. */
export interface DurationSummary {
  count: number;
  avgMs: number | null;
  medianMs: number | null;
  p90Ms: number | null;
  min: DurationExtreme | null;
  max: DurationExtreme | null;
}

/** One bar of the histogram: durations from `fromMin` (included) up to `toMin` (excluded); null is open ended. */
export interface DurationBucket {
  fromMin: number;
  toMin: number | null;
  count: number;
}

/** Bucket edges in minutes for the review duration histogram: <5, 5-10, 10-15, 15-20, 20-30, >30. */
export const HISTOGRAM_EDGES_MIN: readonly number[] = [5, 10, 15, 20, 30];

export interface StatsDay {
  /** Local date, YYYY-MM-DD. */
  day: string;
  /** Reviews that reached the host or your inbox that day (the ones with a duration). */
  reviewRuns: number;
  /** Median review duration of those, null when none. */
  reviewMedianMs: number | null;
  /** Answers published that day. */
  answers: number;
  answerMedianMs: number | null;
  reviews: number;
  replies: number;
  fixes: number;
  resolved: number;
  /** Estimated minutes saved that day. */
  minutes: number;
}

export interface Stats {
  days: number | "all";
  repo: string | null;
  /** Start of the period (local midnight), null for all time. */
  since: number | null;
  reviews: {
    /** Distinct pull requests with a review that reached the host or your inbox. */
    prs: number;
    posted: number;
    byVerdict: Record<string, number>;
    findingsPosted: number;
    failed: number;
  };
  attends: {
    /** Distinct pull requests with an answer published. */
    prs: number;
    /** Answers published: runs that reached the host. */
    answers: number;
    replies: number;
    threadsResolved: number;
    fixes: number;
    conflictRounds: number;
    ciRounds: number;
    /** Items now waiting on you. */
    leftToYou: number;
    gaveUp: number;
    failed: number;
  };
  runs: {
    reviews: number;
    attends: number;
    failures: number;
    /** Attendant runs by the harness named in what they saved. */
    byHarness: Record<string, { runs: number; failed: number }>;
  };
  headsSeen: number;
  durations: {
    /** Start of the review job to the agents finishing (the post, or the inbox). */
    review: DurationSummary;
    /** First sight of the head to the start of the review. */
    wait: DurationSummary;
    /** First sight of the head to the review posted. */
    lead: DurationSummary;
    /** Start of the attendant run to the agent finishing. */
    answer: DurationSummary;
    /** Start of the attendant run to the answer published. */
    answerPublished: DurationSummary;
    /** Review durations by bucket, always the same buckets. */
    histogram: DurationBucket[];
    /** Agent work per review, from reports; null when no review in the period has one. */
    agent: { reviews: number; runsPerReview: number; minutesPerReview: number; costUsd: number | null; costPerReview: number | null } | null;
  };
  /** Median time from a comment to the crew's answer; null when no answer has a known comment time. */
  response: { medianMs: number | null; samples: number };
  timeSaved: { minutes: number; lines: TimeSavedLine[] };
  /** Review quality signals, from the reports: overall, per repository and per day (days with reviews only). */
  quality: QualityCounts & { byRepo: (QualityCounts & { repo: string })[]; daily: (QualityCounts & { day: string })[] };
  /** One entry per day, oldest first: the period (at most the last 90 days), or 30 days for all time. */
  daily: StatsDay[];
}

/** The attendant's saved payload, read defensively: anything unexpected is left out, never thrown. */
export function statsPayload(json: string | null): StatsPayload | null {
  if (!json) return null;
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  const list = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter((e): e is Record<string, unknown> => typeof e === "object" && e !== null) : []);
  const strings = (x: unknown): string[] => (Array.isArray(x) ? x.filter((e): e is string => typeof e === "string") : []);
  return {
    items: list(o.items).map((i) => ({ key: String(i.key ?? ""), kind: String(i.kind ?? ""), fromCrew: i.fromCrew === true, createdAt: String(i.createdAt ?? "") })),
    decisions: list(o.decisions).map((d) => ({ key: String(d.key ?? ""), action: String(d.action ?? ""), reply: String(d.reply ?? "") })),
    replied: strings(o.replied),
    ...(Array.isArray(o.resolved) ? { resolved: strings(o.resolved) } : {}),
    ...(typeof o.harness === "string" && o.harness ? { harness: o.harness } : {}),
  };
}

/** Local midnight of the day `ms` falls on. */
export function startOfDay(ms: number): number {
  const d = new Date(ms);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Local date as YYYY-MM-DD. */
export function dayKey(ms: number): string {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** The start of a period of `days` calendar days ending today; null for "all". */
export function periodStart(days: number | "all", now: number): number | null {
  if (days === "all") return null;
  const d = new Date(startOfDay(now));
  d.setDate(d.getDate() - (days - 1));
  return d.getTime();
}

/** A period the user typed: a whole number of days up to MAX_STATS_DAYS, or "all". Anything else is undefined. */
export function parseStatsDays(v: unknown): number | "all" | undefined {
  if (v === "all") return "all";
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN;
  return Number.isInteger(n) && n >= 1 && n <= MAX_STATS_DAYS ? n : undefined;
}

/** A span of minutes as whole days, hours and minutes, and which of them to show: under an hour, under two days, or more. */
export function splitMinutes(total: number): { unit: "minutes" | "hours" | "days"; d: number; h: number; m: number } {
  const t = Math.max(0, Math.round(total));
  const d = Math.floor(t / 1440);
  const h = Math.floor((t % 1440) / 60);
  const m = t % 60;
  return { unit: t < 60 ? "minutes" : t < 2880 ? "hours" : "days", d, h, m };
}

/** Nearest-rank percentile (same definition as the technical report): the value at rank ceil(p/100 × n) of the sorted values. */
function nearestRank(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length, Math.max(1, Math.ceil((p / 100) * s.length))) - 1]!;
}

/** Count, mean (rounded), median, p90, shortest and longest. Ties for shortest or longest keep the first listed. */
export function summarizeDurations(samples: readonly DurationExtreme[]): DurationSummary {
  if (samples.length === 0) return { count: 0, avgMs: null, medianMs: null, p90Ms: null, min: null, max: null };
  const ms = samples.map((x) => x.ms);
  let min = samples[0]!;
  let max = samples[0]!;
  for (const x of samples) {
    if (x.ms < min.ms) min = x;
    if (x.ms > max.ms) max = x;
  }
  return { count: samples.length, avgMs: Math.round(ms.reduce((a, b) => a + b, 0) / ms.length), medianMs: median(ms), p90Ms: nearestRank(ms, 90), min, max };
}

/** Durations (ms) counted into minute buckets given by their upper edges; one more open bucket above the last edge. */
export function durationHistogram(ms: readonly number[], edgesMin: readonly number[] = HISTOGRAM_EDGES_MIN): DurationBucket[] {
  const buckets: DurationBucket[] = [];
  let from = 0;
  for (const e of edgesMin) (buckets.push({ fromMin: from, toMin: e, count: 0 }), (from = e));
  buckets.push({ fromMin: from, toMin: null, count: 0 });
  for (const v of ms) {
    const m = v / 60_000;
    const b = buckets.find((x) => x.toMin === null || m < x.toMin);
    if (b) b.count++;
  }
  return buckets;
}

/** The agent work in a review's report.json, read defensively; null when it has no lenses to count. */
export function reportAgentWork(json: string): StatsAgentWork | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.lenses)) return null;
  const num = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x >= 0 ? x : 0);
  const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {});
  let runs = 0;
  let ms = 0;
  let cost = 0;
  let hasCost = false;
  const add = (r: Record<string, unknown>) => {
    runs++;
    ms += num(r.durationMs);
    const c = obj(r.usage).costUsd;
    if (typeof c === "number" && Number.isFinite(c) && c >= 0) (cost += c, (hasCost = true));
  };
  for (const l of o.lenses) {
    const r = obj(l);
    if (r.status !== "skipped") add(r);
  }
  const ver = obj(o.verifier);
  if (ver.ran === true) add(ver);
  const reportCost = obj(o.usage).costUsd;
  const finished = typeof o.finishedAt === "string" ? Date.parse(o.finishedAt) : Number.NaN;
  return {
    runs,
    ms,
    costUsd: hasCost ? cost : typeof reportCost === "number" && reportCost > 0 ? reportCost : null,
    finishedAt: Number.isFinite(finished) ? finished : null,
  };
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid]! : Math.round((s[mid - 1]! + s[mid]!) / 2);
}

/** Time saved from counts and minutes per unit: each line is count × minutes, the total is their sum. */
export function timeSaved(counts: { review: number; reply: number; fix: number; conflict: number }, minutes: StatsMinutes): Stats["timeSaved"] {
  const keys: (keyof StatsMinutes)[] = ["review", "reply", "fix", "conflict"];
  const lines = keys.map((key) => ({ key, count: counts[key], minutesEach: minutes[key], minutes: counts[key] * minutes[key] }));
  return { minutes: lines.reduce((n, l) => n + l.minutes, 0), lines };
}

/**
 * What one published answer did, counted once so the totals and the daily table agree.
 * A commit is one thing: a fix, or, when everything it handled was a merge conflict or a red CI, a conflict or CI
 * round. A commit that did both kinds of work counts as a fix.
 */
function answerCounts(a: StatsAttend): { replies: number; resolved: number; fix: number; conflict: number; ci: number } {
  const p = a.payload;
  const none = { replies: 0, resolved: 0, fix: 0, conflict: 0, ci: 0 };
  if (!p) return { ...none, fix: a.commitSha ? 1 : 0 };
  const item = new Map(p.items.map((i) => [i.key, i]));
  // What the crew took on: a needs-human item got a note for you, not an answer or a fix.
  const handled = new Set(p.decisions.filter((d) => d.action !== "needs-human").map((d) => d.key));
  const kinds = new Set([...handled].map((k) => item.get(k)?.kind));
  const rounds = kinds.size > 0 && [...kinds].every((k) => k === "conflict" || k === "ci");
  // Runs saved before the resolved threads were kept: a fixed thread counts, as the publisher resolves those.
  const fixedThreads = p.decisions.filter((d) => d.action === "fixed" && item.get(d.key)?.kind === "thread").length;
  const commit = a.commitSha ? 1 : 0;
  return {
    replies: new Set(p.replied.filter((k) => handled.has(k))).size,
    resolved: p.resolved ? new Set(p.resolved).size : fixedThreads,
    fix: commit && !rounds ? 1 : 0,
    conflict: commit && rounds && kinds.has("conflict") ? 1 : 0,
    ci: commit && rounds && !kinds.has("conflict") ? 1 : 0,
  };
}

const REVIEWED = new Set(["posted", "posting", "pending", "discarded"]);
/** Statuses of a review / an attendant run that stand for finished agent work. */
const RAN_REVIEW = new Set(["posted", "posting", "pending", "discarded", "failed", "stale"]);
const RAN_ATTEND = new Set(["done", "posting", "pending", "discarded", "failed"]);

/** The verdicts a review can carry, which have a translated name. */
export const KNOWN_VERDICTS: readonly string[] = ["approve", "comment", "request_changes"];

/** The quality signals in a review's report.json, read defensively; null when it has no lenses to look at. */
export function reportQuality(json: string): ReviewQuality | null {
  let v: unknown;
  try {
    v = JSON.parse(json);
  } catch {
    return null;
  }
  if (typeof v !== "object" || v === null) return null;
  const o = v as Record<string, unknown>;
  if (!Array.isArray(o.lenses)) return null;
  const obj = (x: unknown): Record<string, unknown> => (typeof x === "object" && x !== null ? (x as Record<string, unknown>) : {});
  const count = (x: unknown): number => (typeof x === "number" && Number.isFinite(x) && x > 0 ? Math.floor(x) : 0);
  const lenses = o.lenses.map((l) => {
    const r = obj(l);
    const uncovered = Array.isArray(r.uncovered) ? r.uncovered.filter((f): f is string => typeof f === "string") : [];
    return { status: r.status, uncovered } as unknown as LensResult;
  });
  const ver = obj(o.verifier);
  return {
    failedLens: lenses.some((l) => l.status === "failed" || l.status === "hallucinated"),
    unreadFiles: unreviewedFiles(lenses).length > 0,
    verifierNotRun: ver.ran !== true || ver.skipped === true,
    verifierDropped: Array.isArray(ver.dropped) ? ver.dropped.length : 0,
    droppedNoEvidence: count(o.droppedByEvidence),
    droppedUnread: count(o.droppedUnread),
  };
}

/** A share as a percentage in the locale ("12%"), or "–" when there was nothing to divide by. */
export function shareText(locale: string, v: number | null): string {
  return v === null ? "–" : v.toLocaleString(locale, { style: "percent", maximumFractionDigits: 0 });
}

const share = (n: number, of: number): number | null => (of > 0 ? n / of : null);

/** Sums the quality signals of some reviews; shares are of the reviews counted, null (never NaN) when there are none. */
export function qualityCounts(list: readonly ReviewQuality[]): QualityCounts {
  const sum = (f: (q: ReviewQuality) => number) => list.reduce((n, q) => n + f(q), 0);
  const c = {
    reviews: list.length,
    failedLens: sum((q) => +q.failedLens),
    unreadFiles: sum((q) => +q.unreadFiles),
    verifierNotRun: sum((q) => +q.verifierNotRun),
    verifierDropped: sum((q) => q.verifierDropped),
    droppedNoEvidence: sum((q) => q.droppedNoEvidence),
    droppedUnread: sum((q) => q.droppedUnread),
  };
  return { ...c, share: { failedLens: share(c.failedLens, c.reviews), unreadFiles: share(c.unreadFiles, c.reviews), verifierNotRun: share(c.verifierNotRun, c.reviews) } };
}

export function computeStats(input: StatsInput): Stats {
  const minutes = input.minutes ?? DEFAULT_STATS_MINUTES;
  const since = periodStart(input.days, input.now);
  const inScope = (r: { repo: string; updatedAt?: number; firstSeen?: number }) => {
    if (input.repo !== undefined && r.repo !== input.repo) return false;
    const at = r.updatedAt ?? r.firstSeen ?? 0;
    return (since === null || at >= since) && at <= input.now;
  };
  const reviews = input.reviews.filter(inScope);
  const attends = input.attends.filter(inScope);
  // Items are as they are now: only the repository narrows them, not the period.
  const items = input.items.filter((i) => input.repo === undefined || i.repo === input.repo);
  const heads = input.heads.filter(inScope);

  const posted = reviews.filter((r) => r.status === "posted");
  const byVerdict: Record<string, number> = {};
  for (const r of posted) if (r.event) byVerdict[r.event] = (byVerdict[r.event] ?? 0) + 1;

  const done = attends.filter((a) => a.status === "done");
  const counts = done.map((a) => ({ a, ...answerCounts(a) }));
  const sum = (f: (c: (typeof counts)[number]) => number) => counts.reduce((n, c) => n + f(c), 0);
  const prs = (rows: readonly { repo: string; number: number }[]) => new Set(rows.map((r) => `${r.repo}#${r.number}`)).size;

  const byHarness: Stats["runs"]["byHarness"] = {};
  for (const a of attends) {
    const h = a.harness ?? a.payload?.harness;
    if (!h) continue;
    const e = (byHarness[h] ??= { runs: 0, failed: 0 });
    e.runs++;
    if (a.status === "failed") e.failed++;
  }

  // A comment's age when the crew answered it: only answers about someone else's comment, with a time we can read.
  const waits: number[] = [];
  for (const { a } of counts) {
    const p = a.payload;
    if (!p) continue;
    const item = new Map(p.items.map((i) => [i.key, i]));
    for (const d of p.decisions) {
      const i = item.get(d.key);
      if (!i || i.fromCrew || d.action === "needs-human") continue;
      const wait = a.updatedAt - Date.parse(i.createdAt);
      if (Number.isFinite(wait) && wait >= 0) waits.push(wait);
    }
  }

  // Durations. A row without a finish time (saved before it was kept) ends at its last update, which for a review
  // that waited in the inbox also counts the wait.
  const extreme = (r: { repo: string; url?: string }, n: number, ms: number): DurationExtreme => ({ ms, repo: r.repo, number: n, url: r.url || null });
  const timedReviews = reviews.filter((r) => REVIEWED.has(r.status) && r.createdAt !== undefined);
  const reviewSamples: (DurationExtreme & { at: number })[] = [];
  for (const r of timedReviews) {
    const ms = (r.finishedAt ?? r.agent?.finishedAt ?? r.updatedAt) - r.createdAt!;
    if (ms >= 0) reviewSamples.push({ ...extreme(r, r.number, ms), at: r.updatedAt });
  }
  const waitSamples: DurationExtreme[] = [];
  const leadSamples: DurationExtreme[] = [];
  for (const r of timedReviews) {
    if (r.headSeenAt == null) continue;
    const wait = r.createdAt! - r.headSeenAt;
    // A head first seen after the job started was replaced while it ran: its first sight says nothing about this wait.
    if (wait < 0) continue;
    waitSamples.push(extreme(r, r.number, wait));
    const lead = r.updatedAt - r.headSeenAt;
    if (r.status === "posted") leadSamples.push(extreme(r, r.number, lead));
  }
  const answerSamples: (DurationExtreme & { at: number })[] = [];
  const publishedSamples: DurationExtreme[] = [];
  for (const a of done) {
    if (a.createdAt === undefined) continue;
    const full = a.updatedAt - a.createdAt;
    const ms = (a.finishedAt ?? a.updatedAt) - a.createdAt;
    if (ms >= 0) answerSamples.push({ ...extreme(a, a.number, ms), at: a.updatedAt });
    if (full >= 0) publishedSamples.push(extreme(a, a.number, full));
  }
  const withAgent = timedReviews.filter((r) => r.agent && r.agent.runs > 0);
  const costs = withAgent.filter((r) => r.agent!.costUsd !== null);
  const totalCost = costs.reduce((n, r) => n + r.agent!.costUsd!, 0);
  const agent: Stats["durations"]["agent"] = withAgent.length
    ? {
        reviews: withAgent.length,
        runsPerReview: withAgent.reduce((n, r) => n + r.agent!.runs, 0) / withAgent.length,
        minutesPerReview: withAgent.reduce((n, r) => n + r.agent!.ms, 0) / withAgent.length / 60_000,
        costUsd: costs.length ? totalCost : null,
        costPerReview: costs.length ? totalCost / costs.length : null,
      }
    : null;

  const reviewsPosted = posted.length;
  const total = { review: reviewsPosted, reply: sum((c) => c.replies), fix: sum((c) => c.fix), conflict: sum((c) => c.conflict + c.ci) };

  // The table: the period itself (most 90 days), or the last 30 days when it is all time.
  const span = input.days === "all" ? 30 : Math.min(input.days, 90);
  const first = new Date(startOfDay(input.now));
  first.setDate(first.getDate() - (span - 1));
  const daily: StatsDay[] = [];
  const index = new Map<string, StatsDay>();
  for (let i = 0; i < span; i++) {
    const d = new Date(first);
    d.setDate(first.getDate() + i);
    const row: StatsDay = { day: dayKey(d.getTime()), reviewRuns: 0, reviewMedianMs: null, answers: 0, answerMedianMs: null, reviews: 0, replies: 0, fixes: 0, resolved: 0, minutes: 0 };
    daily.push(row);
    index.set(row.day, row);
  }
  for (const r of posted) {
    const row = index.get(dayKey(r.updatedAt));
    if (row) (row.reviews++, (row.minutes += minutes.review));
  }
  const medianByDay = (samples: readonly { ms: number; at: number }[], set: (row: StatsDay, count: number, med: number | null) => void) => {
    const by = new Map<string, number[]>();
    for (const x of samples) by.set(dayKey(x.at), [...(by.get(dayKey(x.at)) ?? []), x.ms]);
    for (const [k, v] of by) {
      const row = index.get(k);
      if (row) set(row, v.length, median(v));
    }
  };
  medianByDay(reviewSamples, (row, n, m) => ((row.reviewRuns = n), (row.reviewMedianMs = m)));
  medianByDay(answerSamples, (row, n, m) => ((row.answers = n), (row.answerMedianMs = m)));
  for (const c of counts) {
    const row = index.get(dayKey(c.a.updatedAt));
    if (!row) continue;
    row.replies += c.replies;
    row.fixes += c.fix;
    row.resolved += c.resolved;
    row.minutes += c.replies * minutes.reply + c.fix * minutes.fix + (c.conflict + c.ci) * minutes.conflict;
  }

  // Quality: every review in scope whose report could be read, however it ended. Failed jobs that threw before a
  // report was written have none, so they are in `reviews.failed`, not here.
  const graded = reviews.filter((r) => r.quality);
  const qualityOf = (rows: readonly StatsReview[]) => qualityCounts(rows.map((r) => r.quality!));
  const repoNames = [...new Set(graded.map((r) => r.repo))].sort();
  const qualityDays = new Map<string, StatsReview[]>();
  for (const r of graded) {
    const k = dayKey(r.updatedAt);
    if (index.has(k)) qualityDays.set(k, [...(qualityDays.get(k) ?? []), r]);
  }

  const failedReviews = reviews.filter((r) => r.status === "failed").length;
  const failedAttends = attends.filter((a) => a.status === "failed").length;
  return {
    days: input.days,
    repo: input.repo ?? null,
    since,
    reviews: {
      prs: prs(reviews.filter((r) => REVIEWED.has(r.status))),
      posted: reviewsPosted,
      byVerdict,
      findingsPosted: posted.reduce((n, r) => n + r.findings, 0),
      failed: failedReviews,
    },
    attends: {
      prs: prs(done),
      answers: done.length,
      replies: total.reply,
      threadsResolved: sum((c) => c.resolved),
      fixes: total.fix,
      conflictRounds: sum((c) => c.conflict),
      ciRounds: sum((c) => c.ci),
      leftToYou: items.filter((i) => i.status === "needs-human").length,
      gaveUp: items.filter((i) => i.status === "gave-up").length,
      failed: failedAttends,
    },
    runs: {
      // Only runs whose agent work finished count: not skipped, running, superseded or cancelled ones, and not any
      // status added later, until it is listed here.
      reviews: reviews.filter((r) => RAN_REVIEW.has(r.status)).length,
      attends: attends.filter((a) => RAN_ATTEND.has(a.status)).length,
      failures: failedReviews + failedAttends,
      byHarness,
    },
    headsSeen: heads.length,
    durations: {
      review: summarizeDurations(reviewSamples),
      wait: summarizeDurations(waitSamples),
      lead: summarizeDurations(leadSamples),
      answer: summarizeDurations(answerSamples),
      answerPublished: summarizeDurations(publishedSamples),
      histogram: durationHistogram(reviewSamples.map((x) => x.ms)),
      agent,
    },
    response: { medianMs: median(waits), samples: waits.length },
    timeSaved: timeSaved(total, minutes),
    quality: {
      ...qualityOf(graded),
      byRepo: repoNames.map((repo) => ({ repo, ...qualityOf(graded.filter((r) => r.repo === repo)) })),
      daily: daily.filter((d) => qualityDays.has(d.day)).map((d) => ({ day: d.day, ...qualityOf(qualityDays.get(d.day)!) })),
    },
    daily,
  };
}
