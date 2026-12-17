import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { UNPROVEN_ID, ALL_LENSES, CI_REQUIREMENTS, CONFLICT_POLICIES, GOAL_PRESETS, PLAN_KEYS, REQUEST_SELF, REVIEW_PROFILES, SEVERITIES, SEVERITY_STYLES, iconProblem, labelProblem, REVIEW_TRIGGERS, TEAM_ROLES, WORK_ORDERS, type TeamDraft } from "@crewreview/core";
import { parseConfig, parseDuration, type Config } from "./config.ts";

/** The settings the dashboard can change, by their path in config.toml, and what kind of value each holds. */
export const EDITABLE = {
  "schedule.interval": "duration",
  "schedule.offHoursInterval": "duration",
  "schedule.peakHours": "hours",
  "schedule.maxReviewsPerCycle": "count",
  "schedule.parallelReviews": "count",
  "schedule.keepAwake": "flag",
  "schedule.order": "order",
  "limits.maxConcurrentAgents": "count?",
  "limits.agentTimeout": "duration",
  "limits.stallTimeout": "duration",
  "limits.fullTimeout": "duration",
  "limits.maxDiffLines": "count",
  "limits.dailyRuns": "count?",
  "review.settle": "duration",
  "review.ciMaxWait": "duration",
  "review.maxFailures": "count",
  "review.ci": "ci",
  "review.conflicts": "conflicts",
  "review.trigger": "trigger",
  "review.askLabel": "label",
  "review.profile": "profile",
  "review.severityStyle": "style",
  "review.requestSelf": "requestSelf",
  "review.policy.allowApprove": "flag",
  "review.goals.preset": "preset?",
  "review.goals.cost": "step?",
  "review.goals.quality": "step?",
  "review.goals.speed": "step?",
  "review.lenses": "lenses",
  "review.verifier": "flag",
  "review.verifierRaise": "flag",
  "review.verifyScope": "scope?",
  "review.deltaFirst": "flag?",
  "review.context": "context",
  "review.maxNits": "limit",
  "review.maxMinors": "limit",
  "review.askUnconfirmed": "flag",
  "review.policy.requireTrusted": "flag",
  "review.policy.requireVerifier": "flag",
  "review.policy.approveMaxChangedLines": "count",
  "attend.validateTimeout": "duration",
  "task.maxTurns": "count",
  "task.maxReviewRounds": "limit",
  "updates.auto": "flag",
  "review.threads.total": "limit?",
  "review.threads.major": "limit?",
  "review.threads.minor": "limit?",
  "attend.quiet": "duration",
  "attend.stackPatience": "duration",
  "attend.maxPerCycle": "count",
  "harness.default": "name",
  "harness.verifier": "name?",
  "harness.unproven": "names",
  "updates.check": "flag",
  "stats.minutesPerReview": "minutes",
  "stats.minutesPerReply": "minutes",
  "stats.minutesPerFix": "minutes",
  "stats.minutesPerConflict": "minutes",
  "git.name": "text?",
  "git.email": "text?",
  "git.signingKey": "text?",
  "git.gpgFormat": "format?",
  "git.sign": "flag?",
  "git.gpgProgram": "text?",
} as const;

export type EditableKey = keyof typeof EDITABLE;

/** `review.labels.severity.blocker.icon`: one icon or name in "How comments look", by severity or category (lens id). */
const LABEL_KEY = /^review\.labels\.(severity|category)\.([A-Za-z0-9][A-Za-z0-9_-]{0,63})\.(icon|label)$/;

/** What kind of value a setting holds, for the fixed ones and for the label entries. */
export function kindOf(key: string): string | undefined {
  if (key in EDITABLE) return EDITABLE[key as EditableKey];
  const m = LABEL_KEY.exec(key);
  if (!m) return undefined;
  if (m[1] === "severity" && !(SEVERITIES as readonly string[]).includes(m[2]!)) return undefined;
  return m[3] === "icon" ? "icon?" : "labelText?";
}

/** A number typed or sent: empty or blank text is no number (it would read as 0), not a value to save. */
function whole(key: string, value: unknown): number {
  if (typeof value === "number") return value;
  const text = String(value).trim();
  if (text === "") throw new Error(`${key} needs a value`);
  return Number(text);
}

