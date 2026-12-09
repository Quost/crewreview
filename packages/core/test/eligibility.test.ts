import { describe, expect, test } from "bun:test";
import { DEFAULT_RULES, needsCi, reviewEligibility, splitInline, type EligibilityInput, type PullRequest } from "../src/index.ts";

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

const input = (p: Partial<EligibilityInput> = {}): EligibilityInput => ({
  pr: pr(),
  me: "Quost",
  rules: DEFAULT_RULES,
  failuresOnHead: 0,
  firstSeenAt: 0,
  now: 60 * 60_000,
  ci: "green",
  ...p,
});

describe("review eligibility", () => {
  test("a settled, green pull request from someone else is reviewed", () => {
    expect(reviewEligibility(input())).toEqual({ eligible: true });
  });

  test("each rule skips with its reason", () => {
    const cases: [Partial<EligibilityInput>, string][] = [
      [{ pr: pr({ state: "merged" }) }, "closed"],
      [{ pr: pr({ draft: true }) }, "draft"],
      [{ pr: pr({ authorIsBot: true }) }, "bot-author"],
      [{ pr: pr({ author: "quost" }) }, "own"],
      [{ rules: { ...DEFAULT_RULES, authors: "mine" } }, "not-own"],
      [{ pr: pr({ labels: ["No-AI-Review"] }) }, "label"],
      [{ rules: { ...DEFAULT_RULES, baseBranches: ["develop"] } }, "base-branch"],
      [{ reviewedSha: "h2" }, "already-reviewed"],
      [{ failuresOnHead: 2 }, "too-many-failures"],
      [{ firstSeenAt: 60 * 60_000 - 1000 }, "settling"],
      [{ ci: "running", firstSeenAt: 50 * 60_000 }, "ci-running"],
    ];
    for (const [over, reason] of cases) expect(reviewEligibility(input(over))).toEqual({ eligible: false, reason } as never);
  });

  test("own pull requests when asked, and CI waits only so long", () => {
    expect(reviewEligibility(input({ pr: pr({ author: "Quost" }), rules: { ...DEFAULT_RULES, authors: "all" } })).eligible).toBe(true);
    expect(reviewEligibility(input({ ci: "running", firstSeenAt: 0, now: 46 * 60_000 })).eligible).toBe(true);
    expect(reviewEligibility(input({ reviewedSha: "h1" })).eligible).toBe(true);
  });

  describe("ci requirement", () => {
    const rules = (ci: "any" | "not-failing" | "passing") => ({ ...DEFAULT_RULES, ci });
    test("any keeps today's behavior: red is reviewed", () => {
      expect(reviewEligibility(input({ ci: "red" })).eligible).toBe(true);
    });
    test("not-failing skips red and still reviews unknown, none and green", () => {
      expect(reviewEligibility(input({ rules: rules("not-failing"), ci: "red" }))).toEqual({ eligible: false, reason: "ci-failing" });
      for (const ci of ["green", "green-with-warnings", "none", "unknown"] as const) expect(reviewEligibility(input({ rules: rules("not-failing"), ci })).eligible).toBe(true);
    });
    test("not-failing waits for running CI only up to ciMaxWait", () => {
      expect(reviewEligibility(input({ rules: rules("not-failing"), ci: "running", firstSeenAt: 50 * 60_000 }))).toEqual({ eligible: false, reason: "ci-running" });
      expect(reviewEligibility(input({ rules: rules("not-failing"), ci: "running", firstSeenAt: 0, now: 46 * 60_000 })).eligible).toBe(true);
    });
    test("passing reviews green, green with warnings and no CI", () => {
      for (const ci of ["green", "green-with-warnings", "none"] as const) expect(reviewEligibility(input({ rules: rules("passing"), ci })).eligible).toBe(true);
    });
    test("passing waits for running CI with no time cap and skips red", () => {
      expect(reviewEligibility(input({ rules: rules("passing"), ci: "running", firstSeenAt: 0, now: 24 * 60 * 60_000 }))).toEqual({ eligible: false, reason: "ci-running" });
      expect(reviewEligibility(input({ rules: rules("passing"), ci: "red" }))).toEqual({ eligible: false, reason: "ci-failing" });
      expect(reviewEligibility(input({ rules: rules("passing"), ci: "unknown" }))).toEqual({ eligible: false, reason: "ci-running" });
    });
    test("the daemon asks for CI when the rules need it", () => {
      expect(needsCi({ ...DEFAULT_RULES, ciMaxWaitMs: 0 })).toBe(false);
      expect(needsCi({ ...DEFAULT_RULES, ciMaxWaitMs: 0, ci: "not-failing" })).toBe(true);
      expect(needsCi(DEFAULT_RULES)).toBe(true);
    });
  });

  describe("conflicts", () => {
    const skip = { ...DEFAULT_RULES, conflicts: "skip" as const };
    test("review (the default) ignores them", () => {
      expect(reviewEligibility(input({ pr: pr({ conflicts: true }) })).eligible).toBe(true);
    });
    test("skip leaves a conflicting pull request and reviews an unknown or clean one", () => {
      expect(reviewEligibility(input({ rules: skip, pr: pr({ conflicts: true }) }))).toEqual({ eligible: false, reason: "conflicts" });
      expect(reviewEligibility(input({ rules: skip, pr: pr({ conflicts: false }) })).eligible).toBe(true);
      expect(reviewEligibility(input({ rules: skip, pr: pr() })).eligible).toBe(true);
    });
  });

  describe("trigger asked", () => {
    const asked = { ...DEFAULT_RULES, trigger: "asked" as const };
    const notAsked = { eligible: false, reason: "not-asked" } as const;
    test("all reviews without being asked", () => {
      expect(reviewEligibility(input()).eligible).toBe(true);
    });
    test("nobody asked: skipped", () => {
      expect(reviewEligibility(input({ rules: asked }))).toEqual(notAsked);
      expect(reviewEligibility(input({ rules: asked, pr: pr({ requestedReviewers: ["bob"], labels: ["bug"] }) }))).toEqual(notAsked);
    });
    test("a review request for the crew's account counts, whatever the case", () => {
      expect(reviewEligibility(input({ rules: asked, pr: pr({ requestedReviewers: ["bob", "QUOST"] }) })).eligible).toBe(true);
    });
    test("the ask label counts, whatever the case, and can be renamed", () => {
      expect(reviewEligibility(input({ rules: asked, pr: pr({ labels: ["CrewReview"] }) })).eligible).toBe(true);
      expect(reviewEligibility(input({ rules: { ...asked, askLabel: "ai" }, pr: pr({ labels: ["crewreview"] }) }))).toEqual(notAsked);
      expect(reviewEligibility(input({ rules: { ...asked, askLabel: "ai" }, pr: pr({ labels: ["AI"] }) })).eligible).toBe(true);
    });
    test("a push after an earlier review keeps being reviewed", () => {
      expect(reviewEligibility(input({ rules: asked, reviewedSha: "h1" })).eligible).toBe(true);
    });
    test("the head already reviewed stays already-reviewed", () => {
      expect(reviewEligibility(input({ rules: asked, reviewedSha: "h2" }))).toEqual({ eligible: false, reason: "already-reviewed" });
    });
  });

  test("inline only on lines the diff shows", () => {
    const lines = new Map([["a.ts", new Set([3, 4])]]);
    const r = splitInline([{ path: "a.ts", line: 3 }, { path: "a.ts", line: 9 }, { path: "b.ts", line: 1 }], (p) => lines.get(p));
    expect(r.inline).toEqual([{ path: "a.ts", line: 3 }]);
    expect(r.outside).toHaveLength(2);
  });
});
