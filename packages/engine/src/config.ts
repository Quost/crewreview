import { readFile } from "node:fs/promises";
import { DEFAULT_STACK_PATIENCE, UNPROVEN_ID, BALANCES, CI_REQUIREMENTS, CONFLICT_POLICIES, REVIEW_TRIGGERS, DEFAULT_POLICY, DEFAULT_STATS_MINUTES, DEFAULT_RULES, GOAL_PRESETS, LabelOverridesSchema, planConfigValues, planFromGoals, REQUEST_SELF, REVIEW_PROFILES, SEVERITIES, SEVERITY_STYLES, WORK_ORDERS } from "@crewreview/core";
import { z } from "zod";
import { configFile } from "./paths.ts";

/** "90s", "20m", "1h", "1500ms" or a number of milliseconds. */
export function parseDuration(v: string | number): number {
  if (typeof v === "number") return v;
  const m = /^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/.exec(v.trim());
  if (!m) throw new Error(`invalid duration "${v}" (use 90s, 20m, 1h)`);
  const n = Number(m[1]);
  const unit = m[2] ?? "ms";
  return Math.round(n * { ms: 1, s: 1000, m: 60_000, h: 3_600_000 }[unit]!);
}

const Duration = z.union([z.string(), z.number()]).transform((v, ctx) => {
  try {
    return parseDuration(v);
  } catch (e) {
    ctx.addIssue({ code: "custom", message: (e as Error).message });
    return z.NEVER;
  }
});

const HarnessSettings = z
  .object({
    executable: z.string().optional(),
    envPassthrough: z.array(z.string()).optional(),
    isolate: z.boolean().optional(),
    model: z.string().optional(),
    effort: z.string().optional(),
  })
  .strict();

const AcpAgent = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    name: z.string().optional(),
    command: z.array(z.string()).min(1),
    authEnv: z.array(z.string()).optional(),
    envPassthrough: z.array(z.string()).optional(),
  })
  .strict();

const CustomHarness = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    name: z.string().optional(),
    read: z.array(z.string()).min(1).optional(),
    write: z.array(z.string()).min(1).optional(),
    output: z.enum(["text", "claude-stream-json", "codex-jsonl"]).optional(),
    authEnv: z.array(z.string()).optional(),
    envPassthrough: z.array(z.string()).optional(),
  })
  .strict();

const Severity = z.enum(SEVERITIES);

const SEAT_ID = /^[a-z0-9][a-z0-9-]*$/;

/** One agent the crew can hire: a harness, and the model and effort to ask it for. */
const Seat = z
  .object({
    harness: z.string().regex(SEAT_ID),
    model: z.string().min(1).optional(),
    effort: z.string().min(1).optional(),
    /** Most agent runs this seat makes a day. Unset: only the overall limits.dailyRuns. */
    dailyRuns: z.number().int().min(1).optional(),
  })
  .strict();

/** The seats that may do a job, by seat name (or a harness id, for that harness with its own settings), and how to share it. */
const Role = z.union([
  z
    .array(z.string().regex(SEAT_ID))
    .min(1)
    .transform((seats) => ({ seats, balance: "order" as const })),
  z
    .object({ seats: z.array(z.string().regex(SEAT_ID)).min(1), balance: z.enum(BALANCES).default("order") })
    .strict(),
]);

