import { describe, expect, test } from "bun:test";
import { computeStats, splitMinutes, DEFAULT_STATS_MINUTES, dayKey, median, durationHistogram, reportAgentWork, reportQuality, qualityCounts, shareText, summarizeDurations, parseStatsDays, periodStart, statsPayload, timeSaved, type StatsAttend, type StatsReview } from "../src/index.ts";

// Local times, so the day boundaries hold in any time zone.
const at = (day: number, h = 12, m = 0) => new Date(2026, 4, day, h, m).getTime();
const NOW = at(20, 18);

const review = (o: Partial<StatsReview>): StatsReview => ({ repo: "a", number: 1, status: "posted", event: "comment", findings: 2, updatedAt: at(20, 9), ...o });
const payload = (o: Record<string, unknown> = {}) =>
  JSON.stringify({
    items: [
      { key: "t1", kind: "thread", fromCrew: false, createdAt: new Date(at(20, 8, 0)).toISOString() },
      { key: "t2", kind: "thread", fromCrew: true, createdAt: new Date(at(20, 8, 0)).toISOString() },
      { key: "c1", kind: "conflict", fromCrew: false, createdAt: new Date(at(20, 8, 30)).toISOString() },
    ],
    decisions: [
      { key: "t1", action: "fixed", reply: "done" },
      { key: "t2", action: "declined", reply: "no" },
      { key: "c1", action: "fixed", reply: "" },
    ],
    replied: ["t1", "t2"],
    harness: "claude",
    ...o,
  });
const attend = (o: Partial<StatsAttend> & { json?: string | null }): StatsAttend => {
  const { json, ...rest } = o;
  return { repo: "a", number: 1, status: "done", commitSha: "abc", updatedAt: at(20, 10), payload: statsPayload(json === undefined ? payload() : json), ...rest };
};
const base = { items: [], heads: [], now: NOW, days: 7 as number | "all" };

describe("period", () => {
  test("a period of N days starts at local midnight N-1 days back", () => {
    expect(dayKey(periodStart(1, NOW)!)).toBe("2026-05-20");
    expect(dayKey(periodStart(7, NOW)!)).toBe("2026-05-14");
    expect(periodStart("all", NOW)).toBeNull();
  });

  test("a typed period is a whole number of days or all", () => {
    expect(parseStatsDays("7")).toBe(7);
    expect(parseStatsDays(30)).toBe(30);
    expect(parseStatsDays("all")).toBe("all");
    for (const bad of ["0", "-3", "1.5", "abc", "", 4000, null, undefined]) expect(parseStatsDays(bad)).toBeUndefined();
  });
});

describe("reading what an attendant run saved", () => {
  test("bad or missing data gives null or empty lists, never throws", () => {
    expect(statsPayload(null)).toBeNull();
    expect(statsPayload("{not json")).toBeNull();
    expect(statsPayload("42")).toBeNull();
    expect(statsPayload("{}")).toEqual({ items: [], decisions: [], replied: [] });
  });
});

describe("splitMinutes", () => {
  test("shows minutes, then hours and minutes, then days and hours", () => {
    expect(splitMinutes(0)).toEqual({ unit: "minutes", d: 0, h: 0, m: 0 });
    expect(splitMinutes(59.6)).toMatchObject({ unit: "hours", h: 1, m: 0 });
    expect(splitMinutes(45)).toEqual({ unit: "minutes", d: 0, h: 0, m: 45 });
    expect(splitMinutes(135)).toEqual({ unit: "hours", d: 0, h: 2, m: 15 });
    expect(splitMinutes(2 * 1440 + 3 * 60 + 7)).toEqual({ unit: "days", d: 2, h: 3, m: 7 });
    expect(splitMinutes(-5).m).toBe(0);
  });
});

describe("median", () => {
  test("of nothing, odd and even counts", () => {
    expect(median([])).toBeNull();
    expect(median([5, 1, 3])).toBe(3);
    expect(median([1, 2, 3, 10])).toBe(3);
  });
});

