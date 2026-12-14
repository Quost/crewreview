import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { COPILOT_REVIEWER_LOGINS, DEFAULT_RULES, GOAL_PRESETS, LabelOverridesSchema, RE_REVIEW_WHO, REQUEST_SELF, REVIEW_PROFILES, SEVERITIES, SEVERITY_STYLES } from "@crewreview/core";
import { globMatch, parseOwnerUrl, parseRepoUrl, repoRef, type RepoRef } from "@crewreview/hosts";
import { z } from "zod";
import { ConfigError, parseDuration } from "./config.ts";
import type { AppDirs } from "./paths.ts";

export const REVIEW_MODES = ["off", "inbox", "auto"] as const;
export type ReviewMode = (typeof REVIEW_MODES)[number];

const ReviewSettings = z
  .object({
    /** off: nothing. inbox: review and wait for your approval. auto: review and post. */
    mode: z.enum(REVIEW_MODES).default("inbox"),
    authors: z.enum(["others", "all", "mine"]).default(DEFAULT_RULES.authors),
    baseBranches: z.array(z.string()).default([]),
    skipLabels: z.array(z.string()).default(DEFAULT_RULES.skipLabels),
    reviewDrafts: z.boolean().default(false),
    reviewBots: z.boolean().default(false),
    /** Over review.ci: any, not-failing or passing. */
    ci: z.enum(["any", "not-failing", "passing"]).optional(),
    /** Over review.conflicts: review or skip. */
    conflicts: z.enum(["review", "skip"]).optional(),
    /** Over review.trigger: all, or asked (a review request for the crew's account, or the ask label). */
    trigger: z.enum(["all", "asked"]).optional(),
    /** Over review.askLabel. */
    askLabel: z.string().trim().min(1).optional(),
    lenses: z.array(z.string()).optional(),
    commentLanguage: z.string().optional(),
    harness: z.string().optional(),
    verifier: z.string().optional(),
    allowApprove: z.boolean().optional(),
    /** fast, standard or gate: over the global review.profile. */
    profile: z.enum(REVIEW_PROFILES).optional(),
    /** From which severity a review requests changes, or "never": over review.policy.requestChangesAt. */
    requestChangesAt: z.union([z.enum(SEVERITIES), z.literal("never")]).optional(),
    /** Approve only a trusted review: over review.policy.requireTrusted (the gate profile turns it on). */
    requireTrusted: z.boolean().optional(),
    /** Above this many changed lines, no automatic approval: over review.policy.approveMaxChangedLines. */
    approveMaxChangedLines: z.number().int().min(0).optional(),
    /** crewreview (🔴 🟠 🟡 ⚪), signs (⛔ ⚠ 💅) or custom: over review.severityStyle. */
    severityStyle: z.enum(SEVERITY_STYLES).optional(),
    /** Icons and names over review.labels, entry by entry. */
    labels: LabelOverridesSchema.optional(),
    /** Over review.requestSelf: off, on-start or on-queue. */
    requestSelf: z.enum(REQUEST_SELF).optional(),
    /** At most this many nits inline; the rest listed in the summary. */
    maxNits: z.number().int().min(0).optional(),
    /** At most this many minors inline; the rest listed in the summary. */
    maxMinors: z.number().int().min(0).optional(),
    /** Simple mode for this repository: a preset and/or steps 0 to 4. Its own values below win over what these derive. */
    goals: z
      .object({
        preset: z.enum(GOAL_PRESETS).optional(),
        cost: z.number().int().min(0).max(4).optional(),
        quality: z.number().int().min(0).max(4).optional(),
        speed: z.number().int().min(0).max(4).optional(),
      })
      .strict()
      .optional(),
    /** Whether the verifier runs, over review.verifier. */
    verify: z.boolean().optional(),
    verifierRaise: z.boolean().optional(),
    verifyScope: z.enum(["all", "serious"]).optional(),
    deltaFirst: z.boolean().optional(),
    context: z.enum(["full", "compact"]).optional(),
    /** Limits on inline threads, over review.threads. */
    threads: z
      .object({ total: z.number().int().min(0).optional(), major: z.number().int().min(0).optional(), minor: z.number().int().min(0).optional() })
      .strict()
      .optional(),
    /** More project rules for the reviewers, besides AGENTS.md and the like: paths in the repository; a folder gives its .md files. */
    guidelines: z.array(z.string()).optional(),
    /** Post reviews as this account instead of yours: a login signed in to gh, or env:VARIABLE with its token. */
    account: z.string().optional(),
  })
  .strict();

