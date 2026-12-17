import { describe, expect, test } from "bun:test";
import { ABUSE_PAUSE_MAX_MS, ABUSE_PAUSE_MS, abusePause, isSecondaryLimit, WRITE_GAP_MS, writeDelay } from "../src/index.ts";

describe("isSecondaryLimit", () => {
  test("a 422 with code abuse is the host asking to slow down", () => {
    expect(isSecondaryLimit({ status: 422, message: "Validation Failed", codes: ["abuse"] })).toBe(true);
  });
  test("a 403 or 429 that says secondary rate limit", () => {
    expect(isSecondaryLimit({ status: 403, message: "You have exceeded a secondary rate limit." })).toBe(true);
    expect(isSecondaryLimit({ status: 429, message: "Too Many Requests", retryAfter: true })).toBe(true);
  });
  test("a Retry-After on a 403 counts, on a 404 it doesn't", () => {
    expect(isSecondaryLimit({ status: 403, message: "Forbidden", retryAfter: true })).toBe(true);
    expect(isSecondaryLimit({ status: 404, message: "Not Found", retryAfter: true })).toBe(false);
  });
  test("an ordinary validation error or a missing permission is not", () => {
    expect(isSecondaryLimit({ status: 422, message: "Validation Failed", codes: ["missing_field"] })).toBe(false);
    expect(isSecondaryLimit({ status: 403, message: "Resource not accessible by personal access token" })).toBe(false);
  });
});

describe("abusePause", () => {
  test("a minute, then doubling, up to half an hour", () => {
    expect([1, 2, 3, 4, 5, 6, 9].map((n) => abusePause(n))).toEqual([ABUSE_PAUSE_MS, 120_000, 240_000, 480_000, 960_000, ABUSE_PAUSE_MAX_MS, ABUSE_PAUSE_MAX_MS]);
  });
  test("the host's Retry-After wins", () => {
    expect(abusePause(4, 5000)).toBe(5000);
  });
});

describe("writeDelay", () => {
  test("a second after the last write, none before the first", () => {
    expect(writeDelay(undefined, 1000)).toBe(0);
    expect(writeDelay(10_000, 10_300)).toBe(WRITE_GAP_MS - 300);
    expect(writeDelay(10_000, 20_000)).toBe(0);
  });
});