describe("time saved", () => {
  test("is the sum of count times minutes, line by line", () => {
    const r = timeSaved({ review: 2, reply: 4, fix: 1, conflict: 3 }, { review: 15, reply: 3, fix: 10, conflict: 10 });
    expect(r.lines.map((l) => [l.key, l.count, l.minutesEach, l.minutes])).toEqual([
      ["review", 2, 15, 30],
      ["reply", 4, 3, 12],
      ["fix", 1, 10, 10],
      ["conflict", 3, 10, 30],
    ]);
    expect(r.minutes).toBe(82);
  });

  test("zero minutes per unit switches that part off", () => {
    expect(timeSaved({ review: 5, reply: 0, fix: 0, conflict: 0 }, { review: 0, reply: 3, fix: 10, conflict: 10 }).minutes).toBe(0);
  });
});

describe("computeStats", () => {
  test("empty store: zeros, no median, a day row for each day", () => {
    const s = computeStats({ ...base, reviews: [], attends: [] });
    expect(s.reviews.posted).toBe(0);
    expect(s.attends.answers).toBe(0);
    expect(s.response).toEqual({ medianMs: null, samples: 0 });
    expect(s.timeSaved.minutes).toBe(0);
    expect(s.daily).toHaveLength(7);
    expect(s.daily.at(-1)!.day).toBe("2026-05-20");
  });

  test("reviews: posted by verdict, findings, distinct pull requests, failures", () => {
    const s = computeStats({
      ...base,
      attends: [],
      reviews: [
        review({ number: 1, event: "approve", findings: 0 }),
        review({ number: 1, event: "comment", findings: 3 }),
        review({ number: 2, event: "request_changes", findings: 5 }),
        review({ number: 3, status: "pending", event: "comment", findings: 9 }),
        review({ number: 4, status: "failed", event: null }),
        review({ number: 5, status: "skipped", event: null }),
      ],
    });
    expect(s.reviews).toEqual({ prs: 3, posted: 3, byVerdict: { approve: 1, comment: 1, request_changes: 1 }, findingsPosted: 8, failed: 1 });
    // The pending review is not on the host yet: its findings are not "posted".
    expect(s.runs.reviews).toBe(5);
    expect(s.runs.failures).toBe(1);
  });

  test("answers: replies, resolved threads, fixes, conflicts, pull requests", () => {
    const s = computeStats({ ...base, reviews: [], attends: [attend({}), attend({ number: 2, json: payload({ replied: ["t1"] }), commitSha: null })] });
    expect(s.attends.prs).toBe(2);
    expect(s.attends.answers).toBe(2);
    expect(s.attends.replies).toBe(3);
    // Without a saved list, fixed thread items count as resolved: one per run.
    expect(s.attends.threadsResolved).toBe(2);
    // The commit fixed a thread and merged a conflict: one commit, one fix.
    expect(s.attends.fixes).toBe(1);
    expect(s.attends.conflictRounds).toBe(0);
    expect(s.attends.ciRounds).toBe(0);
  });

  test("a commit is a fix or a round, never both: only conflict or CI work makes it a round", () => {
    const only = (kind: string) => JSON.stringify({ items: [{ key: "k", kind, fromCrew: false, createdAt: "" }], decisions: [{ key: "k", action: "fixed", reply: "" }], replied: [] });
    const both = JSON.stringify({ items: [{ key: "a", kind: "conflict", fromCrew: false, createdAt: "" }, { key: "b", kind: "ci", fromCrew: false, createdAt: "" }], decisions: [{ key: "a", action: "fixed", reply: "" }, { key: "b", action: "fixed", reply: "" }], replied: [] });
    const s = computeStats({ ...base, reviews: [], attends: [attend({ json: only("conflict") }), attend({ number: 2, json: only("ci") }), attend({ number: 3, json: both })] });
    expect(s.attends.fixes).toBe(0);
    expect(s.attends.conflictRounds).toBe(2);
    expect(s.attends.ciRounds).toBe(1);
    // Three commits, three units of time: none counted twice.
    expect(s.timeSaved.lines.find((l) => l.key === "fix")!.count).toBe(0);
    expect(s.timeSaved.lines.find((l) => l.key === "conflict")!.count).toBe(3);
    // A conflict left to you doesn't make the commit a round.
    const left = JSON.stringify({ items: [{ key: "k", kind: "conflict", fromCrew: false, createdAt: "" }, { key: "t", kind: "thread", fromCrew: false, createdAt: "" }], decisions: [{ key: "k", action: "needs-human", reply: "x" }, { key: "t", action: "fixed", reply: "" }], replied: [] });
    const l = computeStats({ ...base, reviews: [], attends: [attend({ json: left })] });
    expect(l.attends.fixes).toBe(1);
    expect(l.attends.conflictRounds).toBe(0);
  });

  test("a saved list of resolved threads wins over the fixed ones", () => {
    const s = computeStats({ ...base, reviews: [], attends: [attend({ json: payload({ resolved: [] }) }), attend({ number: 2, json: payload({ resolved: ["t1"] }) })] });
    expect(s.attends.threadsResolved).toBe(1);
  });

  test("a conflict left to you is not a handled conflict", () => {
    const left = JSON.stringify({ items: [{ key: "c1", kind: "conflict", fromCrew: false, createdAt: "" }], decisions: [{ key: "c1", action: "needs-human", reply: "x" }], replied: ["c1"] });
    const s = computeStats({ ...base, reviews: [], attends: [attend({ json: left })] });
    expect(s.attends.conflictRounds).toBe(0);
    // The note for you went out, but it isn't an answer the crew gave: not a reply.
    expect(s.attends.replies).toBe(0);
  });

  test("ci rounds count apart from conflicts, and both save time", () => {
    const ci = JSON.stringify({ items: [{ key: "k", kind: "ci", fromCrew: false, createdAt: "" }], decisions: [{ key: "k", action: "fixed", reply: "" }], replied: [] });
    const conflict = JSON.stringify({ items: [{ key: "c1", kind: "conflict", fromCrew: false, createdAt: "" }], decisions: [{ key: "c1", action: "fixed", reply: "" }], replied: [] });
    const s = computeStats({ ...base, reviews: [], attends: [attend({ json: ci }), attend({ json: conflict })] });
    expect(s.attends.ciRounds).toBe(1);
    expect(s.attends.conflictRounds).toBe(1);
    expect(s.timeSaved.lines.find((l) => l.key === "conflict")!.count).toBe(2);
  });

  test("only published answers count; running, pending and failed ones are runs only", () => {
    const s = computeStats({ ...base, reviews: [], attends: [attend({ status: "pending" }), attend({ status: "failed", payload: null }), attend({ status: "stale" }), attend({})] });
    expect(s.attends.answers).toBe(1);
    expect(s.attends.failed).toBe(1);
    // Stale runs never ran an agent to the end: left out of the runs.
    expect(s.runs.attends).toBe(3);
  });

  test("runs by harness, from what each run saved", () => {
    const s = computeStats({ ...base, reviews: [], attends: [attend({}), attend({ json: payload({ harness: "codex" }), status: "failed" }), attend({ status: "failed", payload: null })] });
    expect(s.runs.byHarness).toEqual({ claude: { runs: 1, failed: 0 }, codex: { runs: 1, failed: 1 } });
    expect(s.runs.failures).toBe(2);
  });

  test("replies and resolved threads leave out items left to you", () => {
    const p = JSON.stringify({
      items: [{ key: "a", kind: "thread", fromCrew: false, createdAt: "" }, { key: "b", kind: "thread", fromCrew: false, createdAt: "" }],
      decisions: [{ key: "a", action: "fixed", reply: "ok" }, { key: "b", action: "needs-human", reply: "your call" }],
      replied: ["a", "b"],
    });
    const s = computeStats({ ...base, reviews: [], attends: [attend({ json: p })] });
    expect(s.attends.replies).toBe(1);
    // No saved list: the fixed thread counts, the one left to you does not.
    expect(s.attends.threadsResolved).toBe(1);
    expect(s.timeSaved.lines.find((l) => l.key === "reply")!.count).toBe(1);
  });

  test("agent runs count finished work only: not running, skipped, stale or cancelled ones", () => {
    const rs = ["posted", "posting", "pending", "discarded", "failed", "stale", "skipped", "running", "cancelled", "other"].map((status, number) => review({ status, number }));
    const as = ["done", "posting", "pending", "discarded", "failed", "stale", "running", "cancelled", "other"].map((status, number) => attend({ status, number }));
    const s = computeStats({ ...base, reviews: rs, attends: as });
    expect(s.runs.reviews).toBe(6);
    expect(s.runs.attends).toBe(5);
  });

  test("items waiting on you or given up are those of now, whatever the period", () => {
    const item = (status: string, updatedAt = at(19)) => ({ repo: "a", number: 1, status, updatedAt });
    const s = computeStats({ ...base, reviews: [], attends: [], items: [item("needs-human"), item("needs-human"), item("gave-up"), item("handled"), item("needs-human", at(1))] });
    // The one from day 1 is outside the 7 days and still waits on you.
    expect(s.attends.leftToYou).toBe(3);
    expect(s.attends.gaveUp).toBe(1);
  });

  test("median time from someone's comment to the answer, ignoring the crew's own findings", () => {
    // t1 asked at 8:00, c1 at 8:30, answered at 10:00: 120 and 90 minutes. t2 is the crew's own.
    const s = computeStats({ ...base, reviews: [], attends: [attend({})] });
    expect(s.response).toEqual({ medianMs: 105 * 60_000, samples: 2 });
  });

  test("a comment time that can't be read, or lies after the answer, is not a sample", () => {
    const odd = JSON.stringify({ items: [{ key: "a", kind: "comment", fromCrew: false, createdAt: "garbage" }, { key: "b", kind: "comment", fromCrew: false, createdAt: new Date(at(21)).toISOString() }], decisions: [{ key: "a", action: "replied", reply: "x" }, { key: "b", action: "replied", reply: "x" }], replied: [] });
    expect(computeStats({ ...base, reviews: [], attends: [attend({ json: odd })] }).response.samples).toBe(0);
  });

  test("periods and the repository filter", () => {
    const rows = {
      reviews: [review({ updatedAt: at(20, 9) }), review({ number: 2, updatedAt: at(17) }), review({ number: 3, updatedAt: at(1) }), review({ repo: "b", number: 4, updatedAt: at(20) })],
      attends: [],
    };
    expect(computeStats({ ...base, ...rows, days: 1 }).reviews.posted).toBe(2);
    expect(computeStats({ ...base, ...rows, days: 7 }).reviews.posted).toBe(3);
    expect(computeStats({ ...base, ...rows, days: 30 }).reviews.posted).toBe(4);
    expect(computeStats({ ...base, ...rows, days: "all" }).reviews.posted).toBe(4);
    expect(computeStats({ ...base, ...rows, days: "all", repo: "b" }).reviews.posted).toBe(1);
    expect(computeStats({ ...base, ...rows, days: "all", repo: "nope" }).reviews.posted).toBe(0);
  });

  test("time saved uses the configured minutes", () => {
    const rows = { reviews: [review({})], attends: [attend({})] };
    const d = computeStats({ ...base, ...rows });
    // 1 review, 2 replies, 1 fix (the commit also merged a conflict, but counts once).
    expect(d.timeSaved.minutes).toBe(15 + 2 * 3 + 10);
    const mine = computeStats({ ...base, ...rows, minutes: { review: 30, reply: 0, fix: 1, conflict: 2 } });
    expect(mine.timeSaved.minutes).toBe(30 + 0 + 1);
    expect(DEFAULT_STATS_MINUTES).toEqual({ review: 15, reply: 3, fix: 10, conflict: 10 });
  });

  test("the daily table adds up to the totals and puts each thing on its own day", () => {
    const s = computeStats({ ...base, reviews: [review({ updatedAt: at(18) }), review({ number: 2, updatedAt: at(20) })], attends: [attend({ updatedAt: at(20) })] });
    expect(s.daily.map((d) => d.day)).toEqual(["2026-05-14", "2026-05-15", "2026-05-16", "2026-05-17", "2026-05-18", "2026-05-19", "2026-05-20"]);
    const day = (k: string) => s.daily.find((d) => d.day === k)!;
    expect(day("2026-05-18")).toMatchObject({ reviews: 1, replies: 0, minutes: 15 });
    expect(day("2026-05-20")).toMatchObject({ reviews: 1, replies: 2, fixes: 1, resolved: 1, minutes: 15 + 6 + 10 });
    expect(s.daily.reduce((n, d) => n + d.minutes, 0)).toBe(s.timeSaved.minutes);
  });

  test("all time shows the last 30 days; long periods the last 90", () => {
    expect(computeStats({ ...base, reviews: [], attends: [], days: "all" }).daily).toHaveLength(30);
    expect(computeStats({ ...base, reviews: [], attends: [], days: 365 }).daily).toHaveLength(90);
    expect(computeStats({ ...base, reviews: [], attends: [], days: 1 }).daily).toHaveLength(1);
  });

  test("heads seen in the period", () => {
    const heads = [{ repo: "a", number: 1, firstSeen: at(20) }, { repo: "a", number: 1, firstSeen: at(2) }];
    expect(computeStats({ ...base, reviews: [], attends: [], heads }).headsSeen).toBe(1);
  });
});

