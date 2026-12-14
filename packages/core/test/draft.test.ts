import { describe, expect, test } from "bun:test";
import { changesTo, flatten, isDirty, repoDefaultState, repoResetBody, repoState, sameDraft, type RepoDefaults } from "../src/draft.ts";

describe("sameDraft", () => {
  test("ignores key order, at any depth", () => {
    expect(sameDraft({ a: 1, b: { c: 2, d: [1, 2] } }, { b: { d: [1, 2], c: 2 }, a: 1 })).toBe(true);
  });

  test("a key set to undefined is the same as a missing key", () => {
    expect(sameDraft({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(sameDraft({ a: 1 }, { a: 1, b: undefined })).toBe(true);
    expect(sameDraft({ a: { x: undefined } }, { a: {} })).toBe(true);
    expect(sameDraft({ a: 1, b: undefined }, { a: 1, c: undefined })).toBe(true);
  });

  test("null is a value, not the same as missing", () => {
    expect(sameDraft({ a: null }, {})).toBe(false);
    expect(sameDraft({ a: null }, { a: undefined })).toBe(false);
  });

  test("a different value, key or type is a difference", () => {
    expect(sameDraft({ a: 1 }, { a: 2 })).toBe(false);
    expect(sameDraft({ a: 1 }, { b: 1 })).toBe(false);
    expect(sameDraft({ a: 1 }, { a: 1, b: 2 })).toBe(false);
    expect(sameDraft({ a: 1 }, { a: "1" })).toBe(false);
    expect(sameDraft({ a: false }, { a: 0 })).toBe(false);
    expect(sameDraft({ a: "" }, {})).toBe(false);
  });

  test("arrays compare in order and are not objects", () => {
    expect(sameDraft(["a", "b"], ["a", "b"])).toBe(true);
    expect(sameDraft(["a", "b"], ["b", "a"])).toBe(false);
    expect(sameDraft(["a"], ["a", "b"])).toBe(false);
    expect(sameDraft([], {})).toBe(false);
    expect(sameDraft({ 0: "a" }, ["a"])).toBe(false);
  });

  test("primitives, NaN and undefined", () => {
    expect(sameDraft(1, 1)).toBe(true);
    expect(sameDraft(Number.NaN, Number.NaN)).toBe(true);
    expect(sameDraft(undefined, undefined)).toBe(true);
    expect(sameDraft(null, undefined)).toBe(false);
    expect(sameDraft("a", "b")).toBe(false);
  });

  test("isDirty is the opposite", () => {
    expect(isDirty({ a: 1 }, { a: 1 })).toBe(false);
    expect(isDirty({ a: 1 }, { a: 2 })).toBe(true);
  });
});

describe("changesTo", () => {
  test("lists only what differs, in the order asked", () => {
    const current = { "a.x": 1, "a.y": "on", "a.z": null };
    const target = { "a.x": 1, "a.y": "off", "a.z": 5 };
    expect(changesTo(current, target, ["a.z", "a.y", "a.x"])).toEqual([
      { key: "a.z", from: null, to: 5 },
      { key: "a.y", from: "on", to: "off" },
    ]);
  });

  test("defaults to the keys of the target, and skips keys the target does not have", () => {
    expect(changesTo({ a: 1, b: 2 }, { a: 1, b: 3 })).toEqual([{ key: "b", from: 2, to: 3 }]);
    expect(changesTo({ a: 1 }, { a: 2 }, ["a", "nope"])).toEqual([{ key: "a", from: 1, to: 2 }]);
  });

  test("nothing to change when already there", () => {
    expect(changesTo({ a: [1, 2] }, { a: [1, 2] })).toEqual([]);
  });
});

describe("flatten", () => {
  test("dotted keys, leaving out undefined and empty text", () => {
    expect(flatten({ severity: { nit: { icon: "·", label: "" } }, category: { tests: { icon: undefined, label: "T" } }, style: "x" })).toEqual({
      "severity.nit.icon": "·",
      "category.tests.label": "T",
      style: "x",
    });
    expect(flatten(undefined)).toEqual({});
  });
});

const DEFAULTS: RepoDefaults = {
  review: { mode: "inbox", authors: "others", reviewDrafts: false, reviewBots: false, baseBranches: [] },
  attend: { mode: "off", fromCrew: false, conflicts: false, ci: false, protectedFiles: "approve", decide: "own", autonomy: "standard", reReview: true, reReviewWho: "commented" },
};

describe("repo reset", () => {
  test("a repository at the defaults, following everything, has nothing to reset", () => {
    const r = { review: { ...DEFAULTS.review, skipLabels: ["x"] }, attend: { ...DEFAULTS.attend, maxAttempts: 3 } };
    expect(changesTo(repoState(r), repoDefaultState(DEFAULTS))).toEqual([]);
  });

  test("lists what differs: own values, own style, own look, attend switches", () => {
    const r = {
      review: { mode: "auto", authors: "all", reviewDrafts: true, reviewBots: false, baseBranches: ["main"], ci: "passing", trigger: "asked", askLabel: "go", allowApprove: false, requestSelf: "label", severityStyle: "signs", goals: { preset: "lean" }, threads: { total: 3 } },
      attend: { ...DEFAULTS.attend, mode: "auto", reReview: false, autoMerge: "squash", autonomy: "full", ci: true },
    };
    const keys = changesTo(repoState(r), repoDefaultState(DEFAULTS)).map((c) => c.key);
    expect(keys).toEqual([
      "review.mode",
      "review.authors",
      "review.trigger",
      "review.askLabel",
      "review.ci",
      "review.reviewDrafts",
      "review.baseBranches",
      "review.allowApprove",
      "review.style",
      "review.look",
      "review.requestSelf",
      "attend.mode",
      "attend.reReview",
      "attend.ci",
      "attend.autoMerge",
      "attend.autonomy",
    ]);
  });

  test("own labels or only knobs count as an own look and an own style; nothing set follows", () => {
    expect(repoState({ review: { mode: "inbox", authors: "others", labels: { severity: { nit: { icon: "·" } } } }, attend: { mode: "off" } })["review.look"]).toBe("own");
    expect(repoState({ review: { mode: "inbox", authors: "others", labels: {} }, attend: { mode: "off" } })["review.look"]).toBeNull();
    expect(repoState({ review: { mode: "inbox", authors: "others", maxNits: 0 }, attend: { mode: "off" } })["review.style"]).toBe("own");
    expect(repoState({ review: { mode: "inbox", authors: "others", threads: {} }, attend: { mode: "off" } })["review.style"]).toBeNull();
  });

  test("the request gives every follow-global value back as null and every other as the default", () => {
    const body = repoResetBody(DEFAULTS) as { review: Record<string, unknown>; attend: Record<string, unknown> };
    expect(body.review).toMatchObject({ mode: "inbox", authors: "others", reviewDrafts: false, reviewBots: false, baseBranches: [], trigger: null, askLabel: null, ci: null, conflicts: null, allowApprove: null, requestSelf: null, severityStyle: null, labels: null });
    expect(body.review.tune).toEqual({ profile: null, lenses: null, verify: null, verifierRaise: null, verifyScope: null, deltaFirst: null, context: null, maxNits: null, maxMinors: null, threads: null, goals: null });
    expect(body.attend).toMatchObject({ mode: "off", fromCrew: false, protectedFiles: "approve", decide: "own", autonomy: "standard", reReview: true, reReviewWho: "commented", autoMerge: null });
  });
});
