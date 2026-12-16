#!/usr/bin/env bun
// Every locale must have exactly the English keys, the same {placeholders}, and no empty strings.
// Plural keys: "<key>.other" is required everywhere; "<key>.one" only where the language uses it.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { EFFORT_LEVELS } from "../packages/core/src/seat-choices.ts";
import { WORK_ORDERS } from "../packages/core/src/order.ts";
import { STEP_STATUS } from "../packages/core/src/task.ts";
import { SEVERITIES } from "../packages/core/src/model.ts";
import { SEVERITY_STYLES } from "../packages/core/src/labels.ts";
import { REQUEST_SELF } from "../packages/core/src/review-request.ts";

const dir = join(import.meta.dir, "..", "packages", "i18n", "locales");
const load = (f: string): Record<string, string> => {
  const text = readFileSync(join(dir, f), "utf8");
  const seen = new Set<string>();
  for (const m of text.matchAll(/^\s*"([^"]+)"\s*:/gm)) {
    if (seen.has(m[1]!)) throw new Error(`${f}: duplicate key ${m[1]}`);
    seen.add(m[1]!);
  }
  return JSON.parse(text);
};
const placeholders = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort().join(",");
const base = (k: string) => k.replace(/\.(zero|one|two|few|many|other)$/, "");

const en = load("en.json");
const errors: string[] = [];
const enBases = new Set(Object.keys(en).map(base));

// The Team page labels every effort word a harness takes: a level without a label would show up in English.
for (const level of EFFORT_LEVELS) {
  const key = `web.team.effortValue.${level}`;
  if (!en[key]?.trim()) errors.push(`en.json: no label for the effort level ${level} (${key})`);
}

// The Settings page labels every work order: one without a label would show up in English.
for (const order of WORK_ORDERS) {
  const key = `web.settings.order.${order}`;
  if (!en[key]?.trim()) errors.push(`en.json: no label for the work order ${order} (${key})`);
}

// Labels the dashboard and the posts build from a value (a status, a reason, a lens): each value needs its key, or the
// reader sees the key. The values come from the source that defines them.
const read = (rel: string) => readFileSync(join(import.meta.dir, "..", rel), "utf8");
const union = (rel: string, type: string): string[] => {
  const m = new RegExp(`export type ${type} =([^;]*);`, "s").exec(read(rel));
  return m ? [...m[1]!.matchAll(/\|\s*"([a-z-]+)"/g)].map((x) => x[1]!) : [];
};
const families: [string, string[]][] = [
  ["skip.", union("packages/core/src/eligibility.ts", "SkipReason")],
  ["web.queue.why.", union("packages/core/src/eligibility.ts", "SkipReason").filter((r) => r !== "hands-off" && r !== "own")],
  ["web.status.", union("packages/engine/src/state.ts", "ReviewStatus")],
  ["reason.", union("packages/core/src/verdict.ts", "VerdictReason")],
  ["trust.reason.", union("packages/core/src/trust.ts", "TrustReason")],
  ["web.tasks.step.", [...STEP_STATUS]],
  ["severity.", [...SEVERITIES]],
  ["web.labels.style.", [...SEVERITY_STYLES]],
  ["web.requestSelf.", [...REQUEST_SELF]],
  ["lens.", ["correctness", "contracts", "security", "architecture", "tests", "ui", "docs"]],
];
for (const [prefix, values] of families) {
  if (values.length === 0) errors.push(`check-l10n: found no values for ${prefix}* (did its source change?)`);
  for (const v of values) if (!en[`${prefix}${v}`]?.trim()) errors.push(`en.json: no text for ${prefix}${v}`);
}

// A value left identical to the English one is usually a string nobody translated. The words below are the real
// exceptions: product and git terms, names of modes written as in the config file, or words the language shares.
const SAME_AS_ENGLISH = new Set([
  "check.error", "desktop.inbox", "doctor.col.harness", "doctor.col.login", "doctor.harnesses", "doctor.system", "doctor.title",
  "inbox.col.pr", "lens.tests", "local.commits.one", "local.commits.other", "post.footer", "pr.title", "run.span.min", "service.logs",
  "stats.chart.count", "stats.chart.reviews", "stats.quality.col.repo", "stats.quality.col.reviews", "stats.col.resolved", "stats.col.reviews", "stats.dur.col.median", "stats.duration.hours",
  "stats.duration.minutes", "stats.formulaLine", "stats.repo", "stats.section.reviews", "task.pr.plan", "web.account.code", "web.account.gl.fName",
  "web.account.tokenLabel", "web.criteria.bots", "web.labels.style.crewreview", "web.labels.style.conventional", "web.mode.auto", "web.mode.inbox", "web.mode.off", "web.nav.inbox",
  "web.nav.pulls", "web.nav.repos", "web.nav.reviews", "web.nav.team", "web.profile.gate", "web.profile.standard", "web.pulls.status.strip",
  "web.repos.autoMerge", "web.repos.autoMerge.merge", "web.repos.autoMerge.rebase", "web.repos.autoMerge.squash", "web.settings.git",
  "web.settings.limits", "web.skills.title", "web.tasks.mode.auto", "web.tasks.plan", "web.tasks.repo", "web.tasks.skills",
  "web.team.effortValue.minimal", "web.team.effortValue.ultra", "web.team.harness", "web.team.optional", "web.pulls.stack.position",
  "local.summary", "repo.col.id", "inbox.col.id", "status.ok", "run.span.s", "stats.dur.seconds",
]);
const letters = (s: string) => s.replace(/\{\w+\}/g, "").replace(/[^A-Za-z]/g, "");

for (const file of readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "en.json")) {
  const cat = load(file);
  const keys = new Set(Object.keys(cat));
  for (const k of Object.keys(en)) {
    const plural = k !== base(k);
    if (plural && !k.endsWith(".other")) continue; // .one etc. are per language
    if (!keys.has(k)) errors.push(`${file}: missing ${k}`);
  }
  for (const k of keys) {
    if (!enBases.has(base(k))) errors.push(`${file}: unknown key ${k}`);
    const value = cat[k]!;
    if (value.trim() === "") errors.push(`${file}: empty ${k}`);
    const ref = en[k] ?? en[`${base(k)}.other`];
    if (ref !== undefined && value === ref && letters(ref).length >= 4 && !SAME_AS_ENGLISH.has(k) && !SAME_AS_ENGLISH.has(base(k))) {
      errors.push(`${file}: ${k} is the English text; translate it, or add the key to SAME_AS_ENGLISH if it is a term that stays`);
    }
    if (ref !== undefined && placeholders(ref) !== placeholders(value)) {
      errors.push(`${file}: placeholders of ${k} differ ({${placeholders(value)}} vs {${placeholders(ref)}})`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  process.exit(1);
}
console.log(`translations ok (${Object.keys(en).length} keys)`);
