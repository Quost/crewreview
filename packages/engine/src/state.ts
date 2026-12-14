import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { statsPayload, type FeedbackRow, type FeedbackValue, type StackLink, type StatsAttend, type StatsHead, type StatsItem, type StatsReview } from "@crewreview/core";

/** `posting`: an approval took it and is posting it right now. */
export type ReviewStatus = "running" | "pending" | "posting" | "posted" | "discarded" | "failed" | "skipped" | "stale" | "cancelled";

export interface ReviewRow {
  id: number;
  repo: string;
  number: number;
  title: string;
  url: string;
  headSha: string;
  status: ReviewStatus;
  event: string | null;
  findings: number;
  jobDir: string | null;
  error: string | null;
  postedUrl: string | null;
  /** Fingerprint of the change (see patchFingerprint), to spot pushes that only merged the base. */
  signature: string | null;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS heads (
  repo TEXT NOT NULL, number INTEGER NOT NULL, sha TEXT NOT NULL, first_seen INTEGER NOT NULL,
  PRIMARY KEY (repo, number, sha)
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
  head_sha TEXT NOT NULL, status TEXT NOT NULL, event TEXT, findings INTEGER NOT NULL DEFAULT 0,
  job_dir TEXT, error TEXT, posted_url TEXT, signature TEXT, note TEXT,
  created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS reviews_pr ON reviews (repo, number, head_sha);
CREATE INDEX IF NOT EXISTS reviews_status ON reviews (status);
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attends (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
  head_sha TEXT NOT NULL, status TEXT NOT NULL, job_dir TEXT, worktree TEXT, commit_sha TEXT, payload TEXT,
  error TEXT, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS attends_pr ON attends (repo, number);
CREATE INDEX IF NOT EXISTS reviews_updated ON reviews (updated_at);
CREATE INDEX IF NOT EXISTS attends_updated ON attends (updated_at);
CREATE INDEX IF NOT EXISTS heads_first_seen ON heads (first_seen);
CREATE TABLE IF NOT EXISTS attend_items (
  repo TEXT NOT NULL, number INTEGER NOT NULL, key TEXT NOT NULL, status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL, reason TEXT, PRIMARY KEY (repo, number, key)
);
CREATE INDEX IF NOT EXISTS attend_items_updated ON attend_items (updated_at);
CREATE TABLE IF NOT EXISTS stack_links (
  repo TEXT NOT NULL, number INTEGER NOT NULL, parent INTEGER NOT NULL, parent_ref TEXT NOT NULL, parent_sha TEXT NOT NULL,
  updated_at INTEGER NOT NULL, PRIMARY KEY (repo, number)
);
`;

export type AttendStatus = "running" | "pending" | "posting" | "done" | "discarded" | "failed" | "stale" | "cancelled";
/** handled: answered or fixed. needs-human: left for you. ignored: author can't steer the agent. gave-up: too many failures. */
export type ItemStatus = "handled" | "needs-human" | "ignored" | "gave-up" | "trying";

export interface AttendRow {
  id: number;
  repo: string;
  number: number;
  title: string;
  url: string;
  headSha: string;
  status: AttendStatus;
  jobDir: string | null;
  worktree: string | null;
  commitSha: string | null;
  payload: string | null;
  error: string | null;
  note: string | null;
  createdAt: number;
  updatedAt: number;
}

const ATTEND_COLS = `id, repo, number, title, url, head_sha AS headSha, status, job_dir AS jobDir, worktree, commit_sha AS commitSha,
  payload, error, note, created_at AS createdAt, updated_at AS updatedAt`;

const COLS = `id, repo, number, title, url, head_sha AS headSha, status, event, findings, job_dir AS jobDir, error,
  posted_url AS postedUrl, signature, note, created_at AS createdAt, updated_at AS updatedAt`;

/**
 * An update that says the agent work is over: the job folder is saved once the agents are done, or the run reached a
 * status past `running` and `posting` (failed, skipped, cancelled, pending, ...). Later updates (the inbox wait, the
 * post) keep the first time.
 */
function agentDone(fields: { status?: string; jobDir?: string | null }): boolean {
  return fields.jobDir != null || (fields.status !== undefined && fields.status !== "running" && fields.status !== "posting");
}

/** Durable state of the crew: which heads we saw, what we reviewed, what waits in the inbox. */
export class Store {
  readonly db: Database;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new Database(path, { create: true, strict: true });
    this.db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(SCHEMA);
    // A database from before the failure reason was kept: add the column.
    const cols = this.db.query("PRAGMA table_info(attend_items)").all() as { name: string }[];
    if (!cols.some((c) => c.name === "reason")) this.db.exec("ALTER TABLE attend_items ADD COLUMN reason TEXT");
    // A database from before the end of the agent work was kept: add the column. Old rows stay null, and statistics
    // fall back to their last update.
    for (const table of ["reviews", "attends"]) {
      const have = this.db.query(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!have.some((c) => c.name === "finished_at")) this.db.exec(`ALTER TABLE ${table} ADD COLUMN finished_at INTEGER`);
    }
    // A database from before feedback on findings was kept: add its table. What it's counted by (lens, harness,
    // severity) is copied in when it's given, so a summary never has to read the reports again.
    this.db.exec(`
CREATE TABLE IF NOT EXISTS finding_feedback (
  review_id INTEGER NOT NULL, finding TEXT NOT NULL, value TEXT NOT NULL, repo TEXT NOT NULL, lens TEXT NOT NULL,
  harness TEXT NOT NULL, severity TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (review_id, finding)
);
CREATE INDEX IF NOT EXISTS finding_feedback_updated ON finding_feedback (updated_at);
`);
  }

  close(): void {
    this.db.close();
  }

  /** When the crew first saw this head, without recording anything. */
  seenAt(repo: string, number: number, sha: string): number | undefined {
    const row = this.db.query("SELECT first_seen AS t FROM heads WHERE repo = ? AND number = ? AND sha = ?").get(repo, number, sha) as { t: number } | null;
    return row?.t;
  }

  /** When this head was first seen; records `now` (or the time given) the first time. */
  firstSeen(repo: string, number: number, sha: string, now = Date.now()): number {
    this.db.query("INSERT OR IGNORE INTO heads (repo, number, sha, first_seen) VALUES (?, ?, ?, ?)").run(repo, number, sha, now);
    const row = this.db.query("SELECT first_seen AS t FROM heads WHERE repo = ? AND number = ? AND sha = ?").get(repo, number, sha) as { t: number };
    return row.t;
  }

  /**
   * The latest review that counts as done for its head: posted, waiting, discarded, skipped or cancelled by you (a
   * cancelled head isn't reviewed again until a new commit, or until you ask for it).
   */
  lastDone(repo: string, number: number): ReviewRow | undefined {
    return (this.db
      .query(`SELECT ${COLS} FROM reviews WHERE repo = ? AND number = ? AND status IN ('posted','posting','pending','discarded','skipped','stale','cancelled') ORDER BY id DESC LIMIT 1`)
      .get(repo, number) ?? undefined) as ReviewRow | undefined;
  }

  /** The latest review that reached the host or the inbox with a real result (for delta and merge-only checks). */
  lastReviewed(repo: string, number: number): ReviewRow | undefined {
    return (this.db
      .query(`SELECT ${COLS} FROM reviews WHERE repo = ? AND number = ? AND status IN ('posted','posting','pending','discarded') ORDER BY id DESC LIMIT 1`)
      .get(repo, number) ?? undefined) as ReviewRow | undefined;
  }

  failures(repo: string, number: number, sha: string): number {
    // Login and quota failures say nothing about the pull request: they don't count. Nor does a diff too large,
    // which versions before 0.12.1 recorded as a failure: it's a skip, with its own message.
    const r = this.db
      .query("SELECT COUNT(*) AS n FROM reviews WHERE repo = ? AND number = ? AND head_sha = ? AND status = 'failed' AND COALESCE(error, '') NOT LIKE 'auth:%' AND COALESCE(error, '') NOT LIKE 'quota:%' AND COALESCE(error, '') NOT LIKE 'diff-too-large%'")
      .get(repo, number, sha) as { n: number };
    return r.n;
  }

  start(r: { repo: string; number: number; title: string; url: string; headSha: string }, now = Date.now()): number {
    const res = this.db
      .query("INSERT INTO reviews (repo, number, title, url, head_sha, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)")
      .run(r.repo, r.number, r.title, r.url, r.headSha, now, now);
    return Number(res.lastInsertRowid);
  }

  update(id: number, fields: Partial<Pick<ReviewRow, "status" | "event" | "findings" | "jobDir" | "error" | "postedUrl" | "signature" | "note" | "headSha">>, now = Date.now()): void {
    const map: Record<string, string> = { status: "status", event: "event", findings: "findings", jobDir: "job_dir", error: "error", postedUrl: "posted_url", signature: "signature", note: "note", headSha: "head_sha" };
    const keys = Object.keys(fields).filter((k) => k in map);
    if (keys.length === 0) return;
    const sql = `UPDATE reviews SET ${keys.map((k) => `${map[k]} = ?`).join(", ")}${agentDone(fields) ? ", finished_at = COALESCE(finished_at, ?)" : ""}, updated_at = ? WHERE id = ?`;
    this.db.query(sql).run(...keys.map((k) => (fields as Record<string, string | number | null>)[k] ?? null), ...(agentDone(fields) ? [now] : []), now, id);
  }

  staleOthers(repo: string, number: number, keepId: number, now = Date.now()): number {
    return this.db
      .query("UPDATE reviews SET status = 'stale', updated_at = ? WHERE repo = ? AND number = ? AND status = 'pending' AND id != ?")
      .run(now, repo, number, keepId).changes;
  }

  get(id: number): ReviewRow | undefined {
    return (this.db.query(`SELECT ${COLS} FROM reviews WHERE id = ?`).get(id) ?? undefined) as ReviewRow | undefined;
  }

  inbox(): ReviewRow[] {
    return this.db.query(`SELECT ${COLS} FROM reviews WHERE status = 'pending' ORDER BY id`).all() as ReviewRow[];
  }

  recent(limit = 20): ReviewRow[] {
    return this.db.query(`SELECT ${COLS} FROM reviews ORDER BY id DESC LIMIT ?`).all(limit) as ReviewRow[];
  }

  /**
   * Runs left as 'running' by a crash or a kill become failed, so they can be retried. A review cut off while posting
   * may be on the host already: failed too, never posted twice. A fix cut off while publishing goes back to the inbox:
   * publishing it again skips what already went out.
   */
  recoverInterrupted(now = Date.now()): number {
    const a = this.db.query("UPDATE reviews SET status = 'failed', error = 'interrupted', updated_at = ? WHERE status IN ('running', 'posting')").run(now).changes;
    const b = this.db.query("UPDATE attends SET status = 'failed', error = 'interrupted', updated_at = ? WHERE status = 'running'").run(now).changes;
    const c = this.db.query("UPDATE attends SET status = 'pending', error = 'interrupted', updated_at = ? WHERE status = 'posting'").run(now).changes;
    return a + b + c;
  }

  /**
   * Take a review to post it, if it's still `from`: true for exactly one caller, so two approvals can't both post it.
   * The row is `posting` until the caller says where it went.
   */
  claimReview(id: number, from: ReviewStatus, now = Date.now()): boolean {
    return this.db.query("UPDATE reviews SET status = 'posting', updated_at = ? WHERE id = ? AND status = ?").run(now, id, from).changes === 1;
  }

  /** Take a fix to publish it, like `claimReview`. */
  claimAttend(id: number, from: AttendStatus, now = Date.now()): boolean {
    return this.db.query("UPDATE attends SET status = 'posting', updated_at = ? WHERE id = ? AND status = ?").run(now, id, from).changes === 1;
  }

  // ---- statistics (read only) ----

  /**
   * The rows statistics count, for one repository or all, changed since `since` (ms) or ever. Nothing is written.
   * Only runs that published (status 'done') have their payload parsed, and a damaged one leaves the run without
   * detail instead of failing the query. Items are the ones waiting on you or given up right now, whatever the period.
   */
  statsRows(o: { repo?: string; since?: number | null } = {}): { reviews: (StatsReview & { jobDir: string | null })[]; attends: StatsAttend[]; items: StatsItem[]; heads: StatsHead[] } {
    const since = o.since ?? 0;
    // Two shapes, with and without the repository, so each can use its index.
    const where = (time: string): { sql: string; args: (string | number)[] } =>
      o.repo === undefined ? { sql: `${time} >= ?`, args: [since] } : { sql: `${time} >= ? AND repo = ?`, args: [since, o.repo] };
    const w = where("updated_at");
    const reviews = this.db
      .query(
        `SELECT repo, number, status, event, findings, updated_at AS updatedAt, url, created_at AS createdAt, finished_at AS finishedAt, job_dir AS jobDir,
           (SELECT first_seen FROM heads h WHERE h.repo = reviews.repo AND h.number = reviews.number AND h.sha = reviews.head_sha) AS headSeenAt
         FROM reviews WHERE ${w.sql}`,
      )
      .all(...w.args) as (StatsReview & { jobDir: string | null })[];
    const attends = (
      this.db
        .query(
          `SELECT repo, number, status, commit_sha AS commitSha, updated_at AS updatedAt, url, created_at AS createdAt, finished_at AS finishedAt,
             CASE WHEN status = 'done' THEN payload END AS payload,
             CASE WHEN json_valid(payload) THEN json_extract(payload, '$.harness') END AS harness
           FROM attends WHERE ${w.sql}`,
        )
        .all(...w.args) as { repo: string; number: number; status: string; commitSha: string | null; updatedAt: number; payload: string | null; harness: unknown }[]
    ).map(({ payload, harness, ...a }) => ({ ...a, ...(typeof harness === "string" && harness ? { harness } : {}), payload: statsPayload(payload) }));
    const itemsWhere = o.repo === undefined ? "" : " AND repo = ?";
    const items = this.db
      .query(`SELECT repo, number, status, updated_at AS updatedAt FROM attend_items WHERE status IN ('needs-human', 'gave-up')${itemsWhere}`)
      .all(...(o.repo === undefined ? [] : [o.repo])) as StatsItem[];
    const h = where("first_seen");
    const heads = this.db.query(`SELECT repo, number, first_seen AS firstSeen FROM heads WHERE ${h.sql}`).all(...h.args) as StatsHead[];
    return { reviews, attends, items, heads };
  }

  // ---- feedback on findings (local only) ----

  /** Say a finding was useful or noise; null takes it back. */
  setFeedback(reviewId: number, finding: string, value: FeedbackValue | null, about: { repo: string; lens: string; harness: string; severity: string }, now = Date.now()): void {
    if (value === null) {
      this.db.query("DELETE FROM finding_feedback WHERE review_id = ? AND finding = ?").run(reviewId, finding);
      return;
    }
    this.db
      .query(
        "INSERT INTO finding_feedback (review_id, finding, value, repo, lens, harness, severity, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (review_id, finding) DO UPDATE SET value = excluded.value, lens = excluded.lens, harness = excluded.harness, severity = excluded.severity, updated_at = excluded.updated_at",
      )
      .run(reviewId, finding, value, about.repo, about.lens, about.harness, about.severity, now);
  }

  /** The feedback given on these reviews: review id → finding id → value. Reviews without any are left out. */
  feedbackOf(reviewIds: readonly number[]): Map<number, Record<string, FeedbackValue>> {
    const out = new Map<number, Record<string, FeedbackValue>>();
    if (!reviewIds.length) return out;
    const rows = this.db
      .query(`SELECT review_id AS id, finding, value FROM finding_feedback WHERE review_id IN (SELECT value FROM json_each(?))`)
      .all(JSON.stringify(reviewIds)) as { id: number; finding: string; value: FeedbackValue }[];
    for (const r of rows) out.set(r.id, { ...(out.get(r.id) ?? {}), [r.finding]: r.value });
    return out;
  }

  /** Feedback given since `since` (ms, null for all), for one repository or all, to count. */
  feedbackRows(o: { since?: number | null; repo?: string } = {}): FeedbackRow[] {
    return this.db
      .query("SELECT lens, harness, value, updated_at AS at FROM finding_feedback WHERE updated_at >= ? AND (? IS NULL OR repo = ?)")
      .all(o.since ?? 0, o.repo ?? null, o.repo ?? null) as FeedbackRow[];
  }

  // ---- stacks ----

  /** Remember which open pull request this one sits on, and that one's newest head. */
  setStackLink(repo: string, number: number, link: StackLink, now = Date.now()): void {
    this.db
      .query(
        "INSERT INTO stack_links (repo, number, parent, parent_ref, parent_sha, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (repo, number) DO UPDATE SET parent = excluded.parent, parent_ref = excluded.parent_ref, parent_sha = excluded.parent_sha, updated_at = excluded.updated_at",
      )
      .run(repo, number, link.parent, link.parentRef, link.parentSha, now);
  }

  stackLink(repo: string, number: number): StackLink | undefined {
    return (this.db.query("SELECT parent, parent_ref AS parentRef, parent_sha AS parentSha FROM stack_links WHERE repo = ? AND number = ?").get(repo, number) ?? undefined) as StackLink | undefined;
  }

  dropStackLink(repo: string, number: number): void {
    this.db.query("DELETE FROM stack_links WHERE repo = ? AND number = ?").run(repo, number);
  }

  // ---- attendant ----

  /** Item keys that need no more work: handled, left for you, ignored or given up. */
  attendDone(repo: string, number: number): Set<string> {
    const rows = this.db.query("SELECT key FROM attend_items WHERE repo = ? AND number = ? AND status != 'trying'").all(repo, number) as { key: string }[];
    return new Set(rows.map((r) => r.key));
  }

  markItems(repo: string, number: number, keys: readonly string[], status: ItemStatus, now = Date.now()): void {
    const q = this.db.query(
      "INSERT INTO attend_items (repo, number, key, status, attempts, updated_at) VALUES (?, ?, ?, ?, 0, ?) ON CONFLICT (repo, number, key) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at, reason = CASE WHEN excluded.status IN ('gave-up', 'trying') THEN reason ELSE NULL END",
    );
    for (const k of keys) q.run(repo, number, k, status, now);
  }

  /**
   * Count a failed try for each key; the ones that reached the limit are given up. Returns those. `reason` (why this
   * try failed) is kept, the last one wins, so a given-up item can say what went wrong.
   */
  failItems(repo: string, number: number, keys: readonly string[], max: number, now = Date.now(), reason?: string): string[] {
    const why = reason?.trim() ? reason.trim().slice(0, 400) : null;
    const up = this.db.query(
      "INSERT INTO attend_items (repo, number, key, status, attempts, updated_at, reason) VALUES (?, ?, ?, 'trying', 1, ?, ?) ON CONFLICT (repo, number, key) DO UPDATE SET attempts = attempts + 1, updated_at = excluded.updated_at, reason = COALESCE(excluded.reason, reason)",
    );
    const get = this.db.query("SELECT attempts FROM attend_items WHERE repo = ? AND number = ? AND key = ?");
    const gaveUp: string[] = [];
    for (const k of keys) {
      up.run(repo, number, k, now, why);
      if ((get.get(repo, number, k) as { attempts: number }).attempts >= max) gaveUp.push(k);
    }
    if (gaveUp.length) this.markItems(repo, number, gaveUp, "gave-up", now);
    return gaveUp;
  }

  /** The items of a pull request that wait on you or stopped: left for you, given up, ignored or half-tried. */
  blockedItems(repo: string, number: number): { key: string; status: ItemStatus; attempts: number; updatedAt: number; reason?: string }[] {
    return this.db
      .query("SELECT key, status, attempts, updated_at AS updatedAt, reason FROM attend_items WHERE repo = ? AND number = ? AND status != 'handled' ORDER BY updated_at")
      .all(repo, number)
      .map((r) => { const { reason, ...rest } = r as { key: string; status: ItemStatus; attempts: number; updatedAt: number; reason: string | null }; return reason ? { ...rest, reason } : rest; });
  }

  /** Give one item another chance, whatever stopped it. Returns whether there was one. */
  retryItem(repo: string, number: number, key: string): boolean {
    return this.db.query("DELETE FROM attend_items WHERE repo = ? AND number = ? AND key = ? AND status != 'handled'").run(repo, number, key).changes > 0;
  }

  /** The latest runs of one pull request, newest first: where an item's text and the agent's reason are. */
  attendsOf(repo: string, number: number, limit = 10): AttendRow[] {
    return this.db.query(`SELECT ${ATTEND_COLS} FROM attends WHERE repo = ? AND number = ? ORDER BY id DESC LIMIT ?`).all(repo, number, limit) as AttendRow[];
  }

  /** Give items left for you, given up or half-tried another chance. Handled and ignored ones stay. Returns how many. */
  resetItems(repo: string, number: number): number {
    return this.db.query("DELETE FROM attend_items WHERE repo = ? AND number = ? AND status IN ('needs-human', 'gave-up', 'trying')").run(repo, number).changes;
  }

  /** An answer for this pull request is being prepared right now (in this or another process). */
  attending(repo: string, number: number, staleAfterMs = 60 * 60_000, now = Date.now()): boolean {
    const r = this.db.query("SELECT COUNT(*) AS n FROM attends WHERE repo = ? AND number = ? AND status IN ('running', 'posting') AND updated_at > ?").get(repo, number, now - staleAfterMs) as { n: number };
    return r.n > 0;
  }

  /** Published answers on this pull request that took findings from Crewreview's own reviewer. */
  polishRounds(repo: string, number: number): number {
    const rows = this.db.query("SELECT payload FROM attends WHERE repo = ? AND number = ? AND status = 'done' AND payload IS NOT NULL").all(repo, number) as { payload: string }[];
    return rows.filter((r) => (JSON.parse(r.payload) as { items: { fromCrew: boolean }[] }).items.some((i) => i.fromCrew)).length;
  }

  /** Published answers on this pull request, oldest first, and whether each took on a red CI. */
  ciRounds(repo: string, number: number): { at: number; ci: boolean }[] {
    const rows = this.db
      .query("SELECT payload, updated_at AS at FROM attends WHERE repo = ? AND number = ? AND status = 'done' AND commit_sha IS NOT NULL AND payload IS NOT NULL ORDER BY id")
      .all(repo, number) as { payload: string; at: number }[];
    return rows.map((r) => ({ at: r.at, ci: (JSON.parse(r.payload) as { items: { kind?: string }[] }).items.some((i) => i.kind === "ci") }));
  }

  /** When CI was last seen green on this pull request: a run of CI fixes starts over from there. */
  ciGreenAt(repo: string, number: number): number | undefined {
    const r = this.db.query("SELECT value FROM meta WHERE key = ?").get(`ci-green:${repo}#${number}`) as { value: string } | null;
    return r ? Number(r.value) : undefined;
  }

  markCiGreen(repo: string, number: number, now = Date.now()): void {
    this.db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(`ci-green:${repo}#${number}`, String(now));
  }

  /** The head the crew turned the host's auto-merge on at, while it's on because of the crew. */
  autoMergeByCrew(repo: string, number: number): string | undefined {
    return this.meta(`auto-merge:${repo}#${number}`);
  }

  setAutoMergeByCrew(repo: string, number: number, headSha: string | undefined): void {
    this.setMeta(`auto-merge:${repo}#${number}`, headSha);
  }

  /** A head the crew won't turn auto-merge on for again: the host refused it, or you turned it off. */
  autoMergeFailed(repo: string, number: number): string | undefined {
    return this.meta(`auto-merge-no:${repo}#${number}`);
  }

  setAutoMergeFailed(repo: string, number: number, headSha: string | undefined): void {
    this.setMeta(`auto-merge-no:${repo}#${number}`, headSha);
  }

  /** The head and update time last found blocked by something only a change on the pull request lifts. */
  autoMergeQuiet(repo: string, number: number): string | undefined {
    return this.meta(`auto-merge-quiet:${repo}#${number}`);
  }

  setAutoMergeQuiet(repo: string, number: number, mark: string | undefined): void {
    this.setMeta(`auto-merge-quiet:${repo}#${number}`, mark);
  }

  // ---- what you told the crew ----

  /** You marked this pull request: the crew neither reviews nor answers it, and doesn't auto-merge it. */
  handsOff(repo: string, number: number): boolean {
    return this.meta(`hands-off:${repo}#${number}`) !== undefined;
  }

  setHandsOff(repo: string, number: number, on: boolean, now = Date.now()): void {
    this.setMeta(`hands-off:${repo}#${number}`, on ? String(now) : undefined);
  }

  /** The head you asked to review now: the soft waits (settling, CI running, not asked) don't hold it, and it goes first. */
  reviewNowSha(repo: string, number: number): string | undefined {
    return this.meta(`review-now:${repo}#${number}`);
  }

  setReviewNow(repo: string, number: number, headSha: string | undefined): void {
    this.setMeta(`review-now:${repo}#${number}`, headSha);
  }

  /** The head whose answer you cancelled: the attendant leaves that head alone until it changes or you ask. */
  attendCancelledAt(repo: string, number: number): string | undefined {
    return this.meta(`attend-cancelled:${repo}#${number}`);
  }

  setAttendCancelledAt(repo: string, number: number, headSha: string | undefined): void {
    this.setMeta(`attend-cancelled:${repo}#${number}`, headSha);
  }

  /** The head the crew last asked to be a requested reviewer on (review.requestSelf): once per head, whatever the host answered. */
  selfRequestedAt(repo: string, number: number): string | undefined {
    return this.meta(`self-request:${repo}#${number}`);
  }

  setSelfRequestedAt(repo: string, number: number, headSha: string): void {
    this.setMeta(`self-request:${repo}#${number}`, headSha);
  }

  private meta(key: string): string | undefined {
    const r = this.db.query("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | null;
    return r?.value;
  }

  private setMeta(key: string, value: string | undefined): void {
    if (value === undefined) this.db.query("DELETE FROM meta WHERE key = ?").run(key);
    else this.db.query("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(key, value);
  }

  // ---- for the technical report ----

  /** Reviews touched since `since` (epoch ms), newest first, at most `limit`. */
  reviewsSince(since: number, repo?: string, limit = 2000): ReviewRow[] {
    return this.db.query(`SELECT ${COLS} FROM reviews WHERE updated_at >= ? AND (? IS NULL OR repo = ?) ORDER BY id DESC LIMIT ?`).all(since, repo ?? null, repo ?? null, limit) as ReviewRow[];
  }

  attendsSince(since: number, repo?: string, limit = 2000): AttendRow[] {
    return this.db.query(`SELECT ${ATTEND_COLS} FROM attends WHERE updated_at >= ? AND (? IS NULL OR repo = ?) ORDER BY id DESC LIMIT ?`).all(since, repo ?? null, repo ?? null, limit) as AttendRow[];
  }

  /** Items that wait on a person, were given up, ignored or half-tried, touched since `since`. */
  openItemsSince(since: number, repo?: string): { repo: string; number: number; key: string; status: ItemStatus; attempts: number; updatedAt: number; reason?: string }[] {
    return this.db
      .query("SELECT repo, number, key, status, attempts, updated_at AS updatedAt, reason FROM attend_items WHERE status != 'handled' AND updated_at >= ? AND (? IS NULL OR repo = ?) ORDER BY updated_at DESC")
      .all(since, repo ?? null, repo ?? null)
      .map((r) => { const { reason, ...rest } = r as { repo: string; number: number; key: string; status: ItemStatus; attempts: number; updatedAt: number; reason: string | null }; return reason ? { ...rest, reason } : rest; });
  }

  /** Pull requests where the host refused auto-merge for the head the crew tried. */
  autoMergeRefusals(repo?: string): { repo: string; number: number }[] {
    const rows = this.db.query("SELECT key FROM meta WHERE key LIKE 'auto-merge-no:%'").all() as { key: string }[];
    return rows
      .map((r) => /^auto-merge-no:(.+)#(\d+)$/.exec(r.key))
      .filter((m): m is RegExpExecArray => m !== null && (repo === undefined || m[1] === repo))
      .map((m) => ({ repo: m[1]!, number: Number(m[2]) }));
  }

  startAttend(r: { repo: string; number: number; title: string; url: string; headSha: string }, now = Date.now()): number {
    const res = this.db
      .query("INSERT INTO attends (repo, number, title, url, head_sha, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'running', ?, ?)")
      .run(r.repo, r.number, r.title, r.url, r.headSha, now, now);
    return Number(res.lastInsertRowid);
  }

  updateAttend(id: number, fields: Partial<Pick<AttendRow, "status" | "jobDir" | "worktree" | "commitSha" | "payload" | "error" | "note">>, now = Date.now()): void {
    const map: Record<string, string> = { status: "status", jobDir: "job_dir", worktree: "worktree", commitSha: "commit_sha", payload: "payload", error: "error", note: "note" };
    const keys = Object.keys(fields).filter((k) => k in map);
    if (keys.length === 0) return;
    this.db
      .query(`UPDATE attends SET ${keys.map((k) => `${map[k]} = ?`).join(", ")}${agentDone(fields) ? ", finished_at = COALESCE(finished_at, ?)" : ""}, updated_at = ? WHERE id = ?`)
      .run(...keys.map((k) => (fields as Record<string, string | null>)[k] ?? null), ...(agentDone(fields) ? [now] : []), now, id);
  }

  getAttend(id: number): AttendRow | undefined {
    return (this.db.query(`SELECT ${ATTEND_COLS} FROM attends WHERE id = ?`).get(id) ?? undefined) as AttendRow | undefined;
  }

  recentAttends(limit = 20): AttendRow[] {
    return this.db.query(`SELECT ${ATTEND_COLS} FROM attends ORDER BY id DESC LIMIT ?`).all(limit) as AttendRow[];
  }

  attendInbox(): AttendRow[] {
    return this.db.query(`SELECT ${ATTEND_COLS} FROM attends WHERE status = 'pending' ORDER BY id`).all() as AttendRow[];
  }

  /** Waiting fixes for older commits of the same pull request can't be pushed any more. */
  staleAttends(repo: string, number: number, keepId: number, now = Date.now()): AttendRow[] {
    const rows = this.db.query(`SELECT ${ATTEND_COLS} FROM attends WHERE repo = ? AND number = ? AND status = 'pending' AND id != ?`).all(repo, number, keepId) as AttendRow[];
    this.db.query("UPDATE attends SET status = 'stale', updated_at = ? WHERE repo = ? AND number = ? AND status = 'pending' AND id != ?").run(now, repo, number, keepId);
    return rows;
  }
}
