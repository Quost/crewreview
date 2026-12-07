import { describe, expect, test } from "bun:test";
import { detailLines, minutesOf, summarizeRunFailure } from "../src/index.ts";

describe("why a run ended", () => {
  test("a stall says how long without output, the output is only detail", () => {
    const s = summarizeRunFailure({ failure: "stalled", error: '[observability] upload failed { error: "getaddrinfo ENOTFOUND x" }', stallMs: 25 * 60_000, timeoutMs: 30 * 60_000 });
    expect(s).toEqual({ kind: "stalled", minutes: 25, detail: ['[observability] upload failed { error: "getaddrinfo ENOTFOUND x" }'] });
  });

  test("a timeout says its own limit, not the stall limit", () => {
    expect(summarizeRunFailure({ failure: "timeout", error: "", stallMs: 60_000, timeoutMs: 30 * 60_000 })).toEqual({ kind: "timeout", minutes: 30, detail: [] });
  });

  test("other failures stay as they are", () => {
    expect(summarizeRunFailure({ failure: "quota", error: "limit reached", stallMs: 60_000, timeoutMs: 60_000 })).toEqual({ kind: "other", failure: "quota", detail: ["limit reached"] });
  });

  test("a stall with no known limit falls back to the plain kind", () => {
    expect(summarizeRunFailure({ failure: "stalled", error: "x" }).kind).toBe("other");
  });

  test("minutes keep one decimal and never reach zero", () => {
    expect(minutesOf(90_000)).toBe(1.5);
    expect(minutesOf(25 * 60_000)).toBe(25);
    expect(minutesOf(10)).toBe(0.1);
  });

  test("detail keeps each repeated line once, where it last appeared, and at most three", () => {
    const text = ["retry 1 failed", "other", "retry 2 failed", "retry 3 failed", "a", "b", "c"].join("\n");
    expect(detailLines(text)).toEqual(["a", "b", "c"]);
    expect(detailLines(["retry 1 failed", "x", "retry 2 failed"].join("\n"))).toEqual(["x", "retry 2 failed"]);
    expect(detailLines(undefined)).toEqual([]);
    expect(detailLines("\n\n  \n")).toEqual([]);
  });
});
