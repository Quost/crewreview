import { describe, expect, test } from "bun:test";
import {
  BASELINE,
  customKnobIds,
  customKnobs,
  DEFAULT_POLICY,
  estimatePlan,
  estimateReview,
  findingsToVerify,
  GOAL_PRESETS,
  groupLenses,
  PLAN_KEYS,
  planConfigValues,
  planFromGoals,
  planKnobValues,
  planVerifier,
  presetOf,
  PRESET_GOALS,
  resolveGoals,
  resolveReview,
  type ReviewKnobs,
} from "../src/index.ts";

describe("goals to knobs", () => {
  test("no goals means thorough, which is today's standard behavior", () => {
    expect(resolveGoals()).toEqual(PRESET_GOALS.thorough);
    const p = planFromGoals();
    expect(p).toMatchObject({
      profile: "standard",
      verifier: true,
      verifierRaise: true,
      verifyScope: "all",
      deltaFirst: false,
      context: "full",
      maxNits: 5, maxMinors: 5,
      threads: {},
      parallelReviews: 2,
      maxReviewsPerCycle: 2,
      agentTimeout: 20 * 60_000,
      stallTimeout: 8 * 60_000,
    });
    expect(p.lenses).toEqual(["correctness", "contracts", "security", "architecture", "tests", "ui", "docs"]);
    expect(p.maxConcurrentAgents).toBeUndefined();
  });

  test("a preset with single steps moved over it", () => {
    expect(resolveGoals({ preset: "lean", speed: 4 })).toEqual({ cost: 1, quality: 4, speed: 4 });
    expect(resolveGoals({ cost: 9, quality: -3 })).toEqual({ cost: 4, quality: 0, speed: 2 });
    expect(presetOf(resolveGoals({ preset: "balanced" }))).toBe("balanced");
    expect(presetOf({ cost: 3, quality: 1, speed: 0 })).toBeUndefined();
  });

  test("cheap with high quality keeps every lens and saves on how they are read", () => {
    const p = planFromGoals({ cost: 0, quality: 4 });
    expect(p.profile).toBe("lean");
    expect(p.lenses).toHaveLength(7);
    expect(p).toMatchObject({ verifyScope: "serious", deltaFirst: true, context: "compact", maxNits: 5, maxMinors: 5, threads: {} });
    expect(groupLenses(p.lenses, p.profile)).toHaveLength(2);
  });

  test("cheap and accepting less quality is one agent over fewer lenses", () => {
    const p = planFromGoals({ cost: 0, quality: 0 });
    expect(p.profile).toBe("solo");
    expect(p.lenses).toEqual(["correctness", "security"]);
    expect(p.verifierRaise).toBe(false);
    expect(p.maxNits).toBe(0);
    expect(p.threads).toEqual({ total: 6, minor: 2 });
  });

  test("high quality never drops to one agent, and low quality never buys one per lens", () => {
    for (let cost = 0; cost <= 4; cost++) {
      expect(planFromGoals({ cost, quality: 4 }).profile).not.toBe("solo");
      expect(planFromGoals({ cost, quality: 3 }).profile).not.toBe("solo");
      expect(planFromGoals({ cost, quality: 1 }).profile).toBe("solo");
      expect(planFromGoals({ cost, quality: 2 }).profile).not.toBe("standard");
    }
    expect(planFromGoals({ cost: 4, quality: 4 }).profile).toBe("standard");
    expect(planFromGoals({ cost: 2, quality: 4 }).profile).toBe("lean");
  });

  test("the verifier checks every finding from cost 2, only serious ones below", () => {
    expect(planFromGoals({ cost: 2 }).verifyScope).toBe("all");
    expect(planFromGoals({ cost: 1 }).verifyScope).toBe("serious");
    expect(planFromGoals({ cost: 3 }).deltaFirst).toBe(true);
    expect(planFromGoals({ cost: 4 }).deltaFirst).toBe(false);
  });

  test("more quality means fewer limits on what gets posted, and blockers are never limited", () => {
    const caps = [0, 1, 2, 3, 4].map((quality) => planFromGoals({ quality }).threads);
    expect(caps[4]).toEqual({});
    expect(caps[3]).toEqual({ minor: 10 });
    for (const c of caps) expect(c).not.toHaveProperty("blocker");
    const nits = [0, 1, 2, 3, 4].map((quality) => planFromGoals({ quality }).maxNits);
    expect(nits).toEqual([0, 2, 3, 5, 5]);
  });

  test("speed sets the queue and the agents, and step 2 leaves the agents to the machine", () => {
    const s = [0, 1, 2, 3, 4].map((speed) => planFromGoals({ speed }));
    expect(s.map((p) => p.parallelReviews)).toEqual([1, 1, 2, 3, 4]);
    expect(s.map((p) => p.maxReviewsPerCycle)).toEqual([1, 2, 2, 4, 6]);
    expect(s.map((p) => p.maxConcurrentAgents)).toEqual([2, 3, undefined, 6, 8]);
  });

  test("agents that read more get more time", () => {
    const t = (cost: number, quality: number) => planFromGoals({ cost, quality }).agentTimeout;
    expect(t(4, 4)).toBeLessThan(t(1, 4));
    expect(t(1, 4)).toBeLessThan(t(0, 0));
  });

  test("every plan only sets paths the config knows, with a value for each", () => {
    for (const preset of GOAL_PRESETS) {
      const values = planConfigValues(planFromGoals({ preset }));
      for (const k of Object.keys(values)) expect(PLAN_KEYS).toContain(k);
      expect(values["review.profile"]).toBeDefined();
    }
  });
});

