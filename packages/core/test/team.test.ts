import { describe, expect, test } from "bun:test";
import { normalizeTeam } from "../src/index.ts";

describe("a team from the dashboard", () => {
  test("trims the values and keeps the order of a job's seats", () => {
    const r = normalizeTeam({
      seats: { planner: { harness: "claude", model: " opus ", effort: "", dailyRuns: "40" }, fast: { harness: "codex" } },
      roles: { review: { seats: ["fast", "planner", "fast"], balance: "spread" } },
    });
    expect(r).toEqual({
      team: {
        seats: { planner: { harness: "claude", model: "opus", dailyRuns: 40 }, fast: { harness: "codex" } },
        roles: { review: { seats: ["fast", "planner"], balance: "spread" } },
      },
    });
  });

  test("a job may name a harness the crew knows, with its own settings", () => {
    expect(normalizeTeam({ seats: {}, roles: { verify: ["claude"] } }, { harnesses: ["claude"] })).toEqual({
      team: { seats: {}, roles: { verify: { seats: ["claude"], balance: "order" } } },
    });
    expect(normalizeTeam({ roles: { verify: ["claud"] } }, { harnesses: ["claude"] })).toMatchObject({ field: "roles.verify.seats" });
  });

  test("a job with no seats is left out, so it works as before", () => {
    expect(normalizeTeam({ seats: {}, roles: { review: [] } })).toEqual({ team: { seats: {}, roles: {} } });
  });

  test("what it refuses, and where", () => {
    expect(normalizeTeam({ seats: { Planner: { harness: "claude" } } })).toMatchObject({ field: "seats.Planner" });
    expect(normalizeTeam({ seats: { a: {} } })).toMatchObject({ field: "seats.a.harness" });
    expect(normalizeTeam({ seats: { a: { harness: "claude", dailyRuns: 0 } } })).toMatchObject({ field: "seats.a.dailyRuns" });
    expect(normalizeTeam({ seats: { a: { harness: "claude" } }, roles: { review: { seats: ["ghost"] } } })).toMatchObject({ field: "roles.review.seats" });
    expect(normalizeTeam({ seats: { a: { harness: "claude" } }, roles: { review: { seats: ["a"], balance: "fastest" } } })).toMatchObject({ field: "roles.review.balance" });
    expect(normalizeTeam({ roles: { deploy: ["a"] } })).toMatchObject({ field: "roles.deploy" });
    expect(normalizeTeam("team")).toHaveProperty("error");
  });
});
