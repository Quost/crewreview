import { describe, expect, test } from "bun:test";
import { claimWithoutChange, preferredReady, silentHumanKeys } from "../src/index.ts";

const dec = (key: string, action: "fixed" | "replied" | "declined" | "needs-human", reply = "") => ({ key, action, reply });

describe("silent needs-human and claims without change", () => {
  test("a needs-human with no reason is not a verdict", () => {
    const ds = [dec("a", "needs-human"), dec("b", "needs-human", "  "), dec("c", "needs-human", "Needs a product call"), dec("d", "replied", "ok"), dec("e", "fixed")];
    expect(silentHumanKeys(ds)).toEqual(["a", "b"]);
    expect(silentHumanKeys(ds, new Set(["a"]))).toEqual(["b"]);
    expect(silentHumanKeys([dec("c", "needs-human", "why")])).toEqual([]);
  });

  test("a summary of work with no change and nothing fixed or answered", () => {
    const summary = "mapeamentos corrigidos";
    expect(claimWithoutChange({ summary, changed: [], decisions: [dec("a", "needs-human"), dec("b", "needs-human")] })).toBe(true);
    expect(claimWithoutChange({ summary, changed: ["src/a.ts"], decisions: [dec("a", "needs-human")] })).toBe(false);
    expect(claimWithoutChange({ summary, changed: [], decisions: [dec("a", "replied", "yes")] })).toBe(false);
    expect(claimWithoutChange({ summary: " ", changed: [], decisions: [dec("a", "needs-human")] })).toBe(false);
  });

  test("doctor announces the configured default when it is ready", () => {
    expect(preferredReady(["claude", "codex"], "codex")).toBe("codex");
    expect(preferredReady(["claude", "codex"], "auto")).toBe("claude");
    expect(preferredReady(["claude", "codex"], "kiro")).toBe("claude");
    expect(preferredReady(["claude", "codex", "gemini"], "kiro", ["gemini", "codex"])).toBe("gemini");
    expect(preferredReady([], "codex")).toBeUndefined();
  });
});
