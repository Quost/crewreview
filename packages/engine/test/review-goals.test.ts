import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PLAN_KEYS, planFromGoals } from "@crewreview/core";
import { applyGoals, configWithKnobs, editConfig, newRepoEntry, parseConfig, RepoTuneSchema, reviewKnobs } from "../src/index.ts";
import { repoRef } from "@crewreview/hosts";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const file = async (text = "") => {
  const dir = await mkdtemp(join(tmpdir(), "crewreview-goals-"));
  dirs.push(dir);
  const path = join(dir, "config.toml");
  await writeFile(path, text);
  return path;
};
const ref = repoRef("github", "github.com", "o/r");
const repo = (review: Record<string, unknown> = {}) => ({ ...newRepoEntry(ref, { review: review as never }), ref });

describe("config resolution with a review style", () => {
  test("no goals: the built-in behavior, untouched", () => {
    const c = parseConfig({});
    expect(c.review).toMatchObject({ profile: "standard", verifier: true, verifierRaise: true, maxNits: 5, context: "full", threads: {} });
    expect(c.review.goals).toBeUndefined();
    expect(c.schedule).toMatchObject({ parallelReviews: 2, maxReviewsPerCycle: 2 });
    expect(c.limits).toMatchObject({ agentTimeout: 20 * 60_000, stallTimeout: 8 * 60_000 });
    expect(c.limits.maxConcurrentAgents).toBeUndefined();
  });

  test("the default style, thorough, changes nothing", () => {
    const plain = parseConfig({});
    const thorough = parseConfig({ review: { goals: { preset: "thorough" } } });
    // It writes down what the profile would have decided; the review runs with the same settings either way.
    expect({ ...thorough, review: { ...thorough.review, goals: undefined, verifyScope: undefined, deltaFirst: undefined } } as unknown).toEqual(plain);
    expect(reviewKnobs(thorough)).toEqual(reviewKnobs(plain));
  });

  test("a preset sets the knobs underneath", () => {
    const c = parseConfig({ review: { goals: { preset: "lean" } } });
    expect(c.review).toMatchObject({ profile: "lean", verifyScope: "serious", deltaFirst: true, context: "compact", maxNits: 5 });
    expect(c.review.lenses).toHaveLength(7);
    expect(c.schedule.parallelReviews).toBe(2);
    expect(c.limits.agentTimeout).toBe(25 * 60_000);
  });

  test("steps move the plan off the preset", () => {
    const c = parseConfig({ review: { goals: { preset: "lean", quality: 1, speed: 4 } } });
    expect(c.review.profile).toBe("solo");
    expect(c.review.lenses).toEqual(["correctness", "security", "tests"]);
    expect(c.schedule).toMatchObject({ parallelReviews: 4, maxReviewsPerCycle: 6 });
    expect(c.limits.maxConcurrentAgents).toBe(8);
    expect(c.review.threads).toEqual({ total: 10, minor: 3 });
  });

  test("a value written in the config wins over the style's", () => {
    const c = parseConfig({
      review: { goals: { preset: "minimal" }, maxNits: 9, profile: "gate", threads: { minor: 4 } },
      limits: { agentTimeout: "1h" },
      schedule: { parallelReviews: 1 },
    });
    expect(c.review).toMatchObject({ maxNits: 9, profile: "gate", context: "compact" });
    expect(c.review.threads).toEqual({ minor: 4, total: 6 });
    expect(c.limits.agentTimeout).toBe(3_600_000);
    expect(c.schedule.parallelReviews).toBe(1);
    // The style's value still fills what was not written.
    expect(c.limits.stallTimeout).toBe(10 * 60_000);
  });

  test("applyGoals leaves the input alone and a bad goal is the schema's to reject", () => {
    const raw = { review: { goals: { preset: "lean" } } };
    applyGoals(raw);
    expect(raw).toEqual({ review: { goals: { preset: "lean" } } });
    expect(() => parseConfig({ review: { goals: { cost: 9 } } })).toThrow();
    expect(() => parseConfig({ review: { goals: { preset: "cheapest" } } })).toThrow();
  });

  test("a repository follows the global style, or has its own, and its own values win", () => {
    const global = parseConfig({ review: { goals: { preset: "lean" } } });
    expect(reviewKnobs(global, repo())).toMatchObject({ profile: "lean", context: "compact" });
    expect(reviewKnobs(global, repo({ goals: { preset: "thorough" } }))).toMatchObject({ profile: "standard", context: "full", verifyScope: "all", deltaFirst: false });
    expect(reviewKnobs(global, repo({ goals: { preset: "thorough" }, context: "compact", maxNits: 1 }))).toMatchObject({ profile: "standard", context: "compact", maxNits: 1 });
  });

  test("the knobs a repository resolved reach the review's config", () => {
    const global = parseConfig({});
    const knobs = reviewKnobs(global, repo({ goals: { preset: "lean" }, verify: false }));
    const c = configWithKnobs(global, knobs);
    expect(c.review).toMatchObject({ verifier: false, verifyScope: "serious", deltaFirst: true, context: "compact" });
  });

  test("a repository's tune patch accepts values or null, and nothing else", () => {
    expect(RepoTuneSchema.safeParse({ goals: null, maxNits: 2, threads: { minor: 3 }, verify: null }).success).toBe(true);
    expect(RepoTuneSchema.safeParse({ goals: { preset: "nope" } }).success).toBe(false);
    expect(RepoTuneSchema.safeParse({ account: "x" }).success).toBe(false);
  });
});

