import { normalizeRepoPath } from "./evidence.ts";
import type { LensResult } from "./model.ts";

/**
 * Changed files a lens that ran to the end said it didn't read, worth one focused second pass. A failed lens has its
 * own retry; a file that isn't in the change (the model named something else) or that nobody gets the diff of is no gap.
 * Empty: nothing to ask again. Pure, so the engine only has to run what this says.
 */
export function needsCoveragePass(lenses: readonly LensResult[], files: readonly string[]): string[] {
  const changed = new Set(files.map((f) => normalizeRepoPath(f) ?? f));
  const out: string[] = [];
  for (const l of lenses) {
    if (l.status !== "ok") continue;
    for (const raw of l.uncovered) {
      const p = normalizeRepoPath(raw) ?? raw;
      if (changed.has(p) && !out.includes(p)) out.push(p);
    }
  }
  return out;
}

function sum(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

/**
 * Fold a focused second pass into the first run of the same lens: its findings and checks join, and a file stays
 * "not reviewed" only if the second pass left it out too. A second pass that failed changes nothing.
 */
export function mergeCoveragePass(first: LensResult, second: LensResult | undefined): LensResult {
  if (!second || second.status !== "ok" || first.status !== "ok") return first;
  const still = new Set(second.uncovered.map((p) => normalizeRepoPath(p) ?? p));
  const uncovered = first.uncovered.filter((p) => still.has(normalizeRepoPath(p) ?? p));
  const checks = [...(first.checks ?? []), ...(second.checks ?? [])];
  const usage =
    first.usage || second.usage
      ? {
          ...(sum(first.usage?.inputTokens, second.usage?.inputTokens) !== undefined ? { inputTokens: sum(first.usage?.inputTokens, second.usage?.inputTokens) } : {}),
          ...(sum(first.usage?.outputTokens, second.usage?.outputTokens) !== undefined ? { outputTokens: sum(first.usage?.outputTokens, second.usage?.outputTokens) } : {}),
          ...(sum(first.usage?.costUsd, second.usage?.costUsd) !== undefined ? { costUsd: sum(first.usage?.costUsd, second.usage?.costUsd) } : {}),
        }
      : undefined;
  return {
    ...first,
    findings: [...first.findings, ...second.findings],
    coverage: uncovered.length === 0 ? "full" : "partial",
    uncovered,
    ...(checks.length ? { checks } : {}),
    durationMs: first.durationMs + second.durationMs,
    ...(usage ? { usage } : {}),
  };
}
