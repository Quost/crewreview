// "Back to what Crewreview recommends", worked out as a pure function: which settings and which of your own lens files
// a reset would touch, and what each one would become. Nothing is written here; the daemon and the CLI apply the plan
// after showing it, and keep a copy first.

export const RESET_SCOPES = ["lenses", "review", "all"] as const;
export type ResetScope = (typeof RESET_SCOPES)[number];

export const isResetScope = (v: unknown): v is ResetScope => RESET_SCOPES.includes(v as ResetScope);

/** The settings a scope covers. `all` is every setting but the person's git identity (`git.*`), which has no recommendation. */
export function inScope(scope: ResetScope, key: string): boolean {
  if (scope === "lenses") return key === "review.lenses";
  if (scope === "review") return key.startsWith("review.");
  return !key.startsWith("git.");
}

export interface ResetChange {
  /** The setting's path in config.toml, or `lens:<id>` for a file of your own. */
  key: string;
  from: unknown;
  to: unknown;
}

export interface ResetPlan {
  scope: ResetScope;
  /** What to write: a setting back to its recommended value (`null` clears an optional one). */
  values: Record<string, unknown>;
  /** Ids of your own lens files to remove. Built-in lenses are not files, so removing your version brings them back. */
  removeLenses: string[];
  changes: ResetChange[];
}

/** Settings that, left empty, follow the review profile. A reset clears them instead of writing today's value, so they keep following it. */
export const FOLLOWS_PROFILE: readonly string[] = ["review.deltaFirst", "review.verifyScope"];

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/**
 * The plan for a reset. `current` and `defaults` are the settings as the dashboard reads them (same keys); a key with
 * no recommendation is left alone. Only what differs is listed, so an empty plan means "already recommended".
 * Pure: the same inputs always give the same plan, in a stable order.
 */
export function factoryReset(scope: ResetScope, current: Readonly<Record<string, unknown>>, defaults: Readonly<Record<string, unknown>>, userLenses: readonly string[]): ResetPlan {
  const values: Record<string, unknown> = {};
  const changes: ResetChange[] = [];
  for (const key of Object.keys(defaults).sort()) {
    if (!inScope(scope, key) || same(current[key], defaults[key])) continue;
    values[key] = FOLLOWS_PROFILE.includes(key) ? null : (defaults[key] ?? null);
    changes.push({ key, from: current[key] ?? null, to: defaults[key] ?? null });
  }
  const removeLenses = scope === "review" ? [] : [...userLenses].sort();
  for (const id of removeLenses) changes.push({ key: `lens:${id}`, from: "yours", to: null });
  return { scope, values, removeLenses, changes };
}
