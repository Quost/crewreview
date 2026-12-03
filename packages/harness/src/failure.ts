import type { FailureKind } from "./types.ts";
import type { ProcessResult } from "./process.ts";

const QUOTA = /(usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|out of credits|limit reached|insufficient_quota|overloaded)/i;
const AUTH = /(not logged in|log ?in required|please (run )?\/?login|authentication (is )?required|failed to authenticate|not authenticated|unauthori[sz]ed|invalid api key|oauth (token|session) (has )?expired|session (has )?expired|\b401\b|sign in)/i;

/** Classify why a run failed from its exit and output. Patterns are broad on purpose. */
export function classifyFailure(r: ProcessResult, text = ""): FailureKind | undefined {
  if (r.spawnError) return "crash";
  if (r.aborted) return "aborted";
  if (r.timedOut) return "timeout";
  if (r.stalled) return "stalled";
  const all = `${text}\n${r.stderr}\n${r.stdout.slice(-4000)}`;
  if (r.exitCode !== 0 || text === "") {
    if (QUOTA.test(all)) return "quota";
    if (AUTH.test(all)) return "auth";
    if (r.exitCode !== 0) return "crash";
  }
  return undefined;
}

/** The last `n` lines of a run's output, each repeated line kept once, where it last appeared, so noise doesn't hide the cause. */
export function lastLines(text: string, n = 12): string {
  const lines = text.trim().split("\n");
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = lines.length - 1; i >= 0 && out.length < n; i--) {
    const key = lines[i]!.replace(/\d+/g, "#").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.unshift(lines[i]!);
  }
  return out.join("\n");
}