const MIN = 60_000;
const timed = (o: Partial<StatsReview> & { mins: number }): StatsReview => {
  const { mins, ...rest } = o;
  const start = at(20, 9);
  return review({ createdAt: start, finishedAt: start + mins * MIN, updatedAt: start + mins * MIN, ...rest });
};

describe("duration summary", () => {
  const x = (ms: number, number: number) => ({ ms, repo: "a", number, url: `https://h/pr/${number}` });

  test("is empty without samples", () => {
    expect(summarizeDurations([])).toEqual({ count: 0, avgMs: null, medianMs: null, p90Ms: null, min: null, max: null });
  });

  test("count, average, median, nearest-rank p90, shortest and longest with their pull request", () => {
    const s = summarizeDurations([1, 2, 3, 4, 5, 6, 7, 8, 9, 100].map((m, i) => x(m * MIN, i + 1)));
    expect(s.count).toBe(10);
    expect(s.avgMs).toBe(14.5 * MIN);
    expect(s.medianMs).toBe(5.5 * MIN);
    expect(s.p90Ms).toBe(9 * MIN); // rank ceil(0.9 × 10) = 9
    expect(s.min).toEqual(x(1 * MIN, 1));
    expect(s.max).toEqual(x(100 * MIN, 10));
  });

  test("one sample is every statistic", () => {
    const s = summarizeDurations([x(7, 3)]);
    expect([s.avgMs, s.medianMs, s.p90Ms, s.min?.number, s.max?.number]).toEqual([7, 7, 7, 3, 3]);
  });
});