describe("what a choice is expected to cost", () => {
  test("thorough reproduces the measured standard review", () => {
    const e = estimatePlan(planFromGoals({ preset: "thorough" }));
    expect(e.agentRuns).toBe(BASELINE.agentRuns);
    expect(e.agentMinutes).toBe(BASELINE.agentMinutes);
    expect(e.minutesPerPr).toBe(BASELINE.minutes);
    expect(e.relativeCost).toBe(1);
    expect(e.reReviewCost).toBe(1);
  });

  test("lean takes 2 to 3 runs and a fraction of the cost", () => {
    const e = estimatePlan(planFromGoals({ preset: "lean" }));
    expect(e.agentRuns).toBeGreaterThanOrEqual(2);
    expect(e.agentRuns).toBeLessThanOrEqual(3);
    expect(e.relativeCost).toBeLessThan(0.5);
    expect(e.reReviewCost).toBeLessThan(e.relativeCost);
  });

  test("the presets get cheaper and faster in order, and the queue moves faster", () => {
    const [thorough, balanced, lean, minimal] = (["thorough", "balanced", "lean", "minimal"] as const).map((preset) => estimatePlan(planFromGoals({ preset })));
    expect(thorough!.relativeCost).toBeGreaterThan(balanced!.relativeCost);
    expect(balanced!.relativeCost).toBeGreaterThan(lean!.relativeCost);
    expect(lean!.relativeCost).toBeGreaterThan(minimal!.relativeCost);
    expect(thorough!.prsPerHour).toBeLessThan(minimal!.prsPerHour);
  });

  test("lowering cost never raises the estimate", () => {
    for (const quality of [0, 1, 2, 3, 4] as const) {
      let last = 0;
      for (const cost of [0, 1, 2, 3, 4] as const) {
        const c = estimatePlan(planFromGoals({ cost, quality })).relativeCost;
        expect(c).toBeGreaterThanOrEqual(last);
        last = c;
      }
    }
  });

  test("more agents at once shorten one review, and throughput is bounded by the slots", () => {
    const input = { profile: "standard" as const, lenses: planFromGoals().lenses, verifier: true, verifyScope: "all" as const, deltaFirst: false, context: "full" as const, parallelReviews: 8 };
    const few = estimateReview({ ...input, maxConcurrentAgents: 2 });
    const many = estimateReview({ ...input, maxConcurrentAgents: 8 });
    expect(many.minutesPerPr).toBeLessThan(few.minutesPerPr);
    expect(few.prsPerHour).toBeLessThanOrEqual((2 * 60) / few.agentMinutes + 0.1);
  });

  test("no verifier and no lenses cost nothing extra", () => {
    const e = estimateReview({ profile: "standard", lenses: [], verifier: true, verifyScope: "all", deltaFirst: false, context: "full", parallelReviews: 1 });
    expect(e.agentRuns).toBe(0);
    expect(estimateReview({ profile: "solo", lenses: ["correctness"], verifier: false, verifyScope: "all", deltaFirst: false, context: "full", parallelReviews: 1 }).agentRuns).toBe(1);
  });
});

