import { describe, expect, test } from "bun:test";
import { buildHash, HOME, parseHash, resolveHash, sameRoute } from "../src/routes.ts";

describe("reading an address", () => {
  test("a page alone", () => {
    expect(parseHash("#/inbox")).toEqual({ page: "inbox", query: {} });
    expect(parseHash("#inbox")).toEqual({ page: "inbox", query: {} });
  });
  test("an empty or unknown address lands on the home page", () => {
    expect(parseHash("")).toEqual({ page: HOME, query: {} });
    expect(parseHash("#/")).toEqual({ page: HOME, query: {} });
    expect(parseHash("#/nowhere/r12")).toEqual({ page: HOME, query: {} });
  });
  test("a parameter, slashes and all", () => {
    expect(parseHash("#/inbox/r12")).toEqual({ page: "inbox", param: "r12", query: {} });
    expect(parseHash("#/repos/acme/shop")).toEqual({ page: "repos", param: "acme/shop", query: {} });
    expect(parseHash("#/repos/group%20one/sub")).toEqual({ page: "repos", param: "group one/sub", query: {} });
  });
  test("a page that takes no parameter ignores one", () => {
    expect(parseHash("#/now/extra")).toEqual({ page: "now", query: {} });
  });
  test("the query, after ? or &, without the login token", () => {
    expect(parseHash("#/stats?days=30&repo=acme/shop")).toEqual({ page: "stats", query: { days: "30", repo: "acme/shop" } });
    expect(parseHash("#/reviews&filter=queued")).toEqual({ page: "reviews", query: { filter: "queued" } });
    expect(parseHash("#/now&token=abc")).toEqual({ page: "now", query: {} });
  });
  test("a broken escape is kept as it is", () => {
    expect(parseHash("#/tasks/%E0%A4")).toEqual({ page: "tasks", param: "%E0%A4", query: {} });
  });
});

describe("building an address", () => {
  test("page, parameter and query", () => {
    expect(buildHash({ page: "now" })).toBe("#/now");
    expect(buildHash({ page: "tasks", param: "t-1" })).toBe("#/tasks/t-1");
    expect(buildHash({ page: "repos", param: "acme/shop" })).toBe("#/repos/acme/shop");
    expect(buildHash({ page: "repos", param: "a b/c?d" })).toBe("#/repos/a%20b/c%3Fd");
    expect(buildHash({ page: "stats", query: { days: "30", repo: undefined, x: "" } })).toBe("#/stats?days=30");
  });
  test("drops a parameter the page doesn't take", () => {
    expect(buildHash({ page: "team", param: "x" })).toBe("#/team");
  });
  test("reads back to the same route", () => {
    for (const to of [{ page: "inbox", param: "f7" }, { page: "repos", param: "acme/api" }, { page: "stats", query: { days: "1", repo: "a/b" } }] as const) {
      const back = parseHash(buildHash(to));
      expect(sameRoute(back, to)).toBe(true);
    }
  });
});

describe("old addresses", () => {
  test("the inbox's ?item= becomes its own path", () => {
    expect(resolveHash("#/inbox?item=r12")).toEqual({ route: { page: "inbox", param: "r12", query: {} }, redirect: "#/inbox/r12" });
    expect(resolveHash("#/inbox&item=f3&x=1")).toEqual({ route: { page: "inbox", param: "f3", query: { x: "1" } }, redirect: "#/inbox/f3?x=1" });
  });
  test("a current address needs no redirect", () => {
    expect(resolveHash("#/inbox/r12")).toEqual({ route: { page: "inbox", param: "r12", query: {} } });
    expect(resolveHash("")).toEqual({ route: { page: HOME, query: {} } });
  });
});