describe("duration histogram", () => {
  test("puts each duration in its bucket; an edge belongs to the bucket above", () => {
    const h = durationHistogram([0, 4.9, 5, 9.99, 10, 17, 25, 30, 90].map((m) => m * MIN));
    expect(h.map((b) => b.count)).toEqual([2, 2, 1, 1, 1, 2]);
    expect(h.map((b) => [b.fromMin, b.toMin])).toEqual([[0, 5], [5, 10], [10, 15], [15, 20], [20, 30], [30, null]]);
  });
});

describe("review and answer durations", () => {
  test("review duration is start to the agents finishing, not the inbox wait", () => {
    const r = timed({ mins: 10, updatedAt: at(20, 9) + 300 * MIN, status: "posted" });
    const s = computeStats({ ...base, reviews: [r], attends: [] });
    expect(s.durations.review.medianMs).toBe(10 * MIN);
    // the same row, post time counts for the lead time
    expect(s.durations.review.count).toBe(1);
  });

  test("a row without a finish time ends at its last update, or at the report's finish time", () => {
    const old = review({ createdAt: at(20, 9), updatedAt: at(20, 9, 12) });
    const withReport = review({ number: 2, createdAt: at(20, 9), updatedAt: at(20, 14), agent: { runs: 1, ms: 1, costUsd: null, finishedAt: at(20, 9, 8) } });
    const s = computeStats({ ...base, reviews: [old, withReport], attends: [] });
    expect(s.durations.review.min?.number).toBe(2);
    expect(s.durations.review.min?.ms).toBe(8 * MIN);
    expect(s.durations.review.max?.ms).toBe(12 * MIN);
  });

  test("failed and running reviews have no duration", () => {
    const s = computeStats({ ...base, reviews: [timed({ mins: 3, status: "failed" }), timed({ mins: 3, status: "running" })], attends: [] });
    expect(s.durations.review.count).toBe(0);
  });

  test("wait is first seen to start, lead is first seen to posted", () => {
    const seen = at(20, 8, 30);
    const posted = timed({ mins: 10, headSeenAt: seen });
    const inbox = timed({ mins: 10, number: 2, status: "pending", headSeenAt: seen });
    const unseen = timed({ mins: 10, number: 3 });
    const s = computeStats({ ...base, reviews: [posted, inbox, unseen], attends: [] });
    expect(s.durations.wait.count).toBe(2);
    expect(s.durations.wait.medianMs).toBe(30 * MIN);
    expect(s.durations.lead.count).toBe(1);
    expect(s.durations.lead.medianMs).toBe(40 * MIN);
    // a head first seen after the job started (replaced while it ran) has neither
    const later = timed({ mins: 10, number: 4, headSeenAt: at(20, 9, 5) });
    const l = computeStats({ ...base, reviews: [later], attends: [] });
    expect([l.durations.wait.count, l.durations.lead.count]).toEqual([0, 0]);
  });

  test("answers: duration to the agent finishing, and to being published", () => {
    const a = attend({ createdAt: at(20, 10), finishedAt: at(20, 10, 4), updatedAt: at(20, 10, 30) });
    const failed = attend({ number: 2, status: "failed", createdAt: at(20, 10), updatedAt: at(20, 10, 1) });
    const s = computeStats({ ...base, reviews: [], attends: [a, failed] });
    expect(s.durations.answer.count).toBe(1);
    expect(s.durations.answer.medianMs).toBe(4 * MIN);
    expect(s.durations.answerPublished.medianMs).toBe(30 * MIN);
  });

  test("per day: count and median, and the period and repository narrow it", () => {
    const rs = [timed({ mins: 4 }), timed({ mins: 12, number: 2 }), timed({ mins: 30, number: 3 }), timed({ mins: 99, number: 4, repo: "b" })];
    const s = computeStats({ ...base, reviews: rs, attends: [], repo: "a" });
    const today = s.daily.at(-1)!;
    expect(today.reviewRuns).toBe(3);
    expect(today.reviewMedianMs).toBe(12 * MIN);
    expect(today.answers).toBe(0);
    expect(today.answerMedianMs).toBeNull();
    expect(s.durations.histogram.map((b) => b.count)).toEqual([1, 0, 1, 0, 0, 1]);
    expect(computeStats({ ...base, reviews: rs, attends: [], days: 1 }).durations.review.count).toBe(4);
  });

  test("agent work per review, with cost only when reported", () => {
    const work = (runs: number, ms: number, costUsd: number | null) => ({ runs, ms, costUsd, finishedAt: null });
    const rs = [timed({ mins: 5, agent: work(8, 20 * MIN, null) }), timed({ mins: 5, number: 2, agent: work(4, 10 * MIN, null) }), timed({ mins: 5, number: 3 })];
    const a = computeStats({ ...base, reviews: rs, attends: [] }).durations.agent!;
    expect([a.reviews, a.runsPerReview, a.minutesPerReview, a.costUsd, a.costPerReview]).toEqual([2, 6, 15, null, null]);
    const c = computeStats({ ...base, reviews: [timed({ mins: 5, agent: work(2, MIN, 0.5) }), timed({ mins: 5, number: 2, agent: work(2, MIN, 1) })], attends: [] }).durations.agent!;
    expect([c.costUsd, c.costPerReview]).toEqual([1.5, 0.75]);
    expect(computeStats({ ...base, reviews: [timed({ mins: 5 })], attends: [] }).durations.agent).toBeNull();
  });
});