describe("resolution: explicit value, then the style's, then the built-in", () => {
  const global: ReviewKnobs = {
    profile: "standard",
    lenses: planFromGoals().lenses,
    verifierRaise: true,
    policy: { ...DEFAULT_POLICY },
    labels: {},
    severityStyle: "crewreview",
    maxNits: 5, maxMinors: 3,
    verifier: true,
    context: "full",
    threads: {},
  };

  test("a repository with no goals follows the global values and the profile decides the rest", () => {
    expect(resolveReview(global)).toMatchObject({ profile: "standard", verifyScope: "all", deltaFirst: false, threads: {} });
    expect(resolveReview({ ...global, profile: "lean" }, {})).toMatchObject({ verifyScope: "serious", deltaFirst: true });
  });

  test("a repository's goals stand in for the global values", () => {
    const r = resolveReview(global, { goals: { preset: "lean" } });
    expect(r).toMatchObject({ profile: "lean", verifyScope: "serious", deltaFirst: true, context: "compact", maxNits: 5, maxMinors: 5 });
  });

  test("a repository's own value wins over its goals, and the rest still follow them", () => {
    const r = resolveReview(global, { goals: { preset: "minimal" }, maxNits: 4, verifyScope: "all", threads: { minor: 7 } });
    expect(r).toMatchObject({ profile: "solo", maxNits: 4, verifyScope: "all", context: "compact" });
    // Limits merge one by one: its own minor limit, the style's total.
    expect(r.threads).toEqual({ total: 6, minor: 7 });
  });

  test("a repository on thorough lifts the global limits", () => {
    const capped = { ...global, threads: { total: 3 } };
    expect(resolveReview(capped).threads).toEqual({ total: 3 });
    expect(resolveReview(capped, { goals: { preset: "thorough" } }).threads).toEqual({});
  });

  test("the verifier can be turned off for one repository", () => {
    expect(resolveReview(global, { verify: false }).verifier).toBe(false);
  });
});

describe("what was changed by hand", () => {
  test("values equal to the style's are not custom, in any form", () => {
    const plan = planFromGoals({ preset: "lean" });
    const values: Record<string, unknown> = { ...planConfigValues(plan), "limits.agentTimeout": "25m", "review.threads.total": null };
    expect(customKnobs(plan, values)).toEqual([]);
  });

  test("a changed knob is named", () => {
    const plan = planFromGoals({ preset: "lean" });
    const values = { ...planKnobValues(plan), maxNits: 1, lenses: [...(plan.lenses as string[])].reverse() };
    expect(customKnobIds(plan, values)).toEqual(["lenses", "maxNits"]);
    expect(customKnobIds(plan, planKnobValues(plan))).toEqual([]);
  });

  test("the defaults are the thorough style, so nothing shows as changed on an existing install", () => {
    const values: Record<string, unknown> = { ...planConfigValues(planFromGoals()), "limits.maxConcurrentAgents": null };
    expect(customKnobs(planFromGoals(), values)).toEqual([]);
  });
});

