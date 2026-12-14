import { describe, expect, test } from "bun:test";
import { mergeCoveragePass, needsCoveragePass, type Finding, type LensResult } from "../src/index.ts";

const lens = (p: Partial<LensResult> = {}): LensResult => ({ lens: "correctness", harness: "h", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 10, ...p });
const finding: Finding = { id: "x-0", lens: "correctness", lenses: ["correctness"], path: "a.ts", line: 1, severity: "minor", title: "t", body: "b", confidence: "high" };

describe("a second pass for coverage", () => {
  test("asks for the changed files an ok lens left out, once each", () => {
    const lenses = [lens({ coverage: "partial", uncovered: ["a.ts", "./b.ts"] }), lens({ lens: "tests", coverage: "partial", uncovered: ["a.ts"] })];
    expect(needsCoveragePass(lenses, ["a.ts", "b.ts", "c.ts"])).toEqual(["a.ts", "b.ts"]);
  });

  test("ignores files outside the change, failed lenses (they have their own retry) and complete ones", () => {
    expect(needsCoveragePass([lens({ coverage: "partial", uncovered: ["not-in-change.ts"] })], ["a.ts"])).toEqual([]);
    expect(needsCoveragePass([lens({ status: "failed", coverage: "partial", uncovered: ["a.ts"] })], ["a.ts"])).toEqual([]);
    expect(needsCoveragePass([lens()], ["a.ts"])).toEqual([]);
  });

  test("the second pass's findings join, and only files it also left out stay uncovered", () => {
    const first = lens({ coverage: "partial", uncovered: ["a.ts", "b.ts"], usage: { inputTokens: 5 } });
    const second = lens({ findings: [finding], coverage: "partial", uncovered: ["b.ts"], durationMs: 7, usage: { inputTokens: 3 } });
    expect(mergeCoveragePass(first, second)).toMatchObject({ coverage: "partial", uncovered: ["b.ts"], findings: [finding], durationMs: 17, usage: { inputTokens: 8 } });
  });

  test("covering everything makes the lens full again", () => {
    const merged = mergeCoveragePass(lens({ coverage: "partial", uncovered: ["a.ts"] }), lens());
    expect(merged).toMatchObject({ coverage: "full", uncovered: [] });
  });

  test("a second pass that failed or is missing changes nothing", () => {
    const first = lens({ coverage: "partial", uncovered: ["a.ts"] });
    expect(mergeCoveragePass(first, lens({ status: "failed" }))).toBe(first);
    expect(mergeCoveragePass(first, undefined)).toBe(first);
  });
});