describe("reportAgentWork", () => {
  test("counts lenses that ran plus the verifier when it ran, and sums time and cost", () => {
    const w = reportAgentWork(
      JSON.stringify({ finishedAt: "2026-05-20T10:00:00.000Z", lenses: [{ durationMs: 1000, status: "ok", usage: { costUsd: 0.25 } }, { durationMs: 500, status: "failed" }, { durationMs: 9, status: "skipped" }], verifier: { ran: true, durationMs: 250 } }),
    )!;
    expect([w.runs, w.ms, w.costUsd, w.finishedAt]).toEqual([3, 1750, 0.25, Date.parse("2026-05-20T10:00:00.000Z")]);
    expect(reportAgentWork(JSON.stringify({ lenses: [{ durationMs: 5, status: "ok" }], verifier: { ran: false, durationMs: 7 }, usage: {} }))).toEqual({ runs: 1, ms: 5, costUsd: null, finishedAt: null });
  });

  test("reads damaged reports as nothing", () => {
    expect(reportAgentWork("nope")).toBeNull();
    expect(reportAgentWork("[]")).toBeNull();
    expect(reportAgentWork("{}")).toBeNull();
  });
});

const lens = (o: Record<string, unknown>) => ({ lens: "x", status: "ok", coverage: "full", uncovered: [], durationMs: 1, findings: [], ...o });

