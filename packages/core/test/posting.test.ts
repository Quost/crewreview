import { describe, expect, test } from "bun:test";
import { planPost, type Finding, type PostPlanInput } from "../src/index.ts";

const f = (id: string, severity: Finding["severity"], p: Partial<Finding> = {}): Finding => ({
  id,
  lens: "correctness",
  lenses: ["correctness"],
  path: "a.ts",
  line: 1,
  severity,
  title: id,
  body: "b",
  confidence: "high",
  ...p,
});
const base: PostPlanInput = { findings: [], repeated: [], maxNits: Number.POSITIVE_INFINITY, verifierDropped: 0, droppedByEvidence: 0, droppedUnread: 0 };
const ids = (l: readonly Finding[]) => l.map((x) => x.id);

describe("what a review posts and what it leaves out", () => {
  test("a first review with nothing left out says nothing about it", () => {
    const plan = planPost({ ...base, findings: [f("F1", "major"), f("F2", "nit")] });
    expect(ids(plan.posted)).toEqual(["F1", "F2"]);
    expect(plan.leftOut).toEqual([]);
    expect(plan.stillOpen).toEqual([]);
  });

  test("nits past the cap are listed, counted, and the cap is named", () => {
    const plan = planPost({ ...base, maxNits: 1, findings: [f("F1", "nit"), f("F2", "nit"), f("F3", "nit"), f("F4", "minor")] });
    expect(ids(plan.posted)).toEqual(["F1", "F4"]);
    expect(ids(plan.extraNits)).toEqual(["F2", "F3"]);
    expect(plan.leftOut).toEqual([{ reason: "over-nit-cap", count: 2, cap: 1 }]);
  });

  test("a cap of zero lists every nit; a negative cap counts as zero", () => {
    const plan = planPost({ ...base, maxNits: -3, findings: [f("F1", "nit")] });
    expect(ids(plan.extraNits)).toEqual(["F1"]);
    expect(plan.leftOut).toEqual([{ reason: "over-nit-cap", count: 1, cap: 0 }]);
  });

  test("a low-confidence finding nobody confirmed is left out and counted, not asked", () => {
    const plan = planPost({ ...base, maxNits: 0, findings: [f("F1", "major", { confidence: "low" }), f("F2", "nit", { confidence: "low" })] });
    expect(plan.unconfirmed).toEqual([]);
    expect(ids(plan.extraNits)).toEqual(["F2"]);
    expect(plan.posted).toEqual([]);
    expect(plan.leftOut).toEqual([{ reason: "over-nit-cap", count: 1, cap: 0 }, { reason: "unconfirmed", count: 1 }]);
  });

  test("with askUnconfirmed on, they are questions in the summary as before", () => {
    const plan = planPost({ ...base, askUnconfirmed: true, maxNits: 0, findings: [f("F1", "major", { confidence: "low" }), f("F2", "nit", { confidence: "low" })] });
    expect(ids(plan.unconfirmed)).toEqual(["F1"]);
    expect(ids(plan.extraNits)).toEqual(["F2"]);
    expect(plan.leftOut.map((l) => l.reason)).toEqual(["over-nit-cap"]);
  });

  test("a low-confidence finding the verifier confirmed is posted like any other", () => {
    const plan = planPost({ ...base, findings: [f("F1", "major", { confidence: "low", verification: { action: "confirm", reason: "real" } })] });
    expect(ids(plan.posted)).toEqual(["F1"]);
    expect(plan.leftOut).toEqual([]);
  });

  test("minors past the cap are listed and counted; blockers and majors are never capped", () => {
    const plan = planPost({ ...base, maxMinors: 2, findings: [f("B1", "blocker"), f("M1", "major"), f("M2", "major"), f("m1", "minor"), f("m2", "minor"), f("m3", "minor"), f("m4", "minor"), f("n1", "nit")] });
    expect(ids(plan.posted)).toEqual(["B1", "M1", "M2", "m1", "m2", "n1"]);
    expect(ids(plan.extraMinors)).toEqual(["m3", "m4"]);
    expect(plan.leftOut).toEqual([{ reason: "over-minor-cap", count: 2, cap: 2 }]);
    expect(planPost({ ...base, maxMinors: 0, findings: [f("M1", "major"), f("m1", "minor")] }).posted.map((x) => x.id)).toEqual(["M1"]);
  });

  test("a guess does not use up a place under the minor cap", () => {
    const plan = planPost({ ...base, maxMinors: 1, findings: [f("g", "minor", { confidence: "low" }), f("m1", "minor"), f("m2", "minor")] });
    expect(ids(plan.posted)).toEqual(["m1"]);
    expect(ids(plan.extraMinors)).toEqual(["m2"]);
  });

  test("a re-review counts what it didn't repeat, by severity, and names the still-open ones again, nits excepted", () => {
    const repeated = [f("R1", "minor"), f("R2", "major"), f("R3", "minor"), f("R4", "nit")];
    const plan = planPost({ ...base, findings: [f("F1", "minor")], repeated });
    expect(ids(plan.posted)).toEqual(["F1"]);
    expect(ids(plan.stillOpen)).toEqual(["R1", "R2", "R3"]);
    expect(plan.leftOut).toEqual([
      {
        reason: "already-raised",
        count: 4,
        severities: [
          { severity: "major", count: 1 },
          { severity: "minor", count: 2 },
          { severity: "nit", count: 1 },
        ],
      },
    ]);
  });

  test("every reason gets one entry, in a fixed order", () => {
    const plan = planPost({ ...base, maxNits: 0, findings: [f("F1", "nit")], repeated: [f("R1", "blocker")], verifierDropped: 2, droppedByEvidence: 3, droppedUnread: 1 });
    expect(plan.leftOut.map((l) => [l.reason, l.count])).toEqual([
      ["already-raised", 1],
      ["over-nit-cap", 1],
      ["no-evidence", 3],
      ["unread", 1],
      ["verifier", 2],
    ]);
  });
});

