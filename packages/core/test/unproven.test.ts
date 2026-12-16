import { describe, expect, test } from "bun:test";
import { reviewDecision, UNPROVEN_ID } from "../src/unproven.ts";

describe("running an agent that hasn't passed the proof", () => {
  test("a proven agent runs as always, allowed or not", () => {
    expect(reviewDecision("ok", false)).toBe("run");
    expect(reviewDecision("ok", true)).toBe("run");
  });
  test("a missing proof blocks, unless the person allowed this agent", () => {
    expect(reviewDecision("needs-conformance", false)).toBe("blocked");
    expect(reviewDecision("needs-conformance", true)).toBe("run-unproven");
  });
  test("a failed proof blocks, unless the person allowed this agent", () => {
    expect(reviewDecision("failed-conformance", false)).toBe("blocked");
    expect(reviewDecision("failed-conformance", true)).toBe("run-unproven");
  });
  test("an agent with no read-only lock is never allowed, whatever the person says", () => {
    expect(reviewDecision("not-read-only", true)).toBe("blocked");
  });
  test("ids follow the agent id pattern", () => {
    expect(UNPROVEN_ID.test("kilo")).toBe(true);
    expect(UNPROVEN_ID.test("my-agent")).toBe(true);
    expect(UNPROVEN_ID.test("../x")).toBe(false);
    expect(UNPROVEN_ID.test("")).toBe(false);
  });
});