describe("reportQuality", () => {
  test("reads failed lenses, unread files, the verifier and dropped findings", () => {
    const q = reportQuality(
      JSON.stringify({
        lenses: [lens({ status: "hallucinated" }), lens({ coverage: "partial", uncovered: ["a.ts"] }), lens({ status: "failed", uncovered: [] })],
        verifier: { ran: false, skipped: true, dropped: [] },
        droppedByEvidence: 2,
        droppedUnread: 1,
      }),
    )!;
    expect(q).toEqual({ failedLens: true, unreadFiles: true, verifierNotRun: true, verifierDropped: 0, droppedNoEvidence: 2, droppedUnread: 1 });
  });

  test("a file another lens read is not unread, and a verifier that ran counts its drops", () => {
    const q = reportQuality(
      JSON.stringify({ lenses: [lens({ uncovered: ["a.ts"] }), lens({})], verifier: { ran: true, dropped: [{}, {}] } }),
    )!;
    expect(q).toEqual({ failedLens: false, unreadFiles: false, verifierNotRun: false, verifierDropped: 2, droppedNoEvidence: 0, droppedUnread: 0 });
  });

  test("reads damaged or old reports as nothing or as zeros", () => {
    expect(reportQuality("nope")).toBeNull();
    expect(reportQuality("{}")).toBeNull();
    expect(reportQuality(JSON.stringify({ lenses: [], droppedByEvidence: "x" }))).toMatchObject({ droppedNoEvidence: 0, verifierNotRun: true });
  });
});