/** The review knobs a repository may tune (simple and advanced mode): a value sets one, null goes back to the global. */
export const TUNE_KEYS = ["goals", "profile", "lenses", "verify", "verifierRaise", "verifyScope", "deltaFirst", "context", "maxNits", "maxMinors", "threads"] as const;
export type TuneKey = (typeof TUNE_KEYS)[number];
const tuneShape = ReviewSettings.shape;
export const RepoTuneSchema = z
  .object(Object.fromEntries(TUNE_KEYS.map((k) => [k, tuneShape[k].nullable().optional()])) as { [K in TuneKey]: z.ZodOptional<z.ZodNullable<(typeof tuneShape)[K]>> })
  .strict();
export type RepoTune = z.output<typeof RepoTuneSchema>;

const AttendSettings = z
  .object({
    /** off: nothing. inbox: fix and draft replies, wait for your approval. auto: push and reply. */
    mode: z.enum(REVIEW_MODES).default("off"),
    /** Whose pull requests to attend: "mine" (default), "all", or "others". */
    authors: z.enum(["mine", "all", "others"]).default("mine"),
    /**
     * A label that keeps the crew away from a pull request, so you can say it from the host: no review, no answer, no
     * auto-merge. It's the one setting for that, in both loops (review.skipLabels still skips reviews by itself).
     */
    skipLabels: z.array(z.string()).default(["crewreview:skip"]),
    /** false: only answer, never change code. */
    fix: z.boolean().default(true),
    /** The polish loop: also act on findings Crewreview's reviewer left on your pull request. */
    fromCrew: z.boolean().default(false),
    /** How many published polish rounds per pull request before the loop stops. */
    maxPolishRounds: z.number().int().min(0).default(3),
    /**
     * Bots whose comments count: the host must say the author is a bot, and its login must be one of these exactly
     * (any case, `[bot]` optional). `copilot`, the old default, still names GitHub's Copilot reviewer.
     */
    trustedBots: z.array(z.string()).default([...COPILOT_REVIEWER_LOGINS]),
    /**
     * Also fix a conflict with the base: merge it (never rebase) and resolve the conflict markers. In a stack, also
     * take in the pull request below whenever it moves, and the base once it's merged.
     */
    conflicts: z.boolean().default(false),
    /**
     * In a stack, stay on the pull request that merges first until it is round (nothing in flight, no conflict, no
     * red CI) before touching the ones above it. Turn it off to attend every pull request of a stack in each pass.
     */
    stackInOrder: z.boolean().default(true),
    /**
     * When one of your pull requests is round (approved, no open thread, no conflict, CI not red, nothing left for the
     * attendant, the bottom of its stack), let the host merge it with this method once its checks pass. Unset: the
     * setting for every repository (attend.autoMerge in config.toml).
     */
    autoMerge: z.enum(["off", "squash", "merge", "rebase"]).optional(),
    /** Also fix what turned CI red on your pull request, from the failing jobs' logs. */
    ci: z.boolean().default(false),
    /**
     * How many rounds in a row may take on a red CI before it's left to you. Each fix is a new push, so a CI that stays
     * red (a flaky test, a runner failing, a missing secret) would otherwise fill the pull request with commits. A
     * green CI starts the count over. 0: a red CI is never taken on.
     */
    maxCiRounds: z.number().int().min(0).default(3),
    /**
     * Protected files (CI, deployment, AGENTS.md…) a reviewer commented on may be changed to answer that comment.
     * approve: that change waits for you, even in auto mode. auto: it goes out like any fix. Secrets never change.
     */
    protectedFiles: z.enum(["approve", "auto"]).default("approve"),
    /**
     * own (default): the attendant decides a trade-off a reviewer raised from the project's written decisions and
     * says why in the reply; only what it can't do (forbidden files, git host actions) comes back. ask: it goes back.
     */
    decide: z.enum(["ask", "own"]).default("own"),
    /**
     * standard: the attendant edits files and Crewreview runs the checks after it. full: it also runs the project's
     * checks itself (the commands in validate, exactly those, nothing else), deletes files by naming them, and gets
     * limits.fullTimeout to work. It never gets the host's token or any other secret, and never commits or pushes. The
     * checks run the pull request's code, as they do when Crewreview runs them after the agent.
     */
    autonomy: z.enum(["standard", "full"]).default("standard"),
    /** Commands that must pass in the worktree before anything is pushed, e.g. ["bun test"]. */
    validate: z.array(z.string()).default([]),
    /**
     * The project's own generators for files a merge leaves in conflict (translation catalogs, lockfiles). Crewreview
     * writes one side of each matched file and runs the command in the checkout; the agent never runs commands.
     * Example: [{ paths = ["priv/gettext/**"], run = "mix gettext.extract --merge" }].
     */
    regenerate: z
      .array(z.object({ paths: z.array(z.string().min(1)).min(1), run: z.string().min(1), take: z.enum(["head", "base"]).optional() }).strict())
      .default([]),
    harness: z.string().optional(),
    resolve: z.boolean().default(true),
    /** After answering, ask the reviewers to look again. */
    reReview: z.boolean().default(true),
    /** Who: commented (reviewers who asked for changes and whoever wrote what was answered) or all (everyone who reviewed). */
    reReviewWho: z.enum(RE_REVIEW_WHO).default("commented"),
    /** auto: after a round that touched two or more items, one comment on the pull request says what each one got (kept up to date, not repeated). off: only the replies in each thread. */
    summary: z.enum(["auto", "off"]).default("auto"),
    maxAttempts: z.number().int().min(1).default(3),
    commentLanguage: z.string().optional(),
  })
  .strict();

