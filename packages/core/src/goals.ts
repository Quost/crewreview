import { groupLenses } from "./lens-groups.ts";
import type { ReviewProfile } from "./profiles.ts";

/**
 * Simple mode: three goals, each a step from 0 to 4, and the crew sets every knob underneath. The mapping lives here,
 * in one place, so it can be read, tested and shown in the dashboard.
 *
 * - cost: 0 spends as little as it can, 4 spends what it takes. Decides how the lenses are bought: one agent each,
 *   two grouped agents, or one for all; whether the verifier checks every finding or skips the nits past the cap; how much
 *   context each agent gets; and whether a re-review reads only what changed since the last one.
 * - quality: 0 is a light pass, 4 is thorough. Decides which lenses run, how many nits and minors get their own
 *   comment, and sets a floor: high quality never drops to one agent for everything.
 * - speed: 0 does one thing at a time, 4 runs many reviews and agents in parallel. It changes how fast the queue
 *   moves, not what a review costs.
 *
 * Low cost with high quality is the case this is tuned for: two grouped agents read every lens, the verifier only
 * checks blockers and majors, a re-review starts from the delta, and the context is smaller.
 */

export const GOAL_STEPS = [0, 1, 2, 3, 4] as const;
export type GoalStep = (typeof GOAL_STEPS)[number];

export interface Goals {
  cost: GoalStep;
  quality: GoalStep;
  speed: GoalStep;
}

export const GOAL_PRESETS = ["thorough", "balanced", "lean", "minimal"] as const;
export type GoalPreset = (typeof GOAL_PRESETS)[number];

/** Named points on the three goals. "thorough" is the default and is today's standard behavior. */
export const PRESET_GOALS: Record<GoalPreset, Goals> = {
  thorough: { cost: 4, quality: 4, speed: 2 },
  balanced: { cost: 2, quality: 3, speed: 2 },
  lean: { cost: 1, quality: 4, speed: 2 },
  minimal: { cost: 0, quality: 0, speed: 2 },
};
export const DEFAULT_PRESET: GoalPreset = "thorough";

/** What the settings may hold: a preset, and goals that move individual steps off it. */
export interface GoalSpec {
  preset?: GoalPreset;
  cost?: number;
  quality?: number;
  speed?: number;
}

const step = (n: number): GoalStep => Math.max(0, Math.min(4, Math.round(n))) as GoalStep;

/** The three goals a spec means: the preset's (thorough when none), then any step set by hand. */
export function resolveGoals(spec: GoalSpec = {}): Goals {
  const base = PRESET_GOALS[spec.preset ?? DEFAULT_PRESET];
  return { cost: step(spec.cost ?? base.cost), quality: step(spec.quality ?? base.quality), speed: step(spec.speed ?? base.speed) };
}

/** The preset whose goals these are, if any. */
export function presetOf(g: Goals): GoalPreset | undefined {
  return GOAL_PRESETS.find((p) => PRESET_GOALS[p].cost === g.cost && PRESET_GOALS[p].quality === g.quality && PRESET_GOALS[p].speed === g.speed);
}

/** "serious": everything that becomes a thread (blockers, majors, minors, and the nits within the cap); "all": every finding. */
export type VerifyScope = "all" | "serious";
export type ContextSize = "full" | "compact";

/** Limits on inline threads. Blockers are never capped. Unset: no limit. Nits have their own limit, maxNits. */
export interface ThreadCaps {
  /** At most this many inline threads in one review, most severe first. */
  total?: number;
  major?: number;
  minor?: number;
}

/** Every knob the goals set. The same fields exist in the config; the config's own values win over these. */
export interface Plan {
  profile: ReviewProfile;
  lenses: string[];
  verifier: boolean;
  verifierRaise: boolean;
  verifyScope: VerifyScope;
  deltaFirst: boolean;
  context: ContextSize;
  maxNits: number;
  /** At most this many minors get their own comment; the rest are listed in the summary. */
  maxMinors: number;
  threads: ThreadCaps;
  parallelReviews: number;
  maxReviewsPerCycle: number;
  /** Unset: the crew picks from the machine. */
  maxConcurrentAgents?: number;
  /** Milliseconds. */
  agentTimeout: number;
  stallTimeout: number;
}

export const ALL_LENSES = ["correctness", "contracts", "security", "architecture", "tests", "ui", "docs"] as const;