describe("the dashboard sets a style", () => {
  test("goals are written, and every knob it sets goes back to the style's value", async () => {
    const path = await file('[review]\nmaxNits = 9\ncontext = "compact"\n\n[schedule]\nparallelReviews = 1\n');
    const patch = { ...Object.fromEntries(PLAN_KEYS.map((k) => [k, null])), "review.goals.preset": "lean", "review.goals.cost": null };
    const r = await editConfig(path, patch);
    if (!("config" in r)) throw new Error(r.error);
    const text = await readFile(path, "utf8");
    expect(text).toContain("[review.goals]");
    expect(text).toContain('preset = "lean"');
    expect(text).not.toContain("maxNits");
    expect(text).not.toContain("parallelReviews");
    expect(r.config.review).toMatchObject({ maxNits: 5, context: "compact", profile: "lean" });
    expect(r.config.schedule.parallelReviews).toBe(2);
  });

  test("one knob changed by hand wins, and removing it goes back to the style", async () => {
    const path = await file('[review.goals]\npreset = "lean"\n');
    const set = await editConfig(path, { "review.maxNits": 1, "review.threads.minor": 2, "review.lenses": ["correctness", "tests"], "review.verifyScope": "all" });
    if (!("config" in set)) throw new Error(set.error);
    expect(set.config.review).toMatchObject({ maxNits: 1, verifyScope: "all", lenses: ["correctness", "tests"], threads: { minor: 2 } });
    const back = await editConfig(path, { "review.maxNits": null, "review.threads.minor": null, "review.lenses": null, "review.verifyScope": null });
    if (!("config" in back)) throw new Error(back.error);
    expect(back.config.review).toMatchObject({ maxNits: planFromGoals({ preset: "lean" }).maxNits, verifyScope: "serious", threads: {} });
    expect(back.config.review.lenses).toHaveLength(7);
  });

  test("bad values are refused and nothing is written", async () => {
    const path = await file("");
    for (const patch of [{ "review.goals.cost": 5 }, { "review.goals.preset": "x" }, { "review.threads.total": -1 }, { "review.context": "huge" }, { "review.lenses": [] }, { "review.lenses": ["Bad Id"] }]) {
      expect("error" in (await editConfig(path, patch))).toBe(true);
    }
    expect(await readFile(path, "utf8")).toBe("");
  });
});
