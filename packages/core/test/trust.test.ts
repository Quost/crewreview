import { describe, expect, test } from "bun:test";
import { DEFAULT_POLICY, classifyFailingChecks, decideVerdict, needsFullRead, resolveReview, trustLevel, type LensResult, type TrustInput } from "../src/index.ts";

const lens = (p: Partial<LensResult> = {}): LensResult => ({ lens: "correctness", harness: "kiro", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 1, ...p });
const base: TrustInput = { findings: [], lenses: [lens()], ci: "green", changedLines: 100, maxChangedLines: 1500, verifierRan: true, partial: false };

const ready = { level: "ready" as const, reasons: [], failing: [] };

describe("review confidence", () => {
  test.each([
    ["everything read, verified", {}, "trusted", []],
    ["no CI at all", { ci: "none" as const }, "trusted", []],
    ["too large", { changedLines: 2000 }, "untrusted", ["too-large"]],
    ["a lens failed", { lenses: [lens(), lens({ lens: "security", status: "failed" })] }, "partial", ["lens-failed"]],
    ["partial without saying what", { lenses: [lens({ coverage: "partial" })] }, "partial", ["lens-failed"]],
    ["a file no lens read", { lenses: [lens({ coverage: "partial", uncovered: ["docs/STATUS.md"] })] }, "partial", ["files-unread"]],
    ["no verifier", { verifierRan: false }, "partial", ["verifier-missing"]],
    ["verifier skipped on purpose", { verifierRan: false, verifierSkipped: true }, "partial", ["verifier-skipped"]],
    ["only some lenses asked", { partial: true }, "partial", ["some-lenses"]],
    ["red CI says nothing about the review", { ci: "red" as const, ciFailing: ["test"] }, "trusted", []],
    ["a blocker open says nothing about the review", { findings: [{ severity: "blocker" as const }] }, "trusted", []],
    ["a major open says nothing about the review", { findings: [{ severity: "major" as const }] }, "trusted", []],
    ["CI running says nothing about the review", { ci: "running" as const }, "trusted", []],
  ])("%s", (_name, change, level, reasons) => {
    expect(trustLevel({ ...base, ...change })).toMatchObject({ level, reasons } as never);
  });

  test("too large wins over the reasons for partial", () => {
    expect(trustLevel({ ...base, changedLines: 2000, verifierRan: false })).toMatchObject({ level: "untrusted", reasons: ["too-large"] });
  });
});

describe("merge readiness", () => {
  test.each([
    ["green, nothing open", {}, "ready", []],
    ["no CI", { ci: "none" as const }, "ready", []],
    ["a blocker open", { findings: [{ severity: "blocker" as const }] }, "blocked", ["blocker-open"]],
    ["a major open", { findings: [{ severity: "major" as const }, { severity: "nit" as const }] }, "attention", ["major-open"]],
    ["CI running", { ci: "running" as const }, "attention", ["ci-pending"]],
    ["CI unknown", { ci: "unknown" as const }, "attention", ["ci-pending"]],
    ["red on a test job", { ci: "red" as const, ciFailing: ["test", "audit"] }, "blocked", ["ci-red"]],
    ["red without names: assume related", { ci: "red" as const }, "blocked", ["ci-red"]],
    ["red on an unknown job: assume related", { ci: "red" as const, ciFailing: ["frobnicate"] }, "blocked", ["ci-red"]],
    ["red on an audit only", { ci: "red" as const, ciFailing: ["audit"] }, "attention", ["ci-red-unrelated"]],
    ["unrelated red and a blocker", { ci: "red" as const, ciFailing: ["audit"], findings: [{ severity: "blocker" as const }] }, "blocked", ["blocker-open", "ci-red-unrelated"]],
    ["unrelated red and a major", { ci: "red" as const, ciFailing: ["audit"], findings: [{ severity: "major" as const }] }, "attention", ["ci-red-unrelated", "major-open"]],
  ])("%s", (_name, change, level, reasons) => {
    expect(trustLevel({ ...base, ...change }).merge).toMatchObject({ level, reasons } as never);
  });

  test("the failing checks are named only while CI is red", () => {
    expect(trustLevel({ ...base, ci: "red", ciFailing: ["audit", "test"] }).merge.failing).toEqual(["audit", "test"]);
    expect(trustLevel({ ...base, ci: "green", ciFailing: ["old"] }).merge).toEqual(ready);
  });
});

describe("which failing checks say something about the change", () => {
  test.each([
    [["test"], false],
    [["Lint", "build"], false],
    [["unit tests (ubuntu)"], false],
    [["audit"], true],
    [["dependency-review", "license-check-audit"], false],
    [["dependency-review", "CodeQL"], true],
    [["security-audit-test"], false],
    [["frobnicate"], false],
    [["audit", "frobnicate"], false],
    [[], false],
  ])("%j: probably unrelated is %p", (names, unrelated) => {
    expect(classifyFailingChecks(names).probablyUnrelated).toBe(unrelated);
  });

  test("splits the names", () => {
    expect(classifyFailingChecks(["audit", "test", "x"])).toEqual({ related: ["test", "x"], unrelated: ["audit"], probablyUnrelated: false });
  });
});

