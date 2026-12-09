import { computeStats, KNOWN_VERDICTS, periodStart, reportAgentWork, splitMinutes, type Stats, type StatsAgentWork, type StatsMinutes } from "@crewreview/core";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Translator } from "@crewreview/i18n";
import type { Config } from "./config.ts";
import type { Style } from "./report.ts";
import type { Store } from "./state.ts";

/** The minutes per unit the time-saved estimate uses, from `[stats]` in config.toml. */
export function statsMinutes(config: Config): StatsMinutes {
  const s = config.stats;
  return { review: s.minutesPerReview, reply: s.minutesPerReply, fix: s.minutesPerFix, conflict: s.minutesPerConflict };
}

// A finished review's report never changes: what was read from it is kept for the life of the process.
const reportCache = new Map<string, StatsAgentWork | null>();

/** The agent work of the review saved in `jobDir`, or null when its report is missing or unreadable. */
function agentWork(jobDir: string | null): StatsAgentWork | null {
  if (!jobDir) return null;
  if (reportCache.has(jobDir)) return reportCache.get(jobDir)!;
  let work: StatsAgentWork | null = null;
  try {
    const file = join(jobDir, "report.json");
    if (existsSync(file)) work = reportAgentWork(readFileSync(file, "utf8"));
  } catch {
    work = null;
  }
  reportCache.set(jobDir, work);
  return work;
}

const CACHE_MS = 10_000;
const cache = new WeakMap<Store, Map<string, { at: number; stats: Stats }>>();

/**
 * What the crew did over a period, counted from the store. Reads only. The result is kept for a few seconds per
 * period, repository and minutes, so a dashboard that refreshes doesn't recount every row each time. Passing `now`
 * skips the cache.
 */
export function readStats(store: Store, config: Config, o: { days: number | "all"; repo?: string; now?: number }): Stats {
  const minutes = statsMinutes(config);
  const key = JSON.stringify([o.days, o.repo ?? null, minutes]);
  const mine = cache.get(store) ?? new Map();
  cache.set(store, mine);
  const hit = o.now === undefined ? mine.get(key) : undefined;
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.stats;
  const now = o.now ?? Date.now();
  const rows = store.statsRows({ repo: o.repo, since: periodStart(o.days, now) });
  const reviews = rows.reviews.map(({ jobDir, ...r }) => ({ ...r, agent: agentWork(jobDir) }));
  const stats = computeStats({ ...rows, reviews, now, days: o.days, repo: o.repo, minutes });
  if (o.now === undefined) mine.set(key, { at: Date.now(), stats });
  return stats;
}

/** A review verdict by name; one this version doesn't know gets a plain fallback instead of its raw key. */
export function verdictText(t: Translator, verdict: string): string {
  return KNOWN_VERDICTS.includes(verdict) ? t.t(`verdict.${verdict}` as never) : t.t("stats.verdictOther");
}

/** A span of minutes in words: "45 min", "2 h 15 min", "3 d 4 h". */
export function minutesText(t: Translator, total: number): string {
  const p = splitMinutes(total);
  if (p.unit === "minutes") return t.t("stats.duration.minutes", { m: p.m });
  if (p.unit === "hours") return t.t("stats.duration.hours", { h: p.d * 24 + p.h, m: p.m });
  return t.t("stats.duration.days", { d: p.d, h: p.h });
}

export function periodText(t: Translator, days: Stats["days"]): string {
  if (days === "all") return t.t("stats.period.all");
  return days === 1 ? t.t("stats.period.today") : t.t("stats.period.days", { days });
}