/** Lenses by quality: the fewer, the lighter the pass. Ids a repository doesn't have are ignored where they run. */
const LENSES_BY_QUALITY: readonly (readonly string[])[] = [
  ["correctness", "security"],
  ["correctness", "security", "tests"],
  ["correctness", "contracts", "security", "architecture", "tests"],
  ALL_LENSES,
  ALL_LENSES,
];
const NITS_BY_QUALITY = [0, 2, 3, 5, 5] as const;
/** Minors past this many go in one summary line, like extra nits. Blockers and majors are never capped. */
const MINORS_BY_QUALITY = [1, 2, 3, 4, 5] as const;
const THREADS_BY_QUALITY: readonly ThreadCaps[] = [{ total: 6, minor: 2 }, { total: 10, minor: 3 }, { total: 15, minor: 5 }, { minor: 10 }, {}];
/** parallelReviews, maxReviewsPerCycle, maxConcurrentAgents by speed. Step 2 is today's default (agents auto). */
const SPEED: readonly { parallel: number; perCycle: number; agents?: number }[] = [
  { parallel: 1, perCycle: 1, agents: 2 },
  { parallel: 1, perCycle: 2, agents: 3 },
  { parallel: 2, perCycle: 2 },
  { parallel: 3, perCycle: 4, agents: 6 },
  { parallel: 4, perCycle: 6, agents: 8 },
];
const MINUTE = 60_000;
/** A grouped or lone agent reads more per session, so it gets more time before it is cut off. */
const TIMEOUTS: Record<"standard" | "lean" | "solo", { agent: number; stall: number }> = {
  standard: { agent: 20 * MINUTE, stall: 8 * MINUTE },
  lean: { agent: 25 * MINUTE, stall: 8 * MINUTE },
  solo: { agent: 30 * MINUTE, stall: 10 * MINUTE },
};

/**
 * How many agents read the change, 2 = one per lens, 1 = two grouped, 0 = one for all. Cost sets it (3 and up: one per
 * lens, 1 and 2: grouped, 0: one for all), quality moves it: from 3 up it never drops below grouped, and below 2 it
 * can't be above one agent, because lenses it doesn't run don't need a crowd.
 */
function readers(g: Goals): 0 | 1 | 2 {
  let tier: 0 | 1 | 2 = g.cost >= 3 ? 2 : g.cost >= 1 ? 1 : 0;
  if (g.quality >= 3) tier = Math.max(tier, 1) as 1 | 2;
  if (g.quality <= 1) tier = 0;
  else if (g.quality === 2) tier = Math.min(tier, 1) as 0 | 1;
  return tier;
}

/** Turns three goals into every knob. Pure and total: the same goals always give the same plan. */
export function planFromGoals(spec: Goals | GoalSpec = {}): Plan {
  const g = resolveGoals(spec);
  const tier = readers(g);
  const profile: ReviewProfile = tier === 2 ? "standard" : tier === 1 ? "lean" : "solo";
  const speed = SPEED[g.speed]!;
  const time = TIMEOUTS[tier === 2 ? "standard" : tier === 1 ? "lean" : "solo"];
  const plan: Plan = {
    profile,
    lenses: [...LENSES_BY_QUALITY[g.quality]!],
    verifier: true,
    verifierRaise: g.quality >= 3,
    // Below cost 2 the verifier skips the nits past the cap; everything that becomes a thread is still checked.
    verifyScope: g.cost >= 2 ? "all" : "serious",
    // A re-review that starts from what changed costs less than one that reads everything again.
    deltaFirst: g.cost <= 3,
    context: g.cost <= 1 ? "compact" : "full",
    maxNits: NITS_BY_QUALITY[g.quality]!,
    maxMinors: MINORS_BY_QUALITY[g.quality]!,
    threads: { ...THREADS_BY_QUALITY[g.quality]! },
    parallelReviews: speed.parallel,
    maxReviewsPerCycle: speed.perCycle,
    agentTimeout: time.agent,
    stallTimeout: time.stall,
  };
  if (speed.agents !== undefined) plan.maxConcurrentAgents = speed.agents;
  return plan;
}

/** Config paths the plan sets, with their values. Thread caps that are unset are left out (no limit). */
export function planConfigValues(plan: Plan): Record<string, string | number | boolean | string[]> {
  const out: Record<string, string | number | boolean | string[]> = {
    "review.profile": plan.profile,
    "review.lenses": plan.lenses,
    "review.verifier": plan.verifier,
    "review.verifierRaise": plan.verifierRaise,
    "review.verifyScope": plan.verifyScope,
    "review.deltaFirst": plan.deltaFirst,
    "review.context": plan.context,
    "review.maxNits": plan.maxNits,
    "review.maxMinors": plan.maxMinors,
    "schedule.parallelReviews": plan.parallelReviews,
    "schedule.maxReviewsPerCycle": plan.maxReviewsPerCycle,
    "limits.agentTimeout": plan.agentTimeout,
    "limits.stallTimeout": plan.stallTimeout,
  };
  if (plan.threads.total !== undefined) out["review.threads.total"] = plan.threads.total;
  if (plan.threads.major !== undefined) out["review.threads.major"] = plan.threads.major;
  if (plan.threads.minor !== undefined) out["review.threads.minor"] = plan.threads.minor;
  if (plan.maxConcurrentAgents !== undefined) out["limits.maxConcurrentAgents"] = plan.maxConcurrentAgents;
  return out;
}

