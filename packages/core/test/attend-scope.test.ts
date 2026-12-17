import { describe, expect, test } from "bun:test";
import { attendScope, needsPermission } from "../src/attend-scope.ts";

describe("whose pull requests the attendant answers", () => {
  test("yours, by default, as always", () => {
    expect(attendScope("mine", true)).toEqual({ serve: true, theirs: false });
  });
  test("a colleague's is not touched unless the repository asks for it", () => {
    expect(attendScope("mine", false, "admin")).toEqual({ serve: false, reason: "not-yours" });
  });
  test("others only: yours are left alone", () => {
    expect(attendScope("others", true)).toEqual({ serve: false, reason: "not-yours" });
  });
  test("a colleague's is answered with push rights, and it is marked as theirs", () => {
    expect(attendScope("all", false, "write")).toEqual({ serve: true, theirs: true });
    expect(attendScope("others", false, "admin")).toEqual({ serve: true, theirs: true });
  });
  test("without push rights a colleague's is not answered, however the repository is set", () => {
    for (const p of ["read", "none", undefined] as const) expect(attendScope("all", false, p)).toEqual({ serve: false, reason: "no-push" });
  });
  test("your own never needs the permission check, and neither does the default", () => {
    expect(needsPermission("all", true)).toBe(false);
    expect(needsPermission("mine", false)).toBe(false);
    expect(needsPermission("all", false)).toBe(true);
    expect(needsPermission("others", false)).toBe(true);
  });
  test("all: yours are answered like before", () => {
    expect(attendScope("all", true)).toEqual({ serve: true, theirs: false });
  });
});