const RepoEntry = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9._-]*$/),
    url: z.string(),
    kind: z.enum(["github", "gitlab"]).optional(),
    /** An existing clone on this machine: the mirror borrows its objects so the first fetch is fast. */
    clone: z.string().optional(),
    /**
     * `org`: the URL is a GitHub organization or user, or a GitLab group, and every repository in it is linked with
     * these settings: new ones too, archived ones never. A repository linked on its own keeps its own settings.
     */
    scope: z.enum(["repo", "org"]).optional(),
    /** For an organization: only repositories whose path in it matches one of these (`*`, `**`, `?`). */
    include: z.array(z.string()).optional(),
    /** For an organization: leave out repositories whose path in it matches one of these. */
    exclude: z.array(z.string()).optional(),
    /** Linked but left alone: no reviews, no answers, until it's resumed. For an organization, all of it. */
    paused: z.boolean().optional(),
    review: ReviewSettings.prefault({}),
    attend: AttendSettings.prefault({}),
  })
  .strict();

const ReposFile = z.object({ repo: z.array(RepoEntry).default([]) }).strict();

/** The schema of a linked repository, for tests that walk it. */
export { RepoEntry as RepoEntrySchema };
export type RepoEntry = z.output<typeof RepoEntry>;
export type ReviewSettings = z.output<typeof ReviewSettings>;
export type AttendSettings = z.output<typeof AttendSettings>;

export interface LinkedRepo extends RepoEntry {
  ref: RepoRef;
  /** The organization link this repository comes from, when it isn't linked on its own. */
  org?: string;
}

export const isOrg = (r: Pick<RepoEntry, "scope">): boolean => r.scope === "org";

export function reposFile(dirs: AppDirs): string {
  return join(dirs.config, "repos.toml");
}

/** A short id from the slug: "acme/shop" → "acme-shop". */
export function repoIdFor(ref: RepoRef): string {
  return ref.slug.toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function loadRepos(path: string): Promise<LinkedRepo[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw new ConfigError(path, (e as Error).message);
  }
  let raw: unknown;
  try {
    raw = Bun.TOML.parse(text);
  } catch (e) {
    throw new ConfigError(path, (e as Error).message);
  }
  const r = ReposFile.safeParse(raw);
  if (!r.success) throw new ConfigError(path, r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const ids = new Set<string>();
  return r.data.repo.map((e) => {
    if (ids.has(e.id)) throw new ConfigError(path, `two repositories share the id "${e.id}"`);
    ids.add(e.id);
    try {
      return { ...e, ref: e.scope === "org" ? parseOwnerUrl(e.url, e.kind) : parseRepoUrl(e.url, e.kind) };
    } catch (err) {
      throw new ConfigError(path, `${e.id}: ${(err as Error).message}`);
    }
  });
}

function tomlValue(v: unknown): string {
  if (typeof v === "string") return JSON.stringify(v);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (Array.isArray(v)) return `[${v.map(tomlValue).join(", ")}]`;
  // A table (review.labels): written inline, so the entry stays one line.
  if (v && typeof v === "object") return `{ ${Object.entries(v).filter(([, x]) => x !== undefined).map(([k, x]) => `${/^[A-Za-z0-9_-]+$/.test(k) ? k : JSON.stringify(k)} = ${tomlValue(x)}`).join(", ")} }`;
  throw new Error(`can't write ${typeof v} to TOML`);
}

/** The file is Crewreview's to write (the CLI and the dashboard both change it); edit it by hand if you like. */
export function serializeRepos(repos: readonly RepoEntry[]): string {
  const out = ["# Repositories linked to Crewreview. `crewreview repo add` and the dashboard write this file.", ""];
  for (const r of repos) {
    out.push("[[repo]]");
    for (const k of ["id", "url", "kind", "clone", "scope", "include", "exclude", "paused"] as const) if (r[k] !== undefined) out.push(`${k} = ${tomlValue(r[k])}`);
    out.push("", "[repo.review]");
    for (const [k, v] of Object.entries(r.review)) if (v !== undefined) out.push(`${k} = ${tomlValue(v)}`);
    out.push("", "[repo.attend]");
    for (const [k, v] of Object.entries(r.attend)) if (v !== undefined) out.push(`${k} = ${tomlValue(v)}`);
    out.push("");
  }
  return out.join("\n");
}

export async function saveRepos(path: string, repos: readonly RepoEntry[]): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, serializeRepos(repos));
  await rename(tmp, path);
}

