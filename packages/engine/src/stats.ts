import { computeStats, KNOWN_VERDICTS, periodStart, reportAgentWork, reportQuality, shareText, type QualityCounts, splitMinutes, type ReviewQuality, type Stats, type StatsAgentWork, type StatsMinutes } from "@crewreview/core";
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
const reportCache = new Map<string, { agent: StatsAgentWork | null; quality: ReviewQuality | null }>();

/** The agent work and quality signals of the review saved in `jobDir`; nulls when its report is missing or unreadable. */
function fromReport(jobDir: string | null): { agent: StatsAgentWork | null; quality: ReviewQuality | null } {
  const none = { agent: null, quality: null };
  if (!jobDir) return none;
  if (reportCache.has(jobDir)) return reportCache.get(jobDir)!;
  let read: { agent: StatsAgentWork | null; quality: ReviewQuality | null } = none;
  try {
    const file = join(jobDir, "report.json");
    if (existsSync(file)) {
      const json = readFileSync(file, "utf8");
      read = { agent: reportAgentWork(json), quality: reportQuality(json) };
    }
  } catch {
    read = none;
  }
  reportCache.set(jobDir, read);
  return read;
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
  const reviews = rows.reviews.map(({ jobDir, ...r }) => ({ ...r, ...fromReport(jobDir) }));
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

/** A time in ms in words: "42 s" under a minute, else minutes and hours as `minutesText`. */
export function statsDuration(t: Translator, ms: number | null): string {
  if (ms === null) return t.t("stats.dur.none");
  return ms < 60_000 ? t.t("stats.dur.seconds", { s: Math.round(ms / 1000) }) : minutesText(t, ms / 60_000);
}

/** The label of a histogram bucket: "under 5 min", "5 to 10 min", "over 30 min". */
export function bucketText(t: Translator, b: { fromMin: number; toMin: number | null }): string {
  if (b.toMin === null) return t.t("stats.bucket.gt", { from: b.fromMin });
  return b.fromMin === 0 ? t.t("stats.bucket.lt", { to: b.toMin }) : t.t("stats.bucket.range", { from: b.fromMin, to: b.toMin });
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

  head(t.t("stats.section.durations"));
  const d = s.durations;
  const ext = (x: { ms: number; repo: string; number: number } | null) => (x ? `${statsDuration(t, x.ms)} (${x.repo}#${x.number})` : t.t("stats.dur.none"));
  const lines: [string, typeof d.review][] = [
    [t.t("stats.dur.review"), d.review],
    [t.t("stats.dur.wait"), d.wait],
    [t.t("stats.dur.lead"), d.lead],
    [t.t("stats.dur.answer"), d.answer],
    [t.t("stats.dur.answerPublished"), d.answerPublished],
  ];
  for (const [label, x] of lines) {
    out.push(`  ${style.bold(label)}`);
    if (x.count === 0) {
      out.push(`    ${t.t("stats.dur.none")}`);
      continue;
    }
    out.push(`    ${t.t("stats.dur.col.count")}: ${n(x.count)} · ${t.t("stats.dur.col.avg")}: ${statsDuration(t, x.avgMs)} · ${t.t("stats.dur.col.median")}: ${statsDuration(t, x.medianMs)} · ${t.t("stats.dur.col.p90")}: ${statsDuration(t, x.p90Ms)}`);
    out.push(`    ${t.t("stats.dur.col.shortest")}: ${ext(x.min)} · ${t.t("stats.dur.col.longest")}: ${ext(x.max)}`);
  }
  if (d.review.count > 0) {
    out.push(`  ${style.dim(t.t("stats.chart.histogram"))}`);
    const top = Math.max(...d.histogram.map((b) => b.count), 1);
    const labels = d.histogram.map((b) => bucketText(t, b));
    const w = Math.max(...labels.map((l) => l.length));
    d.histogram.forEach((b, i) => out.push(`    ${labels[i]!.padEnd(w)}  ${String(b.count).padStart(4)}  ${style.cyan("█".repeat(Math.max(b.count > 0 ? 1 : 0, Math.round((b.count / top) * 20))))}`));
  }
  if (d.agent) {
    out.push(`  ${style.bold(t.t("stats.section.agentWork"))}`);
    out.push(`    ${t.t("stats.agent.runsPerReview")}: ${d.agent.runsPerReview.toLocaleString(t.locale, { maximumFractionDigits: 1 })} · ${t.t("stats.agent.minutesPerReview")}: ${d.agent.minutesPerReview.toLocaleString(t.locale, { maximumFractionDigits: 1 })}`);
    if (d.agent.costUsd !== null) out.push(`    ${t.t("stats.agent.cost")}: ${d.agent.costUsd.toLocaleString(t.locale, { style: "currency", currency: "USD" })} · ${t.t("stats.agent.costPerReview")}: ${d.agent.costPerReview!.toLocaleString(t.locale, { style: "currency", currency: "USD" })}`);
    out.push(`    ${style.dim(t.t("stats.agent.note", { reviews: d.agent.reviews }))}`);
  }
  out.push(`  ${style.dim(t.t("stats.dur.note"))}`);

  head(`${t.t("stats.section.time")}`);
  for (const l of s.timeSaved.lines) out.push(`  ${t.t("stats.formulaLine", { count: n(l.count), unit: t.t(`stats.unit.${l.key}` as never), each: l.minutesEach, total: n(l.minutes) })}`);
  out.push(`  ${style.bold(t.t("stats.savedEstimate", { time: minutesText(t, s.timeSaved.minutes), minutes: n(s.timeSaved.minutes) }))}`);
  out.push(`  ${style.dim(t.t("stats.estimateNote"))}`);
  out.push(`  ${style.dim(t.t("stats.autoMergeNote"))}`);

  head(t.t("stats.section.quality"));
  const q = s.quality;
  if (q.reviews === 0) out.push(`  ${t.t("stats.quality.empty")}`);
  else {
    const cols = [t.t("stats.quality.col.reviews"), t.t("stats.quality.failedLens"), t.t("stats.quality.unreadFiles"), t.t("stats.quality.verifierNotRun"), t.t("stats.quality.verifierDropped"), t.t("stats.quality.droppedNoEvidence"), t.t("stats.quality.droppedUnread")];
    const line = (x: QualityCounts) => [n(x.reviews), `${n(x.failedLens)} (${shareText(t.locale, x.share.failedLens)})`, `${n(x.unreadFiles)} (${shareText(t.locale, x.share.unreadFiles)})`, `${n(x.verifierNotRun)} (${shareText(t.locale, x.share.verifierNotRun)})`, n(x.verifierDropped), n(x.droppedNoEvidence), n(x.droppedUnread)];
    // A compact table: one row for the period, then one per repository, then one per day.
    const table = (first: string, rows: [string, string[]][]) => {
      const heads = [first, ...cols];
      const body = rows.map(([k, v]) => [k, ...v]);
      const w = heads.map((h, i) => Math.max(h.length, ...body.map((r) => r[i]!.length)));
      const fmt = (r: string[]) => `  ${r.map((x, i) => (i ? x.padStart(w[i]!) : x.padEnd(w[i]!))).join("  ")}`;
      out.push(style.dim(fmt(heads)), ...body.map(fmt));
    };
    table(t.t("stats.section.quality"), [[periodText(t, s.days), line(q)]]);
    if (!s.repo && q.byRepo.length) {
      out.push("");
      table(t.t("stats.quality.col.repo"), q.byRepo.map((r) => [r.repo, line(r)]));
    }
    out.push("");
    table(t.t("stats.col.day"), q.daily.map((d) => [d.day, line(d)]));
  }
  out.push(`  ${style.dim(t.t("stats.quality.note"))}`);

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