describe("quality in computeStats", () => {
  const q = (o: Record<string, unknown> = {}) => ({ failedLens: false, unreadFiles: false, verifierNotRun: false, verifierDropped: 0, droppedNoEvidence: 0, droppedUnread: 0, ...o });

  test("no reviews gives zeros and null shares, never NaN", () => {
    const s = computeStats({ ...base, reviews: [], attends: [] });
    expect(s.quality).toMatchObject({ reviews: 0, share: { failedLens: null, unreadFiles: null, verifierNotRun: null }, byRepo: [], daily: [] });
    expect(shareText("en", null)).toBe("–");
    expect(shareText("en", 0.25)).toBe("25%");
    expect(qualityCounts([]).share.failedLens).toBeNull();
  });

  test("counts per repository and per day, and skips reviews without a report", () => {
    const s = computeStats({
      ...base,
      attends: [],
      reviews: [
        review({ repo: "a", quality: q({ failedLens: true, verifierDropped: 2 }) }),
        review({ repo: "a", number: 2, quality: q({ unreadFiles: true, droppedUnread: 1 }), updatedAt: at(19, 9) }),
        review({ repo: "b", number: 3, status: "failed", quality: q({ verifierNotRun: true, droppedNoEvidence: 3 }) }),
        review({ repo: "b", number: 4 }),
      ],
    });
    expect(s.quality).toMatchObject({ reviews: 3, failedLens: 1, unreadFiles: 1, verifierNotRun: 1, verifierDropped: 2, droppedNoEvidence: 3, droppedUnread: 1 });
    expect(s.quality.share.failedLens).toBeCloseTo(1 / 3);
    expect(s.quality.byRepo.map((r) => [r.repo, r.reviews])).toEqual([["a", 2], ["b", 1]]);
    expect(s.quality.daily.map((d) => [d.day, d.reviews])).toEqual([["2026-05-19", 1], ["2026-05-20", 2]]);
  });

  test("the repository filter narrows quality too", () => {
    const s = computeStats({ ...base, attends: [], repo: "b", reviews: [review({ repo: "a", quality: q() }), review({ repo: "b", quality: q() })] });
    expect(s.quality.reviews).toBe(1);
  });
});