/** A value as the dashboard sends it, as TOML text; undefined removes the key (back to the default). */
export function tomlFor(key: string, value: unknown): string | undefined {
  const kind = kindOf(key);
  if (!kind) throw new Error(`can't edit ${key}`);
  // Every knob the goals set can go back to what the goals say: removing its line is how.
  if (value === null && (PLAN_KEYS as readonly string[]).includes(key)) return undefined;
  if (value === null || (typeof value === "string" && value.trim() === "")) {
    if (kind.endsWith("?")) return undefined;
    throw new Error(`${key} needs a value`);
  }
  switch (kind.replace("?", "")) {
    case "duration": {
      const text = String(value).trim();
      parseDuration(text);
      return JSON.stringify(text);
    }
    case "count": {
      const n = whole(key, value);
      if (!Number.isInteger(n) || n < 1) throw new Error(`${key}: a whole number from 1`);
      return String(n);
    }
    case "minutes": {
      const n = whole(key, value);
      if (!Number.isInteger(n) || n < 0 || n > 600) throw new Error(`${key}: whole minutes from 0 to 600`);
      return String(n);
    }
    case "flag":
      if (typeof value !== "boolean") throw new Error(`${key}: on or off`);
      return String(value);
    case "order":
      if (!WORK_ORDERS.includes(value as never)) throw new Error(`${key}: one of ${WORK_ORDERS.join(", ")}`);
      return JSON.stringify(value);
    case "ci":
    case "conflicts":
    case "trigger": {
      const choices: readonly string[] = kind === "ci" ? CI_REQUIREMENTS : kind === "conflicts" ? CONFLICT_POLICIES : REVIEW_TRIGGERS;
      if (!choices.includes(String(value))) throw new Error(`${key}: one of ${choices.join(", ")}`);
      return JSON.stringify(value);
    }
    case "label": {
      const text = String(value).trim();
      if (!text || text.length > 100 || /[\r\n,]/.test(text)) throw new Error(`${key}: a label, up to 100 characters, with no commas`);
      return JSON.stringify(text);
    }
    case "preset":
      if (!GOAL_PRESETS.includes(value as never)) throw new Error(`${key}: one of ${GOAL_PRESETS.join(", ")}`);
      return JSON.stringify(value);
    case "step": {
      const n = whole(key, value);
      if (!Number.isInteger(n) || n < 0 || n > 4) throw new Error(`${key}: a whole number from 0 to 4`);
      return String(n);
    }
    case "limit": {
      const n = whole(key, value);
      if (!Number.isInteger(n) || n < 0) throw new Error(`${key}: a whole number from 0`);
      return String(n);
    }
    case "scope":
    case "context": {
      const choices = kind.startsWith("scope") ? ["all", "serious"] : ["full", "compact"];
      if (!choices.includes(String(value))) throw new Error(`${key}: one of ${choices.join(", ")}`);
      return JSON.stringify(value);
    }
    case "names": {
      // Agent ids: an empty list is allowed (nobody runs unproven).
      if (!Array.isArray(value) || !value.every((x) => typeof x === "string" && UNPROVEN_ID.test(x))) throw new Error(`${key}: a list of agent ids`);
      return `[${[...new Set(value as string[])].map((x) => JSON.stringify(x)).join(", ")}]`;
    }
    case "lenses": {
      // The built-in ids and a repository's own lens ids: lowercase words.
      if (!Array.isArray(value) || value.length === 0 || !value.every((x) => typeof x === "string" && /^[a-z0-9][a-z0-9-]*$/.test(x))) {
        throw new Error(`${key}: a list of lens ids such as ${ALL_LENSES.slice(0, 3).join(", ")}`);
      }
      return `[${value.map((x) => JSON.stringify(x)).join(", ")}]`;
    }
    case "icon": {
      const text = String(value).trim();
      const problem = iconProblem(text);
      if (problem) throw new Error(`${key}: ${problem}`);
      return JSON.stringify(text);
    }
    case "labelText": {
      const text = String(value).trim();
      const problem = labelProblem(text);
      if (problem) throw new Error(`${key}: ${problem}`);
      return JSON.stringify(text);
    }
    case "style":
      if (!SEVERITY_STYLES.includes(value as never)) throw new Error(`${key}: one of ${SEVERITY_STYLES.join(", ")}`);
      return JSON.stringify(value);
    case "requestSelf":
      if (!REQUEST_SELF.includes(value as never)) throw new Error(`${key}: one of ${REQUEST_SELF.join(", ")}`);
      return JSON.stringify(value);
    case "profile":
      if (!REVIEW_PROFILES.includes(value as never)) throw new Error(`${key}: one of ${REVIEW_PROFILES.join(", ")}`);
      return JSON.stringify(value);
    case "format":
      if (!["openpgp", "ssh", "x509"].includes(String(value))) throw new Error(`${key}: openpgp, ssh or x509`);
      return JSON.stringify(String(value));
    case "hours":
    case "name":
    case "text":
      return JSON.stringify(String(value).trim());
  }
  throw new Error(`can't edit ${key}`);
}

