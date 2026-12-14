import { describe, expect, test } from "bun:test";
import { createTranslator } from "@crewreview/i18n";
import { ApiError } from "../src/api.ts";
import { errorText } from "../src/errors.ts";
import { hashWithItem, nextAfter } from "../src/selection.ts";

describe("the next item after an action", () => {
  test("the one after the acted item", () => {
    expect(nextAfter(["a", "b", "c"], "b", ["a", "c"])).toBe("c");
  });
  test("the one before when the acted item was last", () => {
    expect(nextAfter(["a", "b", "c"], "c", ["a", "b"])).toBe("b");
  });
  test("the same item when it is still there (the action failed or it stays)", () => {
    expect(nextAfter(["a", "b", "c"], "b", ["a", "b", "c"])).toBe("b");
  });
  test("skips items that left the list meanwhile", () => {
    expect(nextAfter(["a", "b", "c", "d"], "b", ["a", "d"])).toBe("d");
    expect(nextAfter(["a", "b", "c", "d"], "d", ["a"])).toBe("a");
  });
  test("the first new item when nothing from before is left, and none when the list is empty", () => {
    expect(nextAfter(["a"], "a", ["z"])).toBe("z");
    expect(nextAfter(["a"], "a", [])).toBeUndefined();
  });
});

describe("the item in the address", () => {
  test("sets it, keeping the page", () => {
    expect(hashWithItem("#/inbox", "r12")).toBe("#/inbox?item=r12");
    expect(hashWithItem("#/inbox?item=r1", "f3")).toBe("#/inbox?item=f3");
  });
  test("keeps other parameters, and reads the & form the router accepts", () => {
    expect(hashWithItem("#/inbox?x=1&item=r1", "r2")).toBe("#/inbox?x=1&item=r2");
    expect(hashWithItem("#/inbox&item=r1", "r2")).toBe("#/inbox?item=r2");
  });
  test("removes it when nothing is selected", () => {
    expect(hashWithItem("#/inbox?item=r1", undefined)).toBe("#/inbox");
    expect(hashWithItem("#/inbox", undefined)).toBe("#/inbox");
  });
});

describe("error text", () => {
  const t = createTranslator("en");
  test("a daemon that can't be reached", () => {
    expect(errorText(t, new TypeError("Failed to fetch"))).toBe(t.t("web.setup.unreachable"));
  });
  test("what the daemon answered, its message first", () => {
    expect(errorText(t, new ApiError(500, { error: "boom", message: "disk full" }))).toBe("Reason: disk full");
    expect(errorText(t, new ApiError(404, { error: "not-found" }))).toBe("Reason: not-found");
    expect(errorText(t, new ApiError(502, {}))).toBe("Reason: HTTP 502");
  });
  test("anything else", () => {
    expect(errorText(t, new Error("nope"))).toBe("Reason: nope");
    expect(errorText(t, undefined)).toBe("Something went wrong.");
  });
});
