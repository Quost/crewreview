import type { Finding } from "./model.ts";
import type { VerifyScope } from "./goals.ts";
import type { ReviewProfile } from "./profiles.ts";

/** One agent session that covers one or more lenses. A group of one is an ordinary lens run. */
export interface LensGroup {
  /** The lens id for a group of one, else the group's name ("code", "design", "solo"). */
  id: string;
  /** Lens ids, in the order the prompt lists them. */
  lenses: string[];
}

/** The lean profile's groups: what is read as code, and what is read as design and words. */
export const LEAN_GROUPS: readonly { id: string; lenses: readonly string[] }[] = [
  { id: "code", lenses: ["correctness", "contracts", "security", "tests"] },
  { id: "design", lenses: ["architecture", "ui", "ux-heuristics", "docs"] },
];

/**
 * Which lenses share an agent. `lenses` are the ids that apply to this change, in run order. The standard, fast and gate
 * profiles run one agent per lens. Lean splits them into the LEAN_GROUPS, dropping members that don't apply and groups
 * left empty; a lens no group names (a repository's own) joins the last group so it costs no extra session. Solo puts
 * all of them in one group. Pure: the same inputs always give the same groups.
 */
export function groupLenses(lenses: readonly string[], profile: ReviewProfile): LensGroup[] {
  const ids = [...new Set(lenses)];
  const alone = () => ids.map((id) => ({ id, lenses: [id] }));
  if (profile === "solo") return ids.length === 0 ? [] : ids.length === 1 ? alone() : [{ id: "solo", lenses: ids }];
  if (profile !== "lean") return alone();
  const named = new Set(LEAN_GROUPS.flatMap((g) => g.lenses));
  const groups: LensGroup[] = [];
  for (const g of LEAN_GROUPS) {
    const members = g.lenses.filter((l) => ids.includes(l));
    if (members.length) groups.push({ id: g.id, lenses: members });
  }
  const extra = ids.filter((l) => !named.has(l));
  if (extra.length) {
    if (groups.length) groups[groups.length - 1]!.lenses.push(...extra);
    else groups.push({ id: "design", lenses: extra });
  }
  return groups.map((g) => (g.lenses.length === 1 ? { id: g.lenses[0]!, lenses: g.lenses } : g));
}

/** The lens a finding of a group belongs to: the one it names if it is a member, else the group's first lens. */
export function attributeLens(tag: string | undefined, members: readonly string[]): string {
  const t = tag?.trim().toLowerCase();
  return (t && members.find((m) => m.toLowerCase() === t)) || members[0]!;
}

/** Splits a group's findings by lens, every member present (possibly empty). */
export function splitByLens<T extends { lens?: string }>(findings: readonly T[], members: readonly string[]): Map<string, T[]> {
  const out = new Map<string, T[]>(members.map((m) => [m, []]));
  for (const f of findings) out.get(attributeLens(f.lens, members))!.push(f);
  return out;
}

/** Profiles that skip the nits past the cap when verifying (the scope "serious"). */
const VERIFIES_SERIOUS_ONLY: readonly ReviewProfile[] = ["lean", "solo"];

export interface VerifierPlan {
  run: boolean;
  /** Said as the review's verifier state when it doesn't run: nothing to check counts as verified; the rest doesn't. */
  verified: boolean;
}

/**
 * The findings the verifier is asked about. Scope "all" is every finding. Scope "serious" is every finding that will
 * become its own thread: blockers, majors, minors, and the first `maxNits` nits (the ones past the cap are only listed
 * in the summary, so they stay unverified). Pure and order-keeping, so the same findings give the same list.
 */
export function findingsToVerify<T extends Pick<Finding, "severity">>(findings: readonly T[], scope: VerifyScope, maxNits = Number.POSITIVE_INFINITY): T[] {
  if (scope === "all") return [...findings];
  let nits = 0;
  return findings.filter((f) => f.severity !== "nit" || ++nits <= Math.max(0, maxNits));
}

/**
 * Whether the verifier runs. With no findings there is nothing to check (counts as verified). Lean and solo default to
 * the scope "serious": the verifier runs when something that will be posted needs checking, which includes minors and
 * the nits within the cap; only nits past the cap go out unverified, and when nothing else is left to check the
 * verifier doesn't run and the verdict treats it as a missing verifier (no approval, no request for changes it would
 * have to back). Other profiles check every finding.
 */
export function planVerifier(i: { enabled: boolean; profile: ReviewProfile; scope?: VerifyScope; maxNits?: number; findings: readonly Pick<Finding, "severity">[] }): VerifierPlan {
  if (!i.enabled) return { run: false, verified: false };
  if (i.findings.length === 0) return { run: false, verified: true };
  const scope = i.scope ?? (VERIFIES_SERIOUS_ONLY.includes(i.profile) ? "serious" : "all");
  if (scope === "serious") return { run: findingsToVerify(i.findings, scope, i.maxNits).length > 0, verified: false };
  return { run: true, verified: false };
}