export const ConfigSchema = z
  .object({
    /** Interface language. Unset: the system language. */
    language: z.string().optional(),
    harness: z
      .object({
        default: z.string().default("auto"),
        /** Harness for the verifier. A different vendor than the lenses makes a stronger check. */
        verifier: z.string().optional(),
        /** Harnesses that take over, in order, while the chosen one is paused at its usage limit. */
        fallback: z.array(z.string()).optional(),
        /**
         * Agents you chose to let review although they haven't passed the read-only proof on this machine. Reading
         * only: they never write code, and an agent with no read-only lock at all is never allowed.
         */
        unproven: z.array(z.string().regex(UNPROVEN_ID)).default([]),
        claude: HarnessSettings.optional(),
        codex: HarnessSettings.optional(),
        kiro: HarnessSettings.optional(),
        /** The id keeps its hyphen so `[harness.kilo-gateway]` is the table a seat of that harness reads. */
        "kilo-gateway": HarnessSettings.optional(),
        acp: z.array(AcpAgent).default([]),
        custom: z.array(CustomHarness).default([]),
      })
      .strict()
      .prefault({}),
    /** Seats, by a name you choose (docs/plans/crew-mode.md). */
    seats: z.record(z.string().regex(SEAT_ID), Seat).default({}),
    /** Which seats do each job. A job left out works as before: harness.default, verifier and fallback. */
    roles: z
      .object({ review: Role.optional(), verify: Role.optional(), attend: Role.optional(), plan: Role.optional(), build: Role.optional() })
      .strict()
      .prefault({}),
    /** Crew mode tasks (crewreview task): a plan, steps built by agents, a self-review, a pull request. */
    task: z
      .object({
        /** Most building turns before a task stops and asks you. */
        maxTurns: z.number().int().min(1).max(100).default(12),
        /** Self-review rounds (review, then fix what it found) before the pull request opens. */
        maxReviewRounds: z.number().int().min(0).max(5).default(2),
        /** Task branches are named <prefix><task id>. */
        branchPrefix: z.string().regex(/^[A-Za-z0-9._/-]*$/).default("crew/"),
      })
      .strict()
      .prefault({}),
    limits: z
      .object({
        /** Most review agent runs (lenses and verifiers) at once across the whole crew, all reviews together. */
        maxConcurrentAgents: z.number().int().min(1).max(32).optional(),
        agentTimeout: Duration.default(20 * 60_000),
        stallTimeout: Duration.default(8 * 60_000),
        /** How long an attendant with autonomy = full may work on one round. */
        fullTimeout: Duration.default(90 * 60_000),
        maxDiffLines: z.number().int().min(1).default(50_000),
        /** Most agent runs a day (each lens, verifier and attendant run counts one). Unset: no limit. */
        dailyRuns: z.number().int().min(1).optional(),
      })
      .strict()
      .prefault({}),
    schedule: z
      .object({
        /** How often linked repositories are checked during peak hours. */
        interval: Duration.default(3 * 60_000),
        /** And outside them. */
        offHoursInterval: Duration.default(20 * 60_000),
        /** Local hours, "8-19". Weekends count as off hours. */
        peakHours: z.string().regex(/^\d{1,2}-\d{1,2}$/).default("8-19"),
        maxReviewsPerCycle: z.number().int().min(1).max(50).default(2),
        /** How many pull requests are reviewed at the same time. Their agents share limits.maxConcurrentAgents. */
        parallelReviews: z.number().int().min(1).max(8).default(2),
        /** Keep the computer from sleeping (not the screen) while agents work, so a job isn't cut off halfway. */
        keepAwake: z.boolean().default(true),
        /**
         * Which pull request the crew takes first, in reviews and in answers: oldest (opened first, the default),
         * newest, stale (the longest without activity) or recent (the latest activity). A stack always goes bottom up.
         */
        order: z.enum(WORK_ORDERS).default("oldest"),
      })
      .strict()
      .prefault({}),
    updates: z
      .object({
        /** Look for a new release once a day while the daemon runs. */
        check: z.boolean().default(true),
        /** Install it when idle, then exit so the service manager restarts the new binary. */
        auto: z.boolean().default(false),
        channel: z.enum(["stable", "beta"]).default("stable"),
      })
      .strict()
      .prefault({}),
    /**
     * Who Crewreview's commits are by, and whether they are signed, on a machine where git has no identity of its own.
     * Git's own config in the checkout, then the linked clone, come first; this comes before the host account's.
     */
    git: z
      .object({
        name: z.string().trim().min(1).optional(),
        email: z.string().trim().min(1).optional(),
        /** `user.signingkey`: a key id, or the path of an SSH public key. Setting it turns signing on. */
        signingKey: z.string().trim().min(1).optional(),
        /** `gpg.format`. */
        gpgFormat: z.enum(["openpgp", "ssh", "x509"]).optional(),
        /** Sign every commit. Unset: sign when a signingKey is set. `false` never signs. */
        sign: z.boolean().optional(),
        /** The program that signs: `gpg.program`, or `gpg.ssh.program` when gpgFormat is ssh. */
        gpgProgram: z.string().trim().min(1).optional(),
      })
      .strict()
      .prefault({}),
    attend: z
      .object({
        /** Wait until the newest comment is this old, so a whole review lands first. */
        quiet: Duration.default(45_000),
        /** Time limit for each validation command. */
        validateTimeout: Duration.default(10 * 60_000),
        /**
         * How long a pull request that sits on another waits for it before it is answered anyway. The one below leads,
         * but if it never stops having work, the ones above would wait for good.
         */
        stackPatience: Duration.default(DEFAULT_STACK_PATIENCE),
        maxPerCycle: z.number().int().min(1).max(50).default(2),
        /** Let the host merge your round pull requests by itself, with this method; a repository may set its own. */
        autoMerge: z.enum(["off", "squash", "merge", "rebase"]).default("off"),
      })
      .strict()
      .prefault({}),
    /** The time-saved estimate on the Statistics page: minutes of your time each kind of work is worth. */
    stats: z
      .object({
        minutesPerReview: z.number().int().min(0).max(600).default(DEFAULT_STATS_MINUTES.review),
        minutesPerReply: z.number().int().min(0).max(600).default(DEFAULT_STATS_MINUTES.reply),
        minutesPerFix: z.number().int().min(0).max(600).default(DEFAULT_STATS_MINUTES.fix),
        /** A conflict or red-CI round fixed. */
        minutesPerConflict: z.number().int().min(0).max(600).default(DEFAULT_STATS_MINUTES.conflict),
      })
      .strict()
      .prefault({}),
    review: z
      .object({
        /** Wait after a new head appears before reviewing it. */
        settle: Duration.default(DEFAULT_RULES.settleMs),
        /** Wait for running CI up to this long. */
        ciMaxWait: Duration.default(DEFAULT_RULES.ciMaxWaitMs),
        maxFailures: z.number().int().min(1).default(DEFAULT_RULES.maxFailures),
        /** What CI must say first: any (only wait for a running one), not-failing, or passing. */
        ci: z.enum(CI_REQUIREMENTS).default(DEFAULT_RULES.ci),
        /** review: pull requests with conflicts are reviewed too. skip: they wait until the conflicts are solved. */
        conflicts: z.enum(CONFLICT_POLICIES).default(DEFAULT_RULES.conflicts),
        /** all: every pull request. asked: only those you asked the crew for (review request or ask label). */
        trigger: z.enum(REVIEW_TRIGGERS).default(DEFAULT_RULES.trigger),
        /** The label that asks for a review when trigger = "asked". */
        askLabel: z.string().trim().min(1).default(DEFAULT_RULES.askLabel),
        lenses: z.array(z.string()).default(["correctness", "contracts", "security", "architecture", "tests", "ui", "docs"]),
        verifier: z.boolean().default(true),
        /** The verifier may raise a severity, with a real place that shows the impact, up to major. */
        verifierRaise: z.boolean().default(true),
        /**
         * Simple mode: a preset (thorough, balanced, lean, minimal) and/or steps 0 to 4 for cost, quality and speed.
         * The crew derives the knobs from them; a value set explicitly in the config wins over the derived one.
         * Unset: thorough, which is the built-in behavior.
         */
        goals: z
          .object({
            preset: z.enum(GOAL_PRESETS).optional(),
            cost: z.number().int().min(0).max(4).optional(),
            quality: z.number().int().min(0).max(4).optional(),
            speed: z.number().int().min(0).max(4).optional(),
          })
          .strict()
          .optional(),
        /** Which findings the verifier checks: all, or only blockers and majors. Unset: the profile decides. */
        verifyScope: z.enum(["all", "serious"]).optional(),
        /** A re-review starts from what changed since the last one. Unset: the profile decides (lean and solo do). */
        deltaFirst: z.boolean().optional(),
        /** How much project context each agent gets. */
        context: z.enum(["full", "compact"]).default("full"),
        /** Limits on inline threads. Blockers are never limited; unset means no limit. Nits have maxNits. */
        threads: z
          .object({
            total: z.number().int().min(0).optional(),
            major: z.number().int().min(0).optional(),
            minor: z.number().int().min(0).optional(),
          })
          .strict()
          .prefault({}),
        /** fast, standard or gate (see REVIEW_PROFILES). */
        profile: z.enum(REVIEW_PROFILES).default("standard"),
        /** How severities look in posts: crewreview (🔴 🟠 🟡 ⚪), signs (⛔ ⚠ 💅) or custom (from review.labels). */
        severityStyle: z.enum(SEVERITY_STYLES).default("crewreview"),
        /**
         * Icons and names in posts, per severity (with severityStyle = "custom") and per category (the lens names, with any
         * style). Unset: the translated names in the comment language. A repository may override single entries.
         * [review.labels.severity.blocker] icon = "🛑", label = "Must fix"; [review.labels.category.security] icon = "🔒"
         */
        labels: LabelOverridesSchema.default({}),
        /** Add the crew's own account as a requested reviewer: off, on-start (when it starts a review) or on-queue (as soon as it sees the head). */
        requestSelf: z.enum(REQUEST_SELF).default("off"),
        /** At most this many nits go inline; the rest are listed in one line of the summary. */
        maxNits: z.number().int().min(0).default(5),
        /** At most this many minors go inline; the rest are listed in one line of the summary. Blockers and majors are never capped. */
        maxMinors: z.number().int().min(0).default(5),
        /** Ask low-confidence findings the verifier didn't confirm as questions in the summary. Off: they are left out and counted. */
        askUnconfirmed: z.boolean().default(false),
        /** Language the agents write findings in. Unset: the interface language. */
        commentLanguage: z.string().optional(),
        policy: z
          .object({
            requestChangesAt: z.union([Severity, z.literal("never")]).default(DEFAULT_POLICY.requestChangesAt),
            allowApprove: z.boolean().default(DEFAULT_POLICY.allowApprove),
            approveBlockedAt: Severity.default(DEFAULT_POLICY.approveBlockedAt),
            approveMaxChangedLines: z.number().int().min(0).default(DEFAULT_POLICY.approveMaxChangedLines),
            requireVerifier: z.boolean().default(DEFAULT_POLICY.requireVerifier),
            /** Approve only a review Crewreview trusts: every lens finished, every file read, CI green. */
            requireTrusted: z.boolean().default(false),
          })
          .strict()
          .prefault({}),
      })
      .strict()
      .prefault({}),
  })
  .strict();

