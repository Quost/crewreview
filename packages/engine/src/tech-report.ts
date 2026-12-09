import { open, readFile, stat } from "node:fs/promises";
import { arch, homedir, platform } from "node:os";
import { join } from "node:path";
import { buildTechReport, ciRoundsInARow, newNonce, renderTechReport, type AttendInput, type FailureMarkers, type HarnessInput, type ItemInput, type ReviewInput, type RunInput, type TechReport } from "@crewreview/core";
import { runProcess, type Harness } from "@crewreview/harness";
import { createTranslator, LOCALES } from "@crewreview/i18n";
import type { ConformanceStore } from "./conformance-store.ts";
import type { Config } from "./config.ts";
import { signInOf } from "./harnesses.ts";
import type { AppDirs } from "./paths.ts";
import { QuotaBook } from "./quota.ts";
import type { LinkedRepo } from "./repos.ts";
import type { ReviewReport } from "./review.ts";
import { readApiInfo } from "./api.ts";
import { readStats } from "./stats.ts";
import type { Store } from "./state.ts";

export interface TechReportDeps {
  dirs: AppDirs;
  config: Config;
  version: string;
  store: Store;
  conformance: ConformanceStore;
  registry: Map<string, Harness>;
  repos: readonly LinkedRepo[];
}

export interface TechReportOptions {
  /** How many days back (default 7). */
  days?: number;
  /** Only this linked repository's id. */
  repo?: string;
  now?: number;
  /** Read the daemon's log from here instead of the state folder. */
  logFile?: string;
}

export interface TechReportResult {
  markdown: string;
  report: TechReport;
  /** A file name for it, like crewreview-report-20261208-1530.md. */
  fileName: string;
}

export const DEFAULT_REPORT_DAYS = 7;
export const MAX_REPORT_DAYS = 90;
/** Review reports (report.json) read for per-agent durations: the newest ones in the window. */
const MAX_REPORTS_READ = 200;
/** How much of the end of daemon.log is read; the report keeps its last 300 lines. */
const LOG_BYTES = 256 * 1024;

