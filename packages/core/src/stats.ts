// Statistics: what the crew did, counted from rows the store already keeps. Pure: rows in, numbers out.

/** A review as the store keeps it, reduced to what counting needs. `updatedAt` is when it reached its status. */
export interface StatsReview {
  repo: string;
  number: number;
  status: string;
  event: string | null;
  findings: number;
  updatedAt: number;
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

export interface StatsDay {
  /** Local date, YYYY-MM-DD. */
  day: string;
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
  /** Median time from a comment to the crew's answer; null when no answer has a known comment time. */
  response: { medianMs: number | null; samples: number };
  timeSaved: { minutes: number; lines: TimeSavedLine[] };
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
    const row: StatsDay = { day: dayKey(d.getTime()), reviews: 0, replies: 0, fixes: 0, resolved: 0, minutes: 0 };
    daily.push(row);
    index.set(row.day, row);
  }
  for (const r of posted) {
    const row = index.get(dayKey(r.updatedAt));
    if (row) (row.reviews++, (row.minutes += minutes.review));
  }
  for (const c of counts) {
    const row = index.get(dayKey(c.a.updatedAt));
    if (!row) continue;
    row.replies += c.replies;
    row.fixes += c.fix;
    row.resolved += c.resolved;
    row.minutes += c.replies * minutes.reply + c.fix * minutes.fix + (c.conflict + c.ci) * minutes.conflict;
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
    response: { medianMs: median(waits), samples: waits.length },
    timeSaved: timeSaved(total, minutes),
    daily,
  };
}
