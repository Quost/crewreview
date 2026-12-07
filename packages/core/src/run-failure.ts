export type RunFailureKind = "timeout" | "stalled" | "quota" | "auth" | "crash" | "aborted" | "unsupported";

export interface RunFailureInput {
  failure: RunFailureKind | string;
  /** What the run printed last, as the harness kept it. */
  error?: string;
  /** The limits the run had, in milliseconds. */
  timeoutMs?: number;
  stallMs?: number;
}

export type RunFailureSummary =
  /** The run was cut off by a limit: say which, and for how long. `minutes` may have one decimal. */
  | { kind: "stalled" | "timeout"; minutes: number; detail: string[] }
  /** Any other failure keeps its kind and the output as it is. */
  | { kind: "other"; failure: string; detail: string[] };

/** A span in minutes, rounded to a tenth, never 0: 90 s is 1.5, 25 min is 25. */
export function minutesOf(ms: number): number {
  return Math.max(0.1, Math.round(ms / 6000) / 10);
}

/**
 * The distinct, non-empty output lines of a failed run, at most `max`, each repeated line kept once where it last
 * appeared (numbers don't tell lines apart). Detail for a person, never the reason itself.
 */
export function detailLines(text: string | undefined, max = 3): string[] {
  const lines = (text ?? "").split("\n").map((l) => l.trimEnd()).filter((l) => l.trim() !== "");
  const out: string[] = [];
  const seen = new Set<string>();
  for (let i = lines.length - 1; i >= 0 && out.length < max; i--) {
    const key = lines[i]!.replace(/\d+/g, "#").trim();
    if (seen.has(key)) continue;
    seen.add(key);
    out.unshift(lines[i]!.slice(0, 300));
  }
  return out;
}

/** Why a run ended, for the person reading about it: a stall or a timeout says so, with its limit. */
export function summarizeRunFailure(f: RunFailureInput): RunFailureSummary {
  const detail = detailLines(f.error);
  if (f.failure === "stalled" && f.stallMs && f.stallMs > 0) return { kind: "stalled", minutes: minutesOf(f.stallMs), detail };
  if (f.failure === "timeout" && f.timeoutMs && f.timeoutMs > 0) return { kind: "timeout", minutes: minutesOf(f.timeoutMs), detail };
  return { kind: "other", failure: f.failure, detail };
}
