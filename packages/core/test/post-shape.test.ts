import { describe, expect, test } from "bun:test";
import { MAX_TITLE_CHARS, mergeByCause, newReasons, shapeFinding, suggestionFor } from "../src/post-shape.ts";
import type { Finding } from "../src/model.ts";

const f = (id: string, extra: Partial<Finding> = {}): Finding => ({ id, lens: "docs", lenses: ["docs"], path: "README.md", line: 1, severity: "minor", title: `t ${id}`, body: "b", confidence: "high", ...extra });

describe("reasons said once", () => {
  test("red CI already in the merge line is not said again", () => {
    expect(newReasons(["ci-not-green", "approve-disabled"], ["ci-red"])).toEqual(["approve-disabled"]);
  });
  test("a reason nobody said above stays", () => {
    expect(newReasons(["ci-not-green"], [])).toEqual(["ci-not-green"]);
  });
  test("a failed lens named by the trust line is dropped from the verdict line", () => {
    expect(newReasons(["lens-failed", "partial-review"], ["lens-failed"])).toEqual(["partial-review"]);
  });
});

describe("the shape of a finding", () => {
  test("a short one comes back whole", () => {
    expect(shapeFinding({ title: "Missing null check", body: "It crashes on empty input. Add a guard." })).toEqual({ title: "Missing null check", visible: "It crashes on empty input. Add a guard.", folded: "" });
  });
  test("past three sentences, the rest folds, word for word", () => {
    const body = "One. Two. Three. Four is here. Five.";
    const s = shapeFinding({ title: "x", body });
    expect(s.visible).toBe("One. Two. Three.");
    expect(s.folded).toBe("Four is here. Five.");
  });
  test("a paragraph after a blank line folds as it is", () => {
    const s = shapeFinding({ title: "x", body: "What is wrong.\n\n```ts\nconst a = 1;\n```" });
    expect(s.visible).toBe("What is wrong.");
    expect(s.folded).toBe("```ts\nconst a = 1;\n```");
  });
  test("about 60 words show at most", () => {
    const long = `${Array.from({ length: 50 }, () => "word").join(" ")}. ${Array.from({ length: 30 }, () => "more").join(" ")}.`;
    const s = shapeFinding({ title: "x", body: long });
    expect(s.visible.split(" ").length).toBe(50);
    expect(s.folded.startsWith("more")).toBe(true);
  });
  test("a long title is cut at a word, and kept whole in the fold", () => {
    const title = "The import worker retries a failed batch forever and never reports the failure to the operator who started it";
    const s = shapeFinding({ title, body: "Short." });
    expect([...s.title].length).toBeLessThanOrEqual(MAX_TITLE_CHARS);
    expect(s.title.endsWith("…")).toBe(true);
    expect(s.folded).toBe(title);
  });
  test("a period inside code does not end a sentence", () => {
    const s = shapeFinding({ title: "x", body: "Call `a.b()` first. Then this. And that. And one more." });
    expect(s.visible).toBe("Call `a.b()` first. Then this. And that.");
  });
  test("nothing is ever lost", () => {
    const body = "A. B. C. D.\n\nE";
    const s = shapeFinding({ title: "x", body });
    expect(`${s.visible} ${s.folded}`.replace(/\s+/g, "")).toBe(body.replace(/\s+/g, ""));
  });
});

describe("one comment per cause", () => {
  test("same cause, file and lens: one finding, the others listed, the worst severity kept", () => {
    const out = mergeByCause([f("F1", { cause: "stale-docs", line: 3 }), f("F2", { cause: "stale-docs", line: 40, severity: "major" })]);
    expect(out).toHaveLength(1);
    expect(out[0]!.severity).toBe("major");
    expect(out[0]!.alsoAt).toEqual([{ path: "README.md", line: 40 }]);
  });
  test("two unrelated findings are never merged", () => {
    expect(mergeByCause([f("F1"), f("F2")])).toHaveLength(2);
    expect(mergeByCause([f("F1", { cause: "a" }), f("F2", { cause: "b" })])).toHaveLength(2);
    expect(mergeByCause([f("F1", { cause: "a" }), f("F2", { cause: "a", path: "other.md" })])).toHaveLength(2);
    expect(mergeByCause([f("F1", { cause: "a" }), f("F2", { cause: "a", lens: "tests" })])).toHaveLength(2);
  });
});

describe("one-click fixes", () => {
  const right = new Set([10, 11, 12]);
  test("one line on the diff, one line of code: offered", () => {
    expect(suggestionFor({ line: 11, suggestion: "const a = 2;" }, right)).toBe("const a = 2;");
  });
  test("a line outside the diff, a range, or a fenced snippet: not offered", () => {
    expect(suggestionFor({ line: 30, suggestion: "x" }, right)).toBeUndefined();
    expect(suggestionFor({ line: 10, endLine: 12, suggestion: "x" }, right)).toBeUndefined();
    expect(suggestionFor({ line: 10, suggestion: "```ts\nx\n```" }, right)).toBeUndefined();
  });
  test("several lines with no endLine may have meant more lines: not offered", () => {
    expect(suggestionFor({ line: 10, suggestion: "a\nb" }, right)).toBeUndefined();
    expect(suggestionFor({ line: 10, endLine: 10, suggestion: "a\nb" }, right)).toBe("a\nb");
  });
});