describe("limits on inline threads", () => {
  const many = [f("B1", "blocker"), f("M1", "major"), f("M2", "major"), f("m1", "minor"), f("m2", "minor"), f("m3", "minor"), f("n1", "nit")];

  test("no limits post everything, as before", () => {
    const plan = planPost({ ...base, findings: many });
    expect(ids(plan.posted)).toHaveLength(7);
    expect(plan.extraThreads).toEqual([]);
    expect(plan.leftOut).toEqual([]);
  });

  test("a minor limit keeps the first ones and counts the rest in one line", () => {
    const plan = planPost({ ...base, findings: many, caps: { minor: 1 } });
    expect(ids(plan.extraThreads)).toEqual(["m2", "m3"]);
    expect(ids(plan.posted)).toEqual(["B1", "M1", "M2", "m1", "n1"]);
    expect(plan.leftOut).toEqual([{ reason: "over-thread-cap", count: 2, severities: [{ severity: "minor", count: 2 }] }]);
  });

  test("a major limit never touches blockers", () => {
    const plan = planPost({ ...base, findings: many, caps: { major: 0 } });
    expect(ids(plan.extraThreads)).toEqual(["M1", "M2"]);
    expect(ids(plan.posted)).toContain("B1");
  });

  test("a total limit keeps blockers, then the most severe first", () => {
    const plan = planPost({ ...base, findings: many, caps: { total: 3 } });
    expect(ids(plan.posted)).toEqual(["B1", "M1", "M2"]);
    expect(ids(plan.extraThreads)).toEqual(["m1", "m2", "m3", "n1"]);
    expect(plan.leftOut[0]!.severities).toEqual([
      { severity: "minor", count: 3 },
      { severity: "nit", count: 1 },
    ]);
  });

  test("blockers stay even when they alone pass the total", () => {
    const plan = planPost({ ...base, findings: [f("B1", "blocker"), f("B2", "blocker"), f("M1", "major")], caps: { total: 1 } });
    expect(ids(plan.posted)).toEqual(["B1", "B2"]);
    expect(ids(plan.extraThreads)).toEqual(["M1"]);
  });

  test("unconfirmed findings and nits past their cap don't use up the limit", () => {
    const plan = planPost({ ...base, maxNits: 0, askUnconfirmed: true, caps: { total: 2 }, findings: [f("n1", "nit"), f("q1", "major", { confidence: "low" }), f("M1", "major"), f("M2", "major"), f("M3", "major")] });
    expect(ids(plan.posted)).toEqual(["M1", "M2"]);
    expect(ids(plan.unconfirmed)).toEqual(["q1"]);
    expect(ids(plan.extraThreads)).toEqual(["M3"]);
    expect(ids(plan.extraNits)).toEqual(["n1"]);
  });
});

describe("what is still open", () => {
  test("lists raised-again minors with blockers and majors, not nits", () => {
    const plan = planPost({ ...base, repeated: [f("F1", "minor"), f("F2", "nit"), f("F3", "blocker")] });
    expect(ids(plan.stillOpen)).toEqual(["F1", "F3"]);
  });
});
