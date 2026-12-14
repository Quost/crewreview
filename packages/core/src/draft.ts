/**
 * Whether a form has unsaved changes, and what a reset would change. Pure, so the dashboard's guard against leaving
 * with unsaved work and its "reset to recommended defaults" rest on tested rules.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The own entries of an object that hold a value: a key set to undefined is the same as a key that is missing. */
function present(o: Record<string, unknown>): [string, unknown][] {
  return Object.entries(o).filter(([, v]) => v !== undefined);
}

/**
 * Whether two drafts hold the same values: objects compare by key, whatever the order, a key set to undefined counts
 * as missing, and arrays compare in order. null is a value of its own (it is how a setting says "not set").
 */
export function sameDraft(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (Array.isArray(a) || Array.isArray(b)) return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((x, i) => sameDraft(x, b[i]));
  if (isRecord(a) && isRecord(b)) {
    const ea = present(a);
    if (ea.length !== present(b).length) return false;
    return ea.every(([k, v]) => k in b && sameDraft(v, b[k]));
  }
  return false;
}

/** Whether the draft differs from what is saved. */
export const isDirty = (draft: unknown, saved: unknown): boolean => !sameDraft(draft, saved);

export interface DraftChange {
  key: string;
  from: unknown;
  to: unknown;
}

/** What setting each of these keys to its target would change: the keys whose current value differs, in the order of `keys`. */
export function changesTo(current: Record<string, unknown>, target: Record<string, unknown>, keys: readonly string[] = Object.keys(target)): DraftChange[] {
  return keys.filter((k) => k in target && !sameDraft(current[k], target[k])).map((key) => ({ key, from: current[key], to: target[key] }));
}

/** A nested object as dotted keys (`severity.nit.icon`), leaving out what holds nothing (undefined, empty text). */
export function flatten(o: unknown, prefix = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(o)) return out;
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (isRecord(v)) Object.assign(out, flatten(v, key));
    else if (v !== undefined && v !== "") out[key] = v;
  }
  return out;
}

/** What a repository's settings are reset to: the schema defaults the daemon reports for a freshly linked repository. */
export interface RepoDefaults {
  review: { mode: string; authors: string; reviewDrafts: boolean; reviewBots: boolean; baseBranches: string[] };
  attend: { mode: string; fromCrew: boolean; conflicts: boolean; ci: boolean; protectedFiles: string; decide: string; autonomy: string; reReview: boolean; reReviewWho: string };
}

/** The part of a linked repository's settings a reset covers (the shape of GET /api/repos, read loosely). */
export interface RepoSettingsView {
  review: Record<string, unknown> & { mode: string; authors: string };
  attend: Record<string, unknown> & { mode: string };
}

/** The review knobs a repository may set for itself (its own style): any of them set means it has a style of its own. */
const OWN_STYLE = ["goals", "profile", "lenses", "verify", "verifierRaise", "verifyScope", "deltaFirst", "context", "maxNits", "maxMinors", "threads"] as const;

/** "own" when the repository has its own value, null when it follows the global setting. */
const own = (v: unknown): "own" | null => (v === undefined || v === null || (typeof v === "object" && Object.keys(v as object).length === 0) ? null : "own");

/**
 * A repository's settings as flat, comparable values: a null means "follows the global setting" (or has nothing of its
 * own), so a repository that follows everywhere and one that was reset read the same.
 */
export function repoState(r: RepoSettingsView): Record<string, unknown> {
  const rv = r.review;
  const at = r.attend;
  return {
    "review.mode": rv.mode,
    "review.authors": rv.authors,
    "review.trigger": rv.trigger ?? null,
    "review.askLabel": rv.askLabel ?? null,
    "review.ci": rv.ci ?? null,
    "review.conflicts": rv.conflicts ?? null,
    "review.reviewDrafts": !!rv.reviewDrafts,
    "review.reviewBots": !!rv.reviewBots,
    "review.baseBranches": (rv.baseBranches as string[] | undefined) ?? [],
    "review.allowApprove": rv.allowApprove ?? null,
    "review.style": OWN_STYLE.some((k) => own(rv[k]) !== null) ? "own" : null,
    "review.look": rv.severityStyle || Object.keys(flatten(rv.labels)).length ? "own" : null,
    "review.requestSelf": rv.requestSelf ?? null,
    "attend.mode": at.mode,
    "attend.reReview": at.reReview === false ? "off" : at.reReviewWho === "all" ? "all" : "commented",
    "attend.fromCrew": !!at.fromCrew,
    "attend.conflicts": !!at.conflicts,
    "attend.ci": !!at.ci,
    "attend.autoMerge": at.autoMerge ?? null,
    "attend.protectedFiles": at.protectedFiles,
    "attend.decide": at.decide,
    "attend.autonomy": at.autonomy,
  };
}

/** What `repoState` reads for a repository after a reset: the defaults, and the global setting everywhere else. */
export function repoDefaultState(d: RepoDefaults): Record<string, unknown> {
  return repoState({
    review: { ...d.review },
    attend: { ...d.attend },
  });
}

/** The request that applies a reset to a repository (PATCH /api/repos/:id): defaults for what has one, null to follow the global setting. */
export function repoResetBody(d: RepoDefaults): Record<string, unknown> {
  const clear = Object.fromEntries(["profile", "lenses", "verify", "verifierRaise", "verifyScope", "deltaFirst", "context", "maxNits", "maxMinors", "threads"].map((k) => [k, null]));
  return {
    review: {
      ...d.review,
      trigger: null,
      askLabel: null,
      ci: null,
      conflicts: null,
      allowApprove: null,
      requestSelf: null,
      severityStyle: null,
      labels: null,
      tune: { ...clear, goals: null },
    },
    attend: { ...d.attend, autoMerge: null },
  };
}