const HEADER = /^\s*\[([^\]]+)\]\s*(#.*)?$/;


const keyLine = (name: string) => new RegExp(`^\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*=`);

/**
 * Set or remove one key in TOML text, touching only its line: comments, order and everything else stay as written.
 * `a.b.c` is key `c` in table `[a.b]`; a missing table is added at the end.
 */
export function patchToml(text: string, key: string, value: string | undefined): string {
  const parts = key.split(".");
  const name = parts.pop()!;
  const table = parts.join(".");
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  // The table's lines: from its header to the next header.
  let start = -1;
  let end = lines.length;
  for (let i = 0; i < lines.length; i++) {
    const h = HEADER.exec(lines[i]!)?.[1]?.trim();
    if (h === undefined) continue;
    if (start !== -1) {
      end = i;
      break;
    }
    if (h === table) start = i;
  }
  if (start === -1) {
    if (value === undefined) return text;
    const block = [`[${table}]`, `${name} = ${value}`];
    return [...lines, ...(lines.length && lines.at(-1) !== "" ? [""] : []), ...block].join("\n") + "\n";
  }
  const at = lines.slice(start + 1, end).findIndex((l) => keyLine(name).test(l));
  if (at === -1) {
    if (value === undefined) return text;
    // After the table's last key, before its trailing blank lines.
    let insert = end;
    while (insert > start + 1 && lines[insert - 1]!.trim() === "") insert--;
    lines.splice(insert, 0, `${name} = ${value}`);
  } else if (value === undefined) {
    lines.splice(start + 1 + at, 1);
  } else {
    const line = lines[start + 1 + at]!;
    const comment = /\s+#[^"']*$/.exec(line.slice(line.indexOf("=") + 1))?.[0] ?? "";
    lines[start + 1 + at] = `${line.slice(0, line.indexOf("=") + 1)} ${value}${comment}`;
  }
  return lines.join("\n") + "\n";
}

/** Put on a config file the dashboard creates, so nobody wonders who wrote it. */
const SETTINGS_HEADER = "# Crewreview settings. The dashboard changes single lines here; edit by hand as you like.";

/** [seats] and [roles] as config.toml writes them: one line per seat, one per job. */
export function teamToml(team: TeamDraft): string {
  const text = (v: string) => JSON.stringify(v);
  const blocks: string[] = [];
  const seats = Object.entries(team.seats);
  if (seats.length) {
    blocks.push(
      [
        "[seats]",
        ...seats.map(([id, s]) => {
          const fields = [`harness = ${text(s.harness)}`];
          if (s.model) fields.push(`model = ${text(s.model)}`);
          if (s.effort) fields.push(`effort = ${text(s.effort)}`);
          if (s.dailyRuns) fields.push(`dailyRuns = ${s.dailyRuns}`);
          return `${id} = { ${fields.join(", ")} }`;
        }),
      ].join("\n"),
    );
  }
  const roles = TEAM_ROLES.filter((role) => team.roles[role]);
  if (roles.length) {
    blocks.push(
      [
        "[roles]",
        ...roles.map((role) => {
          const job = team.roles[role]!;
          return `${role} = { seats = [${job.seats.map(text).join(", ")}], balance = ${text(job.balance)} }`;
        }),
      ].join("\n"),
    );
  }
  return blocks.join("\n\n");
}

const isHeader = (line: string) => HEADER.test(line);

/**
 * Replace the whole [seats] and [roles] tables, in the place the first of them had, and leave every other line (and
 * comment) as written. An empty team removes both tables: every job goes back to the default harness and its fallbacks.
 */
export function patchTeamTables(input: string, team: TeamDraft): string {
  const block = teamToml(team);
  const lines = input === "" ? [] : input.replace(/\n$/, "").split("\n");
  const table = (i: number) => (isHeader(lines[i]!) ? /^\s*\[([^\]]+)\]/.exec(lines[i]!)?.[1]?.trim() : undefined);
  const ranges: { start: number; end: number }[] = [];
  for (let i = 0; i < lines.length; i++) {
    const name = table(i);
    if (name !== "seats" && name !== "roles") continue;
    let end = i + 1;
    while (end < lines.length && !isHeader(lines[end]!)) end++;
    ranges.push({ start: i, end });
  }
  const insertAt = ranges[0]?.start ?? lines.length;
  for (const r of [...ranges].reverse()) lines.splice(r.start, r.end - r.start);
  if (block) {
    const chunk = block.split("\n");
    const before = insertAt > 0 && lines[insertAt - 1] !== "" ? [""] : [];
    const next = lines[insertAt];
    const after = next !== undefined && next !== "" ? [""] : [];
    lines.splice(insertAt, 0, ...before, ...chunk, ...after);
  }
  return lines.length ? `${lines.join("\n")}\n` : "";
}

