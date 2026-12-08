import { describe, expect, test } from "bun:test";
import { handsOff, orderWork, type StackPr, type WorkOrder } from "../src/index.ts";

interface W {
  pr: StackPr;
  repo: string;
  opened: number;
  updated: number;
}
const w = (number: number, opened: number, updated: number, o: { head?: string; base?: string; repo?: string } = {}): W => ({
  pr: { number, headRef: o.head ?? `b${number}`, baseRef: o.base ?? "main", headSha: `h${number}`, fromFork: false },
  repo: o.repo ?? "r",
  opened,
  updated,
});
const run = (items: W[], order: WorkOrder) => orderWork(items, order, (x) => x).map((x) => x.pr.number);

describe("work order", () => {
  const items = [w(1, 10, 50), w(2, 20, 20), w(3, 30, 40), w(4, 40, 10)];
  test("oldest opened first", () => expect(run(items, "oldest")).toEqual([1, 2, 3, 4]));
  test("newest opened first", () => expect(run(items, "newest")).toEqual([4, 3, 2, 1]));
  test("stale: longest without activity first", () => expect(run(items, "stale")).toEqual([4, 2, 3, 1]));
  test("recent: latest activity first", () => expect(run(items, "recent")).toEqual([1, 3, 2, 4]));
  test("ties go to the lower number", () => expect(run([w(5, 1, 1), w(3, 1, 1)], "oldest")).toEqual([3, 5]));
  test("an empty queue stays empty", () => expect(run([], "stale")).toEqual([]));

  test("a child never comes before its parent, whatever the order", () => {
    // 2 sits on 1 (its base is 1's branch). Newest first would put 2 ahead.
    const stack = [w(1, 10, 10, { head: "a" }), w(2, 20, 20, { head: "b", base: "a" }), w(3, 15, 15)];
    for (const order of ["oldest", "newest", "stale", "recent"] as const) {
      const got = run(stack, order);
      expect(got.indexOf(1)).toBeLessThan(got.indexOf(2));
      expect([...got].sort()).toEqual([1, 2, 3]);
    }
    expect(run(stack, "newest")).toEqual([1, 2, 3]);
  });

  test("a parent is pulled ahead of its child; the rest keeps the sorted order", () => {
    const stack = [w(1, 10, 10, { head: "a" }), w(2, 30, 30, { head: "b", base: "a" }), w(3, 20, 20), w(4, 25, 25)];
    // newest sorts 2, 4, 3, 1; placing 2 brings its parent 1 first.
    expect(run(stack, "newest")).toEqual([1, 2, 4, 3]);
  });

  test("stacks of different repositories don't mix", () => {
    const a = w(1, 10, 10, { head: "x", repo: "a" });
    const b = w(2, 5, 5, { head: "y", base: "x", repo: "b" });
    expect(run([a, b], "oldest")).toEqual([2, 1]);
  });
});

describe("hands off", () => {
  test("marked by hand", () => expect(handsOff({ marked: true, labels: [], skipLabels: ["x"] })).toBe("marked"));
  test("a skip label, in any case", () => expect(handsOff({ marked: false, labels: ["CrewReview:Skip"], skipLabels: ["crewreview:skip"] })).toBe("label"));
  test("neither", () => expect(handsOff({ marked: false, labels: ["bug"], skipLabels: ["crewreview:skip"] })).toBeUndefined());
});
