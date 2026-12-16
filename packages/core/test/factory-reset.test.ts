import { describe, expect, test } from "bun:test";
import { factoryReset, inScope, isResetScope } from "../src/factory-reset.ts";

const defaults = { "review.profile": "lean", "review.lenses": ["correctness", "ui"], "review.maxNits": 3, "limits.dailyRuns": null, "git.name": null, "schedule.interval": "5m" };

describe("which settings a reset covers", () => {
  test("lenses touches only the lens set", () => {
    expect(inScope("lenses", "review.lenses")).toBe(true);
    expect(inScope("lenses", "review.profile")).toBe(false);
  });
  test("review covers every review setting and nothing else", () => {
    expect(inScope("review", "review.maxNits")).toBe(true);
    expect(inScope("review", "schedule.interval")).toBe(false);
  });
  test("all leaves the git identity alone", () => {
    expect(inScope("all", "schedule.interval")).toBe(true);
    expect(inScope("all", "git.name")).toBe(false);
  });
  test("an unknown scope is refused", () => {
    expect(isResetScope("everything")).toBe(false);
    expect(isResetScope("all")).toBe(true);
  });
});

describe("the plan", () => {
  const current = { "review.profile": "standard", "review.lenses": ["correctness", "ui"], "review.maxNits": 9, "limits.dailyRuns": 40, "git.name": "Ada", "schedule.interval": "1m" };
  test("lists only what differs, and what each becomes", () => {
    const p = factoryReset("review", current, defaults, ["mine"]);
    expect(p.changes).toEqual([
      { key: "review.maxNits", from: 9, to: 3 },
      { key: "review.profile", from: "standard", to: "lean" },
    ]);
    expect(p.values).toEqual({ "review.maxNits": 3, "review.profile": "lean" });
  });
  test("a review reset keeps your own lens files", () => {
    expect(factoryReset("review", current, defaults, ["mine"]).removeLenses).toEqual([]);
  });
  test("a lenses reset removes your files, and brings the lens set back", () => {
    const p = factoryReset("lenses", { ...current, "review.lenses": ["mine"] }, defaults, ["zeta", "mine"]);
    expect(p.removeLenses).toEqual(["mine", "zeta"]);
    expect(p.values).toEqual({ "review.lenses": ["correctness", "ui"] });
  });
  test("an optional setting goes back to empty, written as null", () => {
    expect(factoryReset("all", current, defaults, []).values["limits.dailyRuns"]).toBeNull();
  });
  test("git identity is never in a plan", () => {
    expect(Object.keys(factoryReset("all", current, defaults, []).values)).not.toContain("git.name");
  });
  test("already recommended: nothing to do", () => {
    expect(factoryReset("all", defaults, defaults, []).changes).toEqual([]);
  });
  test("same inputs, same plan", () => {
    expect(factoryReset("all", current, defaults, ["b", "a"])).toEqual(factoryReset("all", current, defaults, ["a", "b"]));
  });
  test("a setting that follows the profile is cleared, not pinned", () => {
    const p = factoryReset("review", { "review.profile": "solo", "review.verifyScope": "serious" }, { "review.profile": "standard", "review.verifyScope": "all" }, []);
    expect(p.values).toEqual({ "review.profile": "standard", "review.verifyScope": null });
    expect(p.changes.find((c) => c.key === "review.verifyScope")?.to).toBe("all");
  });
});
