import { describe, expect, test } from "bun:test";
import { Store } from "../src/index.ts";

describe("an item whose try failed", () => {
  test("comes back as a candidate until maxAttempts, then is given up with the last reason", () => {
    const store = new Store(":memory:");
    const key = "thread:T1:c1";
    // A stalled run: the item stays `trying`, which attendDone leaves out, so the next check picks it up again.
    expect(store.failItems("acme", 5, [key], 3, 1, "stalled: no output for 25m")).toEqual([]);
    expect(store.attendDone("acme", 5).has(key)).toBe(false);
    expect(store.blockedItems("acme", 5)[0]).toMatchObject({ key, status: "trying", attempts: 1, reason: "stalled: no output for 25m" });

    expect(store.failItems("acme", 5, [key], 3, 2, "timeout: 40m")).toEqual([]);
    expect(store.attendDone("acme", 5).has(key)).toBe(false);

    // The last failure explains the item once it's given up.
    expect(store.failItems("acme", 5, [key], 3, 3, "stalled: no output for 25m")).toEqual([key]);
    expect(store.attendDone("acme", 5).has(key)).toBe(true);
    expect(store.blockedItems("acme", 5)[0]).toMatchObject({ key, status: "gave-up", attempts: 3, reason: "stalled: no output for 25m" });
  });

  test("a failure without a reason keeps the earlier one; retry and handled clear it", () => {
    const store = new Store(":memory:");
    store.failItems("acme", 6, ["a"], 5, 1, "parse: the answer wasn't valid JSON");
    store.failItems("acme", 6, ["a"], 5, 2);
    expect(store.blockedItems("acme", 6)[0]?.reason).toBe("parse: the answer wasn't valid JSON");
    store.markItems("acme", 6, ["a"], "handled");
    expect(store.blockedItems("acme", 6)).toEqual([]);
    store.markItems("acme", 6, ["b"], "needs-human");
    expect(store.blockedItems("acme", 6)[0]?.reason).toBeUndefined();
  });

  test("resetItems gives half-tried and given-up items another chance", () => {
    const store = new Store(":memory:");
    store.failItems("acme", 7, ["a"], 1, 1, "x");
    store.failItems("acme", 7, ["b"], 3, 1, "y");
    expect(store.resetItems("acme", 7)).toBe(2);
    expect(store.blockedItems("acme", 7)).toEqual([]);
  });
});
