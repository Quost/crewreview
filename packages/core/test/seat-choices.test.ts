import { describe, expect, test } from "bun:test";
import { seatChoices } from "../src/index.ts";

describe("what a seat can be asked for", () => {
  test("a harness that takes a model and an effort offers them", () => {
    const claude = seatChoices("claude");
    expect(claude.models).toContain("claude-opus-5-5");
    expect(claude.efforts).toEqual(["low", "medium", "high"]);
    expect(seatChoices("codex").models).toContain("gpt-6.1-sol");
    expect(seatChoices("kilo-gateway").models).toEqual(["auto-free"]);
  });

  test("an agent with no known names gets nothing to pick from, and the lists can't be edited through a result", () => {
    expect(seatChoices("opencode")).toEqual({ models: [], efforts: [] });
    expect(seatChoices("auto")).toEqual({ models: [], efforts: [] });
    const a = seatChoices("claude");
    a.models.push("mine");
    a.efforts.length = 0;
    expect(seatChoices("claude").models).not.toContain("mine");
    expect(seatChoices("claude").efforts).toEqual(["low", "medium", "high"]);
  });
});