/**
 * Change the team in config.toml and return the config it makes. The result is parsed again and must hold exactly the
 * seats and jobs asked for, or nothing is written (say, the tables are written some way this can't edit).
 */
export async function editTeam(path: string, team: TeamDraft): Promise<{ config: Config; team: TeamDraft } | { error: string; field?: string }> {
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { error: (e as Error).message };
  }
  const next = patchTeamTables(text, team);
  let raw: unknown;
  let config: Config;
  try {
    raw = Bun.TOML.parse(next);
    config = parseConfig(raw, path);
  } catch (e) {
    return { error: (e as Error).message };
  }
  const got = (raw ?? {}) as { seats?: unknown; roles?: unknown };
  if (!Bun.deepEquals(got.seats ?? {}, team.seats) || !Bun.deepEquals(got.roles ?? {}, team.roles)) {
    return { error: `couldn't change the team in ${path}: it's written in a way this page can't edit` };
  }
  const out = next.startsWith("#") ? next : `${SETTINGS_HEADER}\n\n${next}`;
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, out);
  await rename(tmp, path);
  return { config, team };
}

const get = (o: unknown, path: string) => path.split(".").reduce<unknown>((x, k) => (x && typeof x === "object" ? (x as Record<string, unknown>)[k] : undefined), o);

/** Remove `[review.labels.…]` tables that hold no key, so resetting an entry leaves no empty header behind. */
export function dropEmptyLabelTables(text: string): string {
  const lines = text.split("\n");
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const h = HEADER.exec(lines[i]!)?.[1]?.trim();
    if (h?.startsWith("review.labels.")) {
      let j = i + 1;
      while (j < lines.length && lines[j]!.trim() === "") j++;
      if (j >= lines.length || isHeader(lines[j]!)) {
        // Its blank lines go with it.
        i = j - 1;
        continue;
      }
    }
    out.push(lines[i]!);
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * Change settings in config.toml and return the config they make. Every key must be editable; the result is parsed
 * again and must hold exactly the asked values, or nothing is written (say, a key defined some way this can't edit).
 */
export async function editConfig(path: string, patch: Record<string, unknown>): Promise<{ config: Config } | { error: string; key?: string }> {
  let text = "";
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== "ENOENT") return { error: (e as Error).message };
  }
  const wanted: Record<string, string | undefined> = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!kindOf(key)) return { error: `not a setting the dashboard can change: ${key}`, key };
    try {
      wanted[key] = tomlFor(key, value);
      text = patchToml(text, key, wanted[key]);
    } catch (e) {
      return { error: (e as Error).message, key };
    }
  }
  // A label table left with no key (everything in it went back to the default) is dropped.
  text = dropEmptyLabelTables(text);
  let raw: unknown;
  let config: Config;
  try {
    raw = Bun.TOML.parse(text);
    config = parseConfig(raw, path);
  } catch (e) {
    return { error: (e as Error).message };
  }
  for (const [key, toml] of Object.entries(wanted)) {
    const now = get(raw, key);
    const expected = toml === undefined ? undefined : (Bun.TOML.parse(`v = ${toml}`) as { v: unknown }).v;
    if (JSON.stringify(now) !== JSON.stringify(expected)) return { error: `couldn't change ${key} in ${path}: edit it by hand`, key };
  }
  if (!text.startsWith("#")) text = `${SETTINGS_HEADER}\n\n${text}`;
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  await writeFile(tmp, text);
  await rename(tmp, path);
  return { config };
}