describe("the verifier's scope", () => {
  const minors = [{ severity: "minor" as const }];
  test("lean and solo check what will be posted, minors included, unless told otherwise", () => {
    expect(planVerifier({ enabled: true, profile: "lean", findings: minors })).toEqual({ run: true, verified: false });
    expect(planVerifier({ enabled: true, profile: "solo", findings: [{ severity: "major" }, ...minors] }).run).toBe(true);
    expect(planVerifier({ enabled: true, profile: "lean", scope: "all", findings: minors })).toEqual({ run: true, verified: false });
  });
  test("only nits past the cap stay unchecked: with nothing else to check the verifier doesn't run", () => {
    const nits = [{ severity: "nit" as const }, { severity: "nit" as const }];
    expect(planVerifier({ enabled: true, profile: "lean", maxNits: 0, findings: nits })).toEqual({ run: false, verified: false });
    expect(planVerifier({ enabled: true, profile: "lean", maxNits: 1, findings: nits }).run).toBe(true);
    expect(planVerifier({ enabled: true, profile: "lean", maxNits: 0, findings: [...nits, ...minors] }).run).toBe(true);
  });
  test("findingsToVerify keeps order, every non-nit, and the first nits up to the cap", () => {
    const f = [{ id: 1, severity: "nit" as const }, { id: 2, severity: "minor" as const }, { id: 3, severity: "nit" as const }, { id: 4, severity: "major" as const }];
    expect(findingsToVerify(f, "serious", 1).map((x) => x.id)).toEqual([1, 2, 4]);
    expect(findingsToVerify(f, "serious", 0).map((x) => x.id)).toEqual([2, 4]);
    expect(findingsToVerify(f, "all", 0).map((x) => x.id)).toEqual([1, 2, 3, 4]);
  });
  test("standard checks everything unless told to skip the nits past the cap", () => {
    expect(planVerifier({ enabled: true, profile: "standard", findings: minors })).toEqual({ run: true, verified: false });
    expect(planVerifier({ enabled: true, profile: "standard", scope: "serious", maxNits: 0, findings: [{ severity: "nit" }] })).toEqual({ run: false, verified: false });
  });
  test("the estimate counts the verifier in most serious-scope reviews, a little less than checking everything", () => {
    const base = { profile: "lean" as const, lenses: planFromGoals({ preset: "lean" }).lenses, verifier: true, deltaFirst: false, context: "full" as const, parallelReviews: 1 };
    const serious = estimateReview({ ...base, verifyScope: "serious" });
    const all = estimateReview({ ...base, verifyScope: "all" });
    expect(serious.agentRuns).toBeGreaterThan(estimateReview({ ...base, verifyScope: "serious", verifier: false }).agentRuns + 0.5);
    expect(serious.agentMinutes).toBeLessThan(all.agentMinutes);
  });
});

describe("the minor cap", () => {
  test("grows with quality and is never zero", () => {
    const minors = [0, 1, 2, 3, 4].map((quality) => planFromGoals({ quality }).maxMinors);
    expect(minors[2]).toBe(3);
    expect(minors).toEqual([...minors].sort((a, b) => a - b));
    expect(Math.min(...minors)).toBeGreaterThan(0);
  });
  test("it is a config value and a knob like maxNits", () => {
    expect(planConfigValues(planFromGoals({ quality: 2 }))["review.maxMinors"]).toBe(3);
  });
});

describe("the cost of a delta-first re-review", () => {
  const input = { profile: "lean" as const, lenses: ["correctness", "security"], verifier: true, verifyScope: "serious" as const, deltaFirst: false, context: "full" as const, parallelReviews: 1 };
  test("is cheaper than a full one, but includes the full read an approval needs", () => {
    const full = estimateReview(input).reReviewCost;
    const delta = estimateReview({ ...input, deltaFirst: true }).reReviewCost;
    expect(delta).toBeLessThan(full);
    expect(delta).toBeGreaterThan(estimateReview(input).reReviewCost * 0.4);
  });
});