export function reportDays(value: number | undefined): number {
  return Number.isFinite(value) && value! >= 1 ? Math.min(MAX_REPORT_DAYS, Math.floor(value!)) : DEFAULT_REPORT_DAYS;
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** How a stall and a timeout read in each language, to tell them from the text a failed run left in the store. */
export function failureMarkers(): FailureMarkers {
  const SLOT = "\u0001";
  const pattern = (text: string) => new RegExp(`^${text.split(SLOT).map(escapeRe).join(".+?")}$`);
  const stalled: RegExp[] = [];
  const timeout: RegExp[] = [];
  for (const l of LOCALES) {
    const t = createTranslator(l);
    stalled.push(pattern(t.t("run.stalled", { span: SLOT })));
    timeout.push(pattern(t.t("run.timedOut", { span: SLOT })));
  }
  return { stalled, timeout };
}

/** The end of a file, from the first whole line. Missing or unreadable: nothing. */
export async function readTail(file: string, bytes = LOG_BYTES): Promise<string> {
  try {
    const size = (await stat(file)).size;
    const fh = await open(file, "r");
    try {
      const start = Math.max(0, size - bytes);
      const buf = Buffer.alloc(size - start);
      await fh.read(buf, 0, buf.length, start);
      const text = buf.toString("utf8");
      return start > 0 ? text.slice(text.indexOf("\n") + 1) : text;
    } finally {
      await fh.close();
    }
  } catch {
    return "";
  }
}

async function gitVersion(): Promise<string | undefined> {
  try {
    const r = await runProcess({ argv: ["git", "--version"], cwd: process.cwd(), env: process.env as Record<string, string>, timeoutMs: 10_000 });
    return r.exitCode === 0 ? r.stdout.trim().replace(/^git version /, "") : undefined;
  } catch {
    return undefined;
  }
}

async function harnessesOf(d: TechReportDeps): Promise<HarnessInput[]> {
  const quota = QuotaBook.in(d.dirs.state);
  const out: HarnessInput[] = [];
  for (const h of d.registry.values()) {
    const det = await h.detect().catch(() => ({ installed: false, version: undefined }));
    const conf = det.installed ? await d.conformance.get(h.id, det.version) : undefined;
    const signIn = det.installed ? await signInOf(h) : undefined;
    const until = quota.pausedUntil(h.id);
    out.push({
      id: h.id,
      name: h.name,
      installed: det.installed,
      version: det.version,
      readOnly: h.capabilities.readOnly,
      canWrite: h.capabilities.write,
      ...(signIn ? { signedIn: signIn.state } : {}),
      ...(until ? { pausedUntil: new Date(until).toISOString() } : {}),
      ...(conf ? { conformance: { at: conf.at, structured: conf.structured, readOnly: conf.readOnly, writeScope: conf.writeScope, ...(conf.failure ? { failure: conf.failure } : {}) } } : {}),
    });
  }
  return out;
}

/** Durations and failures of each lens and verifier, from the review reports of the window (never their findings). */
async function runsOf(rows: readonly { jobDir: string | null }[]): Promise<RunInput[]> {
  const out: RunInput[] = [];
  for (const row of rows.filter((r) => r.jobDir).slice(0, MAX_REPORTS_READ)) {
    try {
      const rep = JSON.parse(await readFile(join(row.jobDir!, "report.json"), "utf8")) as Pick<ReviewReport, "lenses" | "verifier">;
      const text = (v: unknown, fallback = "?") => (typeof v === "string" && v !== "" ? v : fallback);
      const ms = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
      for (const l of Array.isArray(rep.lenses) ? rep.lenses : []) {
        if (l.status === "skipped") continue;
        out.push({ role: `lens:${text(l.lens)}`, harness: text(l.harness), ...(l.seat ? { seat: text(l.seat) } : {}), status: l.status === "ok" ? "ok" : "failed", durationMs: ms(l.durationMs), ...(l.error ? { error: text(l.error, "crash") } : {}) });
      }
      const v = rep.verifier;
      if (v?.ran && typeof v.durationMs === "number") out.push({ role: "verifier", harness: text(v.harness), ...(v.seat ? { seat: text(v.seat) } : {}), status: v.ok === false ? "failed" : "ok", durationMs: ms(v.durationMs), ...(v.error ? { error: text(v.error, "crash") } : {}) });
    } catch {
      // A report that was cleaned up or never written: its row still counts, its agents can't.
    }
  }
  return out;
}

/** Map the rows, leaving out one that can't be read (a corrupt value in the store) instead of failing the report. */
function mapRows<T, U>(rows: readonly T[], f: (row: T) => U): U[] {
  const out: U[] = [];
  for (const row of rows) {
    try {
      out.push(f(row));
    } catch {
      // One bad row is not worth the whole report.
    }
  }
  return out;
}

export function harnessOfPayload(payload: string | null): string | undefined {
  try {
    const h = (JSON.parse(payload ?? "null") as { harness?: unknown } | null)?.harness;
    return typeof h === "string" ? h : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Gather what the technical report needs from the store, the state folder and the configuration, and write it as one
 * Markdown document. Reads only; nothing leaves the machine. All cleaning of the text is done by `buildTechReport`.
 */
export async function createTechReport(d: TechReportDeps, o: TechReportOptions = {}): Promise<TechReportResult> {
  const now = o.now ?? Date.now();
  const days = reportDays(o.days);
  const since = now - days * 86_400_000;
  const repo = o.repo;

  const reviewRows = d.store.reviewsSince(since, repo);
  const attendRows = d.store.attendsSince(since, repo);
  const reviews: ReviewInput[] = mapRows(reviewRows, (r) => ({ repo: r.repo, number: r.number, status: r.status, error: r.error, note: r.note, createdAt: r.createdAt, updatedAt: r.updatedAt }));
  const attends: AttendInput[] = mapRows(attendRows, (a) => ({ repo: a.repo, number: a.number, status: a.status, error: a.error, note: a.note, createdAt: a.createdAt, updatedAt: a.updatedAt, harness: harnessOfPayload(a.payload) }));
  const items: ItemInput[] = mapRows(d.store.openItemsSince(since, repo), (i) => ({ repo: i.repo, number: i.number, key: i.key, status: i.status, attempts: i.attempts, updatedAt: i.updatedAt, ...(i.reason ? { reason: i.reason } : {}) }));

  // A red CI that kept coming back until the cap stopped the fixes: the rounds since CI was last green.
  const caps: { repo: string; number: number; rounds: number; max: number }[] = [];
  const seen = new Set<string>();
  for (const a of attendRows) {
    const k = `${a.repo}#${a.number}`;
    if (seen.has(k)) continue;
    seen.add(k);
    const max = d.repos.find((r) => r.id === a.repo)?.attend.maxCiRounds;
    if (max === undefined || max < 1) continue;
    const rounds = ciRoundsInARow(d.store.ciRounds(a.repo, a.number), d.store.ciGreenAt(a.repo, a.number));
    if (rounds >= max) caps.push({ repo: a.repo, number: a.number, rounds, max });
  }

  const logFile = o.logFile ?? join(d.dirs.state, "daemon.log");
  const nonce = newNonce();
  const report = buildTechReport({
    now,
    days,
    ...(repo ? { repo } : {}),
    nonce,
    hide: [[d.dirs.state, "<state>"], [d.dirs.config, "<config>"], [d.dirs.data, "<data>"], [d.dirs.cache, "<cache>"], [homedir(), "~"]],
    environment: {
      version: d.version,
      platform: platform(),
      arch: arch(),
      bun: typeof Bun !== "undefined" ? Bun.version : undefined,
      git: await gitVersion(),
      locale: d.config.language ?? Intl.DateTimeFormat().resolvedOptions().locale,
      service: (await readApiInfo(d.dirs.state))?.version,
    },
    harnesses: await harnessesOf(d),
    config: d.config,
    repos: d.repos.filter((r) => repo === undefined || r.id === repo).map(({ ref: _ref, ...entry }) => entry),
    reviews,
    attends,
    runs: await runsOf(reviewRows),
    endToEnd: readStats(d.store, d.config, { days, ...(repo ? { repo } : {}), now }).durations,
    items,
    ciCaps: caps,
    autoMergeRefused: d.store.autoMergeRefusals(repo),
    log: await readTail(logFile),
    markers: failureMarkers(),
  });
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\..*$/, "").replace("T", "-").slice(0, 13);
  return { markdown: renderTechReport(report, nonce), report, fileName: `crewreview-report-${stamp}.md` };
}
