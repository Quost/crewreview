import { describe, expect, test } from "bun:test";
import { EFFORT_LEVELS, seatChoices, type EffortLevel } from "../src/index.ts";

describe("what a seat can be asked for", () => {
  test("a harness that takes a model and an effort offers them", () => {
    const claude = seatChoices("claude");
    expect(claude.models).toContain("claude-opus-5-5");
    expect(claude.efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(seatChoices("kiro").efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
    expect(seatChoices("codex").efforts).toEqual(["minimal", "low", "medium", "high", "xhigh", "max", "ultra"]);
    expect(seatChoices("codex").models).toContain("gpt-6.1-sol");
    expect(seatChoices("kilo-gateway").models).toEqual(["auto-free"]);
  });

  test("every effort a harness takes is a level the dashboard has a label for", () => {
    for (const harness of ["claude", "codex", "kiro", "kilo-gateway"]) {
      for (const effort of seatChoices(harness).efforts) expect(EFFORT_LEVELS).toContain(effort as EffortLevel);
    }
  });

  test("an agent with no known names gets nothing to pick from, and the lists can't be edited through a result", () => {
    expect(seatChoices("opencode")).toEqual({ models: [], efforts: [] });
    expect(seatChoices("auto")).toEqual({ models: [], efforts: [] });
    const a = seatChoices("claude");
    a.models.push("mine");
    a.efforts.length = 0;
    expect(seatChoices("claude").models).not.toContain("mine");
    expect(seatChoices("claude").efforts).toEqual(["low", "medium", "high", "xhigh", "max"]);
  });
});
