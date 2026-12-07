import { describe, expect, test } from "bun:test";
import { detailLines, spanOf, summarizeRunFailure } from "../src/index.ts";

describe("why a run ended", () => {
  test("a stall says how long without output, the output is only detail", () => {
    const s = summarizeRunFailure({ failure: "stalled", error: '[observability] upload failed { error: "getaddrinfo ENOTFOUND x" }', stallMs: 25 * 60_000, timeoutMs: 30 * 60_000 });
    expect(s).toEqual({ kind: "stalled", span: { unit: "min", value: 25 }, detail: ['[observability] upload failed { error: "getaddrinfo ENOTFOUND x" }'] });
  });

  test("a timeout says its own limit, not the stall limit", () => {
    expect(summarizeRunFailure({ failure: "timeout", error: "", stallMs: 60_000, timeoutMs: 30 * 60_000 })).toEqual({ kind: "timeout", span: { unit: "min", value: 30 }, detail: [] });
  });

  test("other failures stay as they are", () => {
    expect(summarizeRunFailure({ failure: "quota", error: "limit reached", stallMs: 60_000, timeoutMs: 60_000 })).toEqual({ kind: "other", failure: "quota", detail: ["limit reached"] });
  });

  test("a stall with no known limit falls back to the plain kind", () => {
    expect(summarizeRunFailure({ failure: "stalled", error: "x" }).kind).toBe("other");
  });

  test("a limit is whole minutes, or seconds under a minute, and never zero", () => {
    expect(spanOf(25 * 60_000)).toEqual({ unit: "min", value: 25 });
    expect(spanOf(90_000)).toEqual({ unit: "min", value: 2 });
    expect(spanOf(60_000)).toEqual({ unit: "min", value: 1 });
    expect(spanOf(45_000)).toEqual({ unit: "s", value: 45 });
    expect(spanOf(10)).toEqual({ unit: "s", value: 1 });
  });

  test("detail keeps each repeated line once, where it last appeared, and at most three", () => {
    const text = ["retry 1 failed", "other", "retry 2 failed", "retry 3 failed", "a", "b", "c"].join("\n");
    expect(detailLines(text)).toEqual(["a", "b", "c"]);
    expect(detailLines(["retry 1 failed", "x", "retry 2 failed"].join("\n"))).toEqual(["x", "retry 2 failed"]);
    expect(detailLines(undefined)).toEqual([]);
    expect(detailLines("\n\n  \n")).toEqual([]);
  });
});