export type Config = z.output<typeof ConfigSchema>;

export class ConfigError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(message);
  }
}

const setPath = (o: Record<string, unknown>, path: string, v: unknown) => {
  const keys = path.split(".");
  const last = keys.pop()!;
  let at = o;
  for (const k of keys) {
    const next = at[k];
    at = (at[k] = next && typeof next === "object" && !Array.isArray(next) ? { ...(next as object) } : {}) as Record<string, unknown>;
  }
  if (at[last] === undefined) at[last] = v;
};

/**
 * Resolution order: a value written in the config, then the one the goals derive, then the built-in default. With no
 * `[review.goals]` nothing is derived, so an existing config means what it always did.
 */
export function applyGoals(value: unknown): unknown {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const goals = (raw.review as { goals?: unknown } | undefined)?.goals;
  if (!goals || typeof goals !== "object") return value;
  const spec = goals as { preset?: never; cost?: number; quality?: number; speed?: number };
  const out: Record<string, unknown> = { ...raw };
  try {
    for (const [k, v] of Object.entries(planConfigValues(planFromGoals(spec)))) setPath(out, k, v);
  } catch {
    return value;
  }
  return out;
}

export function parseConfig(value: unknown, path = "<inline>"): Config {
  const r = ConfigSchema.safeParse(applyGoals(value) ?? {});
  if (!r.success) {
    const msg = r.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    throw new ConfigError(path, msg);
  }
  return r.data;
}

/** Load the user's config. A missing file means defaults. */
export async function loadConfig(path = configFile()): Promise<{ config: Config; path: string; exists: boolean }> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return { config: parseConfig({}), path, exists: false };
    throw new ConfigError(path, (e as Error).message);
  }
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch (e) {
    throw new ConfigError(path, (e as Error).message);
  }
  return { config: parseConfig(raw, path), path, exists: true };
}

export function defaultConcurrency(cpus: number): number {
  return Math.max(1, Math.min(4, Math.floor(cpus / 2)));
}
