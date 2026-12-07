import { summarizeRunFailure, type RunFailureInput } from "@crewreview/core";
import type { Translator } from "@crewreview/i18n";

/**
 * Why an agent run failed, as the line people read. A stall or a timeout opens with that, and how long it was
 * allowed ("stalled: no new output for 25 min"); the last distinct lines it printed follow as detail. Any other
 * failure keeps the `kind: output` form that quota and sign-in checks match on.
 */
export function runFailureText(t: Translator, f: RunFailureInput): string {
  const s = summarizeRunFailure(f);
  if (s.kind === "other") return `${f.failure}: ${f.error ?? ""}`;
  return [t.t(s.kind === "stalled" ? "run.stalled" : "run.timedOut", { minutes: s.minutes }), ...s.detail].join("\n");
}
