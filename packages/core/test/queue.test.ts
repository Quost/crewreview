import { describe, expect, test } from "bun:test";
import { canReviewNow, decideReview, DEFAULT_RULES, forcedFirst, needsCiNow, reconsiderAt, type DecisionInput, type PullRequest } from "../src/index.ts";

const pr = (p: Partial<PullRequest> = {}): PullRequest => ({
  number: 7,
  title: "Add search",
  body: "",
  author: "ana",
  authorIsBot: false,
  draft: false,
  state: "open",
  headSha: "h2",
  headRef: "feature",
  baseRef: "main",
  labels: [],
  updatedAt: "2026-11-19T10:00:00Z",
  url: "https://example.com/pr/7",
  fromFork: false,
  ...p,
});

const input = (p: Partial<DecisionInput> = {}): DecisionInput => ({
  pr: pr(),
  me: "crew",
  rules: DEFAULT_RULES,
  failuresOnHead: 0,
  firstSeenAt: 0,
  now: 60 * 60_000,
  ci: "green",
  marked: false,
  handsOffLabels: ["crewreview:skip"],
  ...p,
});

describe("decideReview", () => {
  test("a settled pull request is eligible", () => {
    expect(decideReview(input())).toEqual({ eligible: true });
  });

  test("hands-off comes before the rules, by mark or by label", () => {
    expect(decideReview(input({ marked: true, pr: pr({ draft: true }) }))).toEqual({ eligible: false, reason: "hands-off" });
    expect(decideReview(input({ pr: pr({ labels: ["Crewreview:Skip"] }) }))).toEqual({ eligible: false, reason: "label" });
  });

  test("without a hand-off the rules decide", () => {
    expect(decideReview(input({ pr: pr({ draft: true }) }))).toEqual({ eligible: false, reason: "draft" });
  });
});

describe("review now", () => {
  const now = { reviewNow: true };
  test("skips settling, running CI, not asked and too many failures", () => {
    expect(decideReview(input({ now: 1000, firstSeenAt: 900 }))).toEqual({ eligible: false, reason: "settling" });
    expect(decideReview(input({ now: 1000, firstSeenAt: 900, ...now }))).toEqual({ eligible: true });
    expect(decideReview(input({ ci: "running", rules: { ...DEFAULT_RULES, ciMaxWaitMs: 10 * 3600_000 }, firstSeenAt: 60 * 60_000 - 1, ...now }))).toEqual({ eligible: true });
    expect(decideReview(input({ rules: { ...DEFAULT_RULES, ci: "passing" }, ci: "running", ...now }))).toEqual({ eligible: true });
    expect(decideReview(input({ rules: { ...DEFAULT_RULES, trigger: "asked" }, ...now }))).toEqual({ eligible: true });
    expect(decideReview(input({ failuresOnHead: 5, ...now }))).toEqual({ eligible: true });
  });

  test("never skips a closed, draft, conflicting, red or hands-off pull request", () => {
    expect(decideReview(input({ pr: pr({ state: "closed" }), ...now }))).toEqual({ eligible: false, reason: "closed" });
    expect(decideReview(input({ pr: pr({ state: "merged" }), ...now }))).toEqual({ eligible: false, reason: "closed" });
    expect(decideReview(input({ pr: pr({ draft: true }), ...now }))).toEqual({ eligible: false, reason: "draft" });
    expect(decideReview(input({ rules: { ...DEFAULT_RULES, conflicts: "skip" }, pr: pr({ conflicts: true }), ...now }))).toEqual({ eligible: false, reason: "conflicts" });
    expect(decideReview(input({ rules: { ...DEFAULT_RULES, ci: "not-failing" }, ci: "red", ...now }))).toEqual({ eligible: false, reason: "ci-failing" });
    expect(decideReview(input({ rules: { ...DEFAULT_RULES, ci: "passing" }, ci: "red", ...now }))).toEqual({ eligible: false, reason: "ci-failing" });
    expect(decideReview(input({ marked: true, ...now }))).toEqual({ eligible: false, reason: "hands-off" });
    expect(decideReview(input({ reviewedSha: "h2", ...now }))).toEqual({ eligible: false, reason: "already-reviewed" });
  });

  test("which decisions it can change", () => {
    for (const reason of ["settling", "ci-running", "not-asked", "too-many-failures"] as const) expect(canReviewNow({ eligible: false, reason })).toBe(true);
    for (const reason of ["closed", "draft", "conflicts", "ci-failing", "hands-off", "label", "own", "already-reviewed"] as const) expect(canReviewNow({ eligible: false, reason })).toBe(false);
    expect(canReviewNow({ eligible: true })).toBe(true);
  });
});

describe("queue helpers", () => {
  test("CI is asked for only when everything else says yes and the rules look at it", () => {
    expect(needsCiNow({ eligible: false, reason: "draft" }, DEFAULT_RULES)).toBe(false);
    expect(needsCiNow({ eligible: true }, DEFAULT_RULES)).toBe(true);
    expect(needsCiNow({ eligible: true }, { ...DEFAULT_RULES, ciMaxWaitMs: 0 })).toBe(false);
    expect(needsCiNow({ eligible: true }, { ...DEFAULT_RULES, ciMaxWaitMs: 0, ci: "not-failing" })).toBe(true);
    // Now: no wait for CI, but a red one still stops it.
    expect(needsCiNow({ eligible: true }, { ...DEFAULT_RULES, ciMaxWaitMs: 0 }, true)).toBe(false);
    expect(needsCiNow({ eligible: true }, DEFAULT_RULES, true)).toBe(false);
  });

  test("when a waiting pull request is looked at again", () => {
    const rules = { ...DEFAULT_RULES, settleMs: 180_000, ciMaxWaitMs: 600_000 };
    expect(reconsiderAt("settling", { firstSeenAt: 1000, rules })).toBe(181_000);
    expect(reconsiderAt("ci-running", { firstSeenAt: 1000, rules })).toBe(601_000);
    expect(reconsiderAt("ci-running", { firstSeenAt: 1000, rules: { ...rules, ci: "passing" } })).toBeUndefined();
    expect(reconsiderAt("draft", { firstSeenAt: 1000, rules })).toBeUndefined();
  });

  test("the ones you asked for go first, each group keeps its order", () => {
    expect(forcedFirst([1, 2, 3, 4, 5], (n) => n === 4 || n === 2)).toEqual([2, 4, 1, 3, 5]);
  });
});
