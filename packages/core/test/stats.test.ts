import { describe, expect, test } from "bun:test";
import { computeStats, splitMinutes, DEFAULT_STATS_MINUTES, dayKey, median, parseStatsDays, periodStart, statsPayload, timeSaved, type StatsAttend, type StatsReview } from "../src/index.ts";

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