export function newRepoEntry(
  ref: RepoRef,
  overrides: Omit<Partial<RepoEntry>, "review" | "attend"> & { review?: Partial<ReviewSettings>; attend?: Partial<AttendSettings> } = {},
): RepoEntry {
  const review = ReviewSettings.parse(overrides.review ?? {});
  const attend = AttendSettings.parse(overrides.attend ?? {});
  return RepoEntry.parse({
    id: overrides.id ?? repoIdFor(ref),
    url: ref.webUrl,
    kind: ref.kind,
    clone: overrides.clone,
    scope: overrides.scope === "org" ? "org" : undefined,
    include: overrides.include?.length ? overrides.include : undefined,
    exclude: overrides.exclude?.length ? overrides.exclude : undefined,
    paused: overrides.paused || undefined,
    review,
    attend,
  });
}

/** Whether a repository at `path` in an organization link passes its include and exclude filters. */
export function inOrg(org: Pick<RepoEntry, "include" | "exclude">, path: string): boolean {
  if (org.include?.length && !org.include.some((p) => globMatch(p, path))) return false;
  return !org.exclude?.some((p) => globMatch(p, path));
}

/** One repository of an organization link, with the organization's settings. */
export function orgMember(org: LinkedRepo, slug: string): LinkedRepo {
  const ref = repoRef(org.ref.kind, org.ref.host, slug);
  const { scope: _s, include: _i, exclude: _e, clone: _c, ...settings } = org;
  return { ...settings, id: repoIdFor(ref), url: ref.webUrl, ref, org: org.id };
}

/**
 * Replace each organization link with its repositories that have something to do now, as `list` reports them.
 * Repositories linked on their own win over their organization's settings. Organizations that can't be listed are
 * reported to `onError` and skipped this time.
 */
export async function expandOrgs(
  links: readonly LinkedRepo[],
  list: (org: LinkedRepo) => Promise<string[]>,
  onError: (org: LinkedRepo, error: unknown) => void = () => {},
): Promise<LinkedRepo[]> {
  const own = links.filter((r) => !isOrg(r));
  const taken = new Set(own.flatMap((r) => [r.id, r.ref.webUrl.toLowerCase()]));
  const out = [...own];
  for (const org of links.filter(isOrg)) {
    let slugs: string[];
    try {
      slugs = await list(org);
    } catch (e) {
      onError(org, e);
      continue;
    }
    for (const slug of slugs) {
      if (!slug.toLowerCase().startsWith(`${org.ref.slug.toLowerCase()}/`) || !inOrg(org, slug.slice(org.ref.slug.length + 1))) continue;
      const member = orgMember(org, slug);
      if (taken.has(member.id) || taken.has(member.ref.webUrl.toLowerCase())) continue;
      taken.add(member.id);
      out.push(member);
    }
  }
  return out;
}

/**
 * The linked repository an inbox item or job belongs to: linked on its own, or one of an organization's, found by
 * the pull request's address.
 */
export function findLinked(links: readonly LinkedRepo[], id: string, prUrl?: string): LinkedRepo | undefined {
  const own = links.find((r) => r.id === id && !isOrg(r));
  if (own || !prUrl) return own;
  let ref: RepoRef;
  try {
    ref = parseRepoUrl(prUrl);
  } catch {
    return undefined;
  }
  for (const org of links.filter(isOrg)) {
    if (org.ref.host !== ref.host || !ref.slug.toLowerCase().startsWith(`${org.ref.slug.toLowerCase()}/`)) continue;
    const member = orgMember(org, ref.slug);
    if (member.id === id) return member;
  }
  return undefined;
}

export { parseDuration };