/** The statistics as terminal lines, the same numbers the dashboard shows. */
export function renderStats(s: Stats, t: Translator, style: Style): string {
  const n = (v: number) => v.toLocaleString(t.locale);
  const out: string[] = [];
  const row = (label: string, value: string | number) => out.push(`  ${label.padEnd(38)} ${typeof value === "number" ? n(value) : value}`);
  const head = (text: string) => out.push("", style.bold(text));

  out.push(style.bold(`${t.t("stats.title")} · ${periodText(t, s.days)}${s.repo ? ` · ${s.repo}` : ""}`));

  head(t.t("stats.section.reviews"));
  row(t.t("stats.prsReviewed"), s.reviews.prs);
  row(t.t("stats.reviewsPosted"), s.reviews.posted);
  for (const [verdict, count] of Object.entries(s.reviews.byVerdict)) row(`  ${verdictText(t, verdict)}`, count);
  row(t.t("stats.findingsPosted"), s.reviews.findingsPosted);
  row(t.t("stats.reviewsFailed"), s.reviews.failed);

  head(t.t("stats.section.answers"));
  row(t.t("stats.prsAttended"), s.attends.prs);
  row(t.t("stats.answers"), s.attends.answers);
  row(t.t("stats.replies"), s.attends.replies);
  row(t.t("stats.threadsResolved"), s.attends.threadsResolved);
  row(t.t("stats.fixes"), s.attends.fixes);
  row(t.t("stats.conflictRounds"), s.attends.conflictRounds);
  row(t.t("stats.ciRounds"), s.attends.ciRounds);
  row(t.t("stats.leftToYou"), s.attends.leftToYou);
  row(t.t("stats.gaveUp"), s.attends.gaveUp);
  row(t.t("stats.median"), s.response.medianMs === null ? t.t("stats.medianNone") : minutesText(t, s.response.medianMs / 60_000));
  row(t.t("stats.headsSeen"), s.headsSeen);

  head(t.t("stats.section.runs"));
  row(t.t("stats.agentRuns"), s.runs.reviews + s.runs.attends);
  row(t.t("stats.runsFailed"), s.runs.failures);
  const harnesses = Object.entries(s.runs.byHarness).sort(([a], [b]) => a.localeCompare(b));
  if (harnesses.length) {
    out.push(`  ${style.dim(t.t("stats.byHarness"))}`);
    for (const [name, h] of harnesses) out.push(`    ${t.t("stats.harnessLine", { name, runs: n(h.runs), failed: n(h.failed) })}`);
  }

  head(`${t.t("stats.section.time")}`);
  for (const l of s.timeSaved.lines) out.push(`  ${t.t("stats.formulaLine", { count: n(l.count), unit: t.t(`stats.unit.${l.key}` as never), each: l.minutesEach, total: n(l.minutes) })}`);
  out.push(`  ${style.bold(t.t("stats.savedEstimate", { time: minutesText(t, s.timeSaved.minutes), minutes: n(s.timeSaved.minutes) }))}`);
  out.push(`  ${style.dim(t.t("stats.estimateNote"))}`);
  out.push(`  ${style.dim(t.t("stats.autoMergeNote"))}`);

  const active = s.daily.filter((d) => d.reviews + d.replies + d.fixes + d.resolved > 0);
  if (active.length) {
    head(t.t("stats.section.daily"));
    const top = Math.max(...active.map((d) => d.minutes), 1);
    const cols = [t.t("stats.col.day"), t.t("stats.col.reviews"), t.t("stats.col.replies"), t.t("stats.col.fixes"), t.t("stats.col.resolved"), t.t("stats.col.minutes")];
    const rows = active.map((d) => [d.day, n(d.reviews), n(d.replies), n(d.fixes), n(d.resolved), n(d.minutes)]);
    const widths = cols.map((c, i) => Math.max(c.length, ...rows.map((r) => r[i]!.length)));
    out.push(style.dim(`  ${cols.map((c, i) => (i ? c.padStart(widths[i]!) : c.padEnd(widths[i]!))).join("  ")}`));
    active.forEach((d, k) => out.push(`  ${rows[k]!.map((x, i) => (i ? x.padStart(widths[i]!) : x.padEnd(widths[i]!))).join("  ")}  ${style.cyan("█".repeat(Math.max(d.minutes > 0 ? 1 : 0, Math.round((d.minutes / top) * 20))))}`));
  }
  return out.join("\n");
}