/** Every config path a plan may set: what "back to the preset" removes from the user's own values. */
export const PLAN_KEYS: readonly string[] = [
  ...Object.keys(planConfigValues(planFromGoals({ quality: 0 }))),
  "review.threads.total",
  "review.threads.major",
  "review.threads.minor",
  "limits.maxConcurrentAgents",
].filter((k, i, all) => all.indexOf(k) === i);

const UNIT_MS = { ms: 1, s: 1000, m: MINUTE, h: 60 * MINUTE } as const;
/** "25m" and 1500000 are the same duration; anything else compares as it is. */
function comparable(v: unknown): unknown {
  if (typeof v !== "string") return v;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(v.trim());
  return m ? Math.round(Number(m[1]) * UNIT_MS[(m[2] ?? "ms") as keyof typeof UNIT_MS]) : v;
}

/** Which config paths hold a value other than the plan's: an unset one counts as the plan's own when the plan sets none. */
export function customKnobs(plan: Plan, values: Record<string, unknown>): string[] {
  const want = planConfigValues(plan);
  return PLAN_KEYS.filter((k) => JSON.stringify(comparable(values[k] ?? null)) !== JSON.stringify(comparable(want[k] ?? null)));
}

// ---- What a plan is expected to cost -------------------------------------------------------------------------------

/** Measured on standard reviews: about 8 agent runs and 31 agent-minutes, 11 minutes from start to finish. */
export const BASELINE = { agentRuns: 8, agentMinutes: 31, minutes: 11 } as const;

/** Minutes one agent spends on one lens, and on each lens added to its session; the verifier on a review. */
const LENS_MINUTES = 4;
const EXTRA_LENS_MINUTES = 1;
const VERIFIER_MINUTES = 3;
/**
 * Serious scope checks blockers, majors and minors, so it runs in most reviews that have a finding at all; it only
 * skips nits (which are cheap to read), so it costs a little less than checking every finding.
 */
const SERIOUS_RUN_SHARE = 0.85;
const SERIOUS_VERIFIER_MINUTES = 2.8;
const COMPACT_FACTOR = 0.85;
/** A re-review that starts from the delta reads about this share of a full one. */
const DELTA_FACTOR = 0.4;
/**
 * A delta-only review can't approve: when it comes out clean, the same head gets one full read. About a quarter of
 * the re-reviews end that way (the rest find something, or are only commented on), so it adds this share of a full review.
 */
const FULL_READ_SHARE = 0.25;

export interface EstimateInput {
  profile: ReviewProfile;
  lenses: readonly string[];
  verifier: boolean;
  verifyScope: VerifyScope;
  deltaFirst: boolean;
  context: ContextSize;
  parallelReviews: number;
  /** Unset: 4, what a typical machine runs. */
  maxConcurrentAgents?: number;
}

export interface Estimate {
  /** Expected agent runs for one pull request (the verifier counts its expected share). */
  agentRuns: number;
  agentMinutes: number;
  /** Against a standard review: 1 is what thorough costs. */
  relativeCost: number;
  /** One review on its own, start to finish. */
  minutesPerPr: number;
  prsPerHour: number;
  /** Cost of re-reviewing a pushed update, against a standard first review. Delta-first includes the full read of the same head that an approval needs. */
  reReviewCost: number;
}

const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;