describe("what a review may do", () => {
  const input = { findings: [], lenses: [lens()], ci: "green" as const, changedLines: 10, verifierRan: true, partial: false };
  const blocker = { id: "F1", lens: "correctness", lenses: ["correctness"], path: "a.ts", line: 1, severity: "blocker" as const, title: "t", body: "b", confidence: "high" as const };

  test("never: a blocker comments instead of requesting changes", () => {
    expect(decideVerdict({ ...input, findings: [blocker] }, DEFAULT_POLICY).event).toBe("request_changes");
    expect(decideVerdict({ ...input, findings: [blocker] }, { ...DEFAULT_POLICY, requestChangesAt: "never" }).event).toBe("comment");
  });

  test("requireTrusted: no approval unless the review is trusted", () => {
    const policy = { ...DEFAULT_POLICY, allowApprove: true, requireTrusted: true };
    expect(decideVerdict({ ...input, trust: { level: "trusted", reasons: [], merge: ready } }, policy).event).toBe("approve");
    expect(decideVerdict({ ...input, trust: { level: "partial", reasons: ["files-unread"], merge: ready } }, policy)).toMatchObject({ event: "comment", reasons: ["not-trusted"] });
  });

  test("requireTrusted: a change that is not ready to merge is not approved, even if the review is whole", () => {
    const policy = { ...DEFAULT_POLICY, allowApprove: true, requireTrusted: true };
    const merge = { level: "attention" as const, reasons: ["major-open" as const], failing: [] };
    expect(decideVerdict({ ...input, trust: { level: "trusted", reasons: [], merge } }, policy)).toMatchObject({ event: "comment", reasons: expect.arrayContaining(["not-trusted"]) });
  });

  test("red CI is never approved, whatever its failing checks look like", () => {
    const policy = { ...DEFAULT_POLICY, allowApprove: true };
    const t = trustLevel({ ...base, ci: "red", ciFailing: ["audit"] });
    expect(decideVerdict({ ...input, ci: "red", trust: t }, policy)).toMatchObject({ event: "comment", reasons: ["ci-not-green"] });
    expect(decideVerdict({ ...input, ci: "red", trust: t }, { ...policy, requireTrusted: true }).reasons).toContain("not-trusted");
  });
});

describe("a repository's review settings", () => {
  const global = { profile: "standard" as const, lenses: ["correctness", "contracts", "tests", "docs"], verifierRaise: true, policy: DEFAULT_POLICY, severityStyle: "crewreview" as const, labels: {}, maxNits: 5, maxMinors: 3, verifier: true, context: "full" as const, threads: {} };

  test("its own values over the global ones; unset follows them", () => {
    const r = resolveReview(global, { requestChangesAt: "never", allowApprove: true, severityStyle: "signs", maxNits: 2 });
    expect(r).toMatchObject({ profile: "standard", lenses: global.lenses, severityStyle: "signs", maxNits: 2, policy: { requestChangesAt: "never", allowApprove: true, approveBlockedAt: "major" } });
    expect(resolveReview(global)).toEqual({ ...global, verifyScope: "all", deltaFirst: false });
  });

  test("fast trims the contracts and docs lenses and the verifier's raises, unless the repository lists its lenses", () => {
    expect(resolveReview(global, { profile: "fast" })).toMatchObject({ lenses: ["correctness", "tests"], verifierRaise: false });
    expect(resolveReview(global, { profile: "fast", lenses: ["contracts"] }).lenses).toEqual(["contracts"]);
  });

  test("its own size limit for an approval over the global one", () => {
    expect(DEFAULT_POLICY.approveMaxChangedLines).toBe(50_000);
    expect(resolveReview(global, { approveMaxChangedLines: 200_000 }).policy.approveMaxChangedLines).toBe(200_000);
    expect(resolveReview(global, {}).policy.approveMaxChangedLines).toBe(50_000);
  });

  test("gate approves only a trusted review, unless the repository says otherwise", () => {
    expect(resolveReview(global, { profile: "gate" }).policy.requireTrusted).toBe(true);
    expect(resolveReview(global, { profile: "gate", requireTrusted: false }).policy.requireTrusted).toBe(false);
  });
});

describe("a review that read only the delta", () => {
  const input = { findings: [], lenses: [], ci: "green" as const, changedLines: 10, verifierRan: true, partial: false };
  const policy = { ...DEFAULT_POLICY, allowApprove: true };

  test("never approves: at most a comment, for the delta-only reason", () => {
    expect(decideVerdict(input, policy).event).toBe("approve");
    expect(decideVerdict({ ...input, deltaOnly: true }, policy)).toMatchObject({ event: "comment", reasons: ["delta-only"] });
  });

  test("still requests changes for a blocker it found", () => {
    const blocker = { id: "F1", lens: "correctness", lenses: ["correctness"], path: "a.ts", line: 1, severity: "blocker" as const, title: "t", body: "b", confidence: "high" as const };
    expect(decideVerdict({ ...input, findings: [blocker], deltaOnly: true }, policy).event).toBe("request_changes");
  });

  test("a full read is queued only when delta-only was the one thing in the way, and a full read never asks for another", () => {
    expect(needsFullRead(decideVerdict({ ...input, deltaOnly: true }, policy))).toBe(true);
    expect(needsFullRead(decideVerdict({ ...input, deltaOnly: true }, DEFAULT_POLICY))).toBe(false);
    expect(needsFullRead(decideVerdict({ ...input, deltaOnly: true, ci: "red" }, policy))).toBe(false);
    expect(needsFullRead(decideVerdict(input, policy))).toBe(false);
  });
});