/** Expected cost and time of a review with these knobs, from the measured baseline. Same inputs, same numbers. */
export function estimateReview(i: EstimateInput): Estimate {
  const slots = Math.max(1, i.maxConcurrentAgents ?? 4);
  const scale = i.context === "compact" ? COMPACT_FACTOR : 1;
  const groups = groupLenses(i.lenses, i.profile);
  const sessions = groups.map((g) => (LENS_MINUTES + EXTRA_LENS_MINUTES * (g.lenses.length - 1)) * scale);
  const serious = i.verifyScope === "serious";
  const verifierRuns = !i.verifier || groups.length === 0 ? 0 : serious ? SERIOUS_RUN_SHARE : 1;
  const verifierMinutes = verifierRuns * (serious ? SERIOUS_VERIFIER_MINUTES : VERIFIER_MINUTES);
  // Sessions share the agent slots: longest first onto the least loaded one.
  const load = Array.from({ length: Math.min(slots, Math.max(1, sessions.length)) }, () => 0);
  for (const m of [...sessions].sort((a, b) => b - a)) {
    const k = load.indexOf(Math.min(...load));
    load[k] = load[k]! + m;
  }
  const lensMinutes = sessions.reduce((a, b) => a + b, 0);
  const agentMinutes = lensMinutes + verifierMinutes;
  const wall = Math.max(...load) + verifierMinutes;
  const parallel = Math.max(1, i.parallelReviews);
  const perHour = wall === 0 ? 0 : Math.min((parallel * 60) / wall, (slots * 60) / agentMinutes);
  return {
    agentRuns: round(groups.length + verifierRuns),
    agentMinutes: round(agentMinutes),
    relativeCost: round(agentMinutes / BASELINE.agentMinutes, 2),
    minutesPerPr: round(wall),
    prsPerHour: round(perHour),
    reReviewCost: round((i.deltaFirst ? (DELTA_FACTOR + FULL_READ_SHARE) * agentMinutes : agentMinutes) / BASELINE.agentMinutes, 2),
  };
}

/** The estimate for a plan. */
export function estimatePlan(plan: Plan): Estimate {
  return estimateReview(plan);
}

// ---- The knobs by name, for the settings pages --------------------------------------------------------------------

export const KNOB_IDS = [
  "profile",
  "lenses",
  "verifier",
  "verifierRaise",
  "verifyScope",
  "deltaFirst",
  "context",
  "maxNits",
  "maxMinors",
  "threadsTotal",
  "threadsMajor",
  "threadsMinor",
  "parallelReviews",
  "maxReviewsPerCycle",
  "maxConcurrentAgents",
  "agentTimeout",
  "stallTimeout",
] as const;
export type KnobId = (typeof KNOB_IDS)[number];

/** The config path of each knob. */
export const KNOB_PATHS: Record<KnobId, string> = {
  profile: "review.profile",
  lenses: "review.lenses",
  verifier: "review.verifier",
  verifierRaise: "review.verifierRaise",
  verifyScope: "review.verifyScope",
  deltaFirst: "review.deltaFirst",
  context: "review.context",
  maxNits: "review.maxNits",
  maxMinors: "review.maxMinors",
  threadsTotal: "review.threads.total",
  threadsMajor: "review.threads.major",
  threadsMinor: "review.threads.minor",
  parallelReviews: "schedule.parallelReviews",
  maxReviewsPerCycle: "schedule.maxReviewsPerCycle",
  maxConcurrentAgents: "limits.maxConcurrentAgents",
  agentTimeout: "limits.agentTimeout",
  stallTimeout: "limits.stallTimeout",
};

/** Knobs a repository can set for itself; the rest (queue and limits) belong to the whole crew. */
export const REPO_KNOB_IDS: readonly KnobId[] = KNOB_IDS.slice(0, 12);

/** A plan's value for each knob, by name. Unset limits are null. */
export function planKnobValues(plan: Plan): Record<KnobId, unknown> {
  return {
    profile: plan.profile,
    lenses: plan.lenses,
    verifier: plan.verifier,
    verifierRaise: plan.verifierRaise,
    verifyScope: plan.verifyScope,
    deltaFirst: plan.deltaFirst,
    context: plan.context,
    maxNits: plan.maxNits,
    maxMinors: plan.maxMinors,
    threadsTotal: plan.threads.total ?? null,
    threadsMajor: plan.threads.major ?? null,
    threadsMinor: plan.threads.minor ?? null,
    parallelReviews: plan.parallelReviews,
    maxReviewsPerCycle: plan.maxReviewsPerCycle,
    maxConcurrentAgents: plan.maxConcurrentAgents ?? null,
    agentTimeout: plan.agentTimeout,
    stallTimeout: plan.stallTimeout,
  };
}

/** Which of these knobs hold a value other than the plan's. Durations compare by length, lists by content. */
export function customKnobIds(plan: Plan, values: Partial<Record<KnobId, unknown>>, ids: readonly KnobId[] = KNOB_IDS): KnobId[] {
  const want = planKnobValues(plan);
  return ids.filter((id) => {
    if (!(id in values)) return false;
    const have = values[id] ?? null;
    return JSON.stringify(comparable(have)) !== JSON.stringify(comparable(want[id]));
  });
}
