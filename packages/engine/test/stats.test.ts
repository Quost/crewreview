import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Harness } from "@crewreview/harness";
import { createTranslator } from "@crewreview/i18n";
import { appDirs, ConformanceStore, CrewDaemon, parseConfig, PLAIN_STYLE, readStats, renderStats, startApi, Store, type AttendPayload } from "../src/index.ts";

const NOW = new Date(2026, 4, 20, 18).getTime();
const ago = (days: number, h = 12) => new Date(2026, 4, 20 - days, h).getTime();

const payload = (o: Partial<AttendPayload> = {}): string =>
  JSON.stringify({
    items: [
      { key: "t1", kind: "thread", threadId: "T1", author: "bob", text: "x", createdAt: new Date(ago(0, 8)).toISOString(), fromCrew: false },
      { key: "k1", kind: "ci", author: "ci", text: "red", createdAt: new Date(ago(0, 8)).toISOString(), fromCrew: false },
    ],
    decisions: [
      { key: "t1", action: "fixed", reply: "done" },
      { key: "k1", action: "fixed", reply: "" },
    ],
    replied: ["t1"],
    resolved: ["t1"],
    summary: "",
    changed: [],
    sensitive: [],
    validation: [],
    harness: "claude",
    ...o,
  });

/** A store with a bit of everything, in two repositories. */
function seed(): Store {
  const s = new Store(":memory:");
  const pr = (repo: string, number: number) => ({ repo, number, title: "t", url: "u", headSha: `sha${number}` });
  const review = (repo: string, number: number, status: "posted" | "failed" | "pending", event: string | null, findings: number, at: number) => {
    const id = s.start(pr(repo, number), at);
    s.update(id, { status, event, findings }, at);
  };
  review("web", 1, "posted", "request_changes", 4, ago(0, 9));
  review("web", 2, "posted", "approve", 0, ago(3));
  review("web", 3, "failed", null, 0, ago(1));
  review("api", 4, "posted", "comment", 2, ago(0, 10));
  review("api", 5, "pending", "comment", 7, ago(0, 11));
  review("web", 6, "posted", "comment", 1, ago(40));
  const answer = (repo: string, number: number, status: "done" | "failed" | "pending", commit: string | null, body: string | null, at: number) => {
    const id = s.startAttend(pr(repo, number), at);
    s.updateAttend(id, { status, commitSha: commit, payload: body }, at);
  };
  answer("web", 1, "done", "c0ffee", payload(), ago(0, 10));
  answer("web", 1, "failed", null, null, ago(0, 11));
  answer("api", 4, "done", null, payload({ harness: "codex", replied: ["t1"], resolved: [], decisions: [{ key: "t1", action: "replied", reply: "ok" }] }), ago(2));
  answer("api", 4, "pending", null, payload(), ago(0, 12));
  s.markItems("web", 1, ["a"], "needs-human", ago(0, 9));
  s.markItems("web", 1, ["b"], "handled", ago(0, 9));
  s.failItems("api", 4, ["c"], 1, ago(1));
  s.firstSeen("web", 1, "sha1", ago(0, 8));
  s.firstSeen("web", 1, "old", ago(50));
  return s;
}

describe("the store's statistics rows", () => {
  test("reads what is kept, narrowed by repository and by time, and writes nothing", () => {
    const s = seed();
    const all = s.statsRows();
    expect(all.reviews).toHaveLength(6);
    expect(all.attends).toHaveLength(4);
    expect(all.attends.find((a) => a.status === "done")!.payload?.harness).toBeDefined();
    // Only what waits on you or was given up, as it is now.
    expect(all.items).toHaveLength(2);
    expect(s.statsRows({ since: NOW }).items).toHaveLength(2);
    expect(s.statsRows({ repo: "api" }).items).toHaveLength(1);
    expect(all.heads).toHaveLength(2);
    expect(s.statsRows({ repo: "api" }).reviews).toHaveLength(2);
    expect(s.statsRows({ since: ago(1, 0) }).reviews).toHaveLength(4);
    expect(s.statsRows({ since: ago(1, 0), repo: "web" }).heads).toHaveLength(1);
    expect(s.statsRows()).toEqual(all);
  });

  test("a damaged payload leaves the run without detail instead of failing", () => {
    const s = new Store(":memory:");
    const id = s.startAttend({ repo: "r", number: 1, title: "", url: "", headSha: "x" }, NOW);
    s.updateAttend(id, { status: "done", payload: "{broken" }, NOW);
    expect(s.statsRows().attends[0]!.payload).toBeNull();
    // The harness is read in SQL, and broken JSON must not make that fail either.
    expect(s.statsRows().attends[0]!.harness).toBeUndefined();
  });

  test("only published runs have their payload read; the harness comes for every run", () => {
    const s = new Store(":memory:");
    const pr = { repo: "r", number: 1, title: "", url: "", headSha: "x" };
    const failed = s.startAttend(pr, NOW);
    s.updateAttend(failed, { status: "failed", payload: payload({ harness: "codex" }) }, NOW);
    const done = s.startAttend(pr, NOW);
    s.updateAttend(done, { status: "done", payload: payload() }, NOW);
    const rows = s.statsRows().attends;
    expect(rows.find((a) => a.status === "failed")).toMatchObject({ harness: "codex", payload: null });
    expect(rows.find((a) => a.status === "done")).toMatchObject({ harness: "claude" });
    expect(rows.find((a) => a.status === "done")!.payload?.items).toHaveLength(2);
  });

  test("the time columns are indexed", () => {
    const s = new Store(":memory:") as unknown as { db: { query(sql: string): { all(): { name: string }[] } } };
    const names = s.db.query("SELECT name FROM sqlite_master WHERE type = 'index'").all().map((r) => r.name);
    for (const n of ["reviews_updated", "attends_updated", "attend_items_updated", "heads_first_seen"]) expect(names).toContain(n);
  });
});

describe("readStats", () => {
  const config = parseConfig({});
  const s = seed();

  test("a week across both repositories", () => {
    const r = readStats(s, config, { days: 7, now: NOW });
    expect(r.reviews).toMatchObject({ prs: 4, posted: 3, byVerdict: { request_changes: 1, approve: 1, comment: 1 }, findingsPosted: 6, failed: 1 });
    expect(r.attends).toMatchObject({ prs: 2, answers: 2, replies: 2, threadsResolved: 1, fixes: 1, ciRounds: 0, conflictRounds: 0, leftToYou: 1, gaveUp: 1, failed: 1 });
    expect(r.runs.byHarness).toEqual({ claude: { runs: 2, failed: 0 }, codex: { runs: 1, failed: 0 } });
    expect(r.runs.failures).toBe(2);
    expect(r.response.medianMs).toBe(2 * 3600_000);
  });

  test("the time saved follows the formula and the configured minutes", () => {
    const r = readStats(s, config, { days: 7, now: NOW });
    expect(r.timeSaved.minutes).toBe(3 * 15 + 2 * 3 + 1 * 10);
    const mine = readStats(s, parseConfig({ stats: { minutesPerReview: 20, minutesPerReply: 0 } }), { days: 7, now: NOW });
    expect(mine.timeSaved.lines.map((l) => l.minutesEach)).toEqual([20, 0, 10, 10]);
  });

  test("the same question within seconds is answered from memory; a live read sees new rows", () => {
    const live = new Store(":memory:");
    const first = readStats(live, config, { days: 7 });
    expect(first.reviews.posted).toBe(0);
    const id = live.start({ repo: "r", number: 1, title: "", url: "", headSha: "x" });
    live.update(id, { status: "posted", event: "comment" });
    expect(readStats(live, config, { days: 7 })).toBe(first);
    expect(readStats(live, config, { days: 7, repo: "r" }).reviews.posted).toBe(1);
    // Another period or minutes is another answer; passing `now` always counts again.
    expect(readStats(live, config, { days: 1 })).not.toBe(first);
    expect(readStats(live, parseConfig({ stats: { minutesPerReview: 1 } }), { days: 7 })).not.toBe(first);
    expect(readStats(live, config, { days: 7, now: Date.now() }).reviews.posted).toBe(1);
  });

  test("the terminal text says the estimate in one translated sentence, and names an unknown verdict plainly", () => {
    const r = readStats(s, config, { days: 7, now: NOW });
    for (const locale of ["en", "pt-BR", "es", "de", "zh-CN"] as const) {
      const t = createTranslator(locale);
      const text = renderStats({ ...r, reviews: { ...r.reviews, byVerdict: { ...r.reviews.byVerdict, approve_with_nits: 2 } } }, t, PLAIN_STYLE);
      expect(text).toContain(t.t("stats.verdictOther"));
      expect(text).not.toContain("approve_with_nits");
      expect(text).not.toContain("stats.");
    }
    expect(renderStats(r, createTranslator("en"), PLAIN_STYLE)).toContain(`About 1 h 1 min saved (estimate, 61 min)`);
  });

  test("today, all time and one repository", () => {
    expect(readStats(s, config, { days: 1, now: NOW }).reviews.posted).toBe(2);
    expect(readStats(s, config, { days: "all", now: NOW }).reviews.posted).toBe(4);
    const api = readStats(s, config, { days: 30, repo: "api", now: NOW });
    expect(api.repo).toBe("api");
    expect(api.reviews.posted).toBe(1);
    expect(api.attends.answers).toBe(1);
    expect(readStats(s, config, { days: 30, repo: "none", now: NOW }).timeSaved.minutes).toBe(0);
  });
});

describe("the statistics endpoint", () => {
  let home: string;
  let server: Awaited<ReturnType<typeof startApi>>;
  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "crewreview-stats-"));
    const dirs = appDirs({ CREWREVIEW_HOME: home });
    // Rows from "now" so the default week holds them.
    const store = new Store(":memory:");
    const id = store.start({ repo: "web", number: 1, title: "t", url: "u", headSha: "s" });
    store.update(id, { status: "posted", event: "comment", findings: 3 });
    const crew = new CrewDaemon({ dirs, config: parseConfig({}), version: "test", ui: createTranslator("en"), store, conformance: ConformanceStore.in(dirs.state), registry: new Map([["claude", {} as Harness]]) });
    server = await startApi({ crew, page: new Response("<html></html>", { headers: { "content-type": "text/html" } }), stateDir: dirs.state });
  });
  afterAll(async () => {
    await server.stop();
    await rm(home, { recursive: true, force: true });
  });
  const get = (q = "", token = server.token) => fetch(`${server.url}api/stats${q}`, { headers: { authorization: `Bearer ${token}` } });

  test("needs the token", async () => {
    expect((await fetch(`${server.url}api/stats`)).status).toBe(401);
    expect((await get("", "nope")).status).toBe(401);
  });

  test("answers a week by default, and takes days and a repository", async () => {
    const week = (await (await get()).json()) as any;
    expect(week).toMatchObject({ days: 7, repo: null, reviews: { posted: 1, findingsPosted: 3 }, timeSaved: { minutes: 15 } });
    expect(week.daily).toHaveLength(7);
    expect(((await (await get("?days=all")).json()) as any).days).toBe("all");
    expect(((await (await get("?days=1&repo=web")).json()) as any).repo).toBe("web");
    expect(((await (await get("?repo=other")).json()) as any).reviews.posted).toBe(0);
  });

  test("refuses a period or repository it can't read", async () => {
    for (const q of ["?days=0", "?days=abc", "?days=99999", "?days=1.5"]) expect((await get(q)).status).toBe(400);
    for (const q of ["?repo=../x", "?repo=A%20B", "?repo="]) expect((await get(q)).status).toBe(400);
  });

  test("is read only: other methods aren't served", async () => {
    const res = await fetch(`${server.url}api/stats`, { method: "POST", headers: { authorization: `Bearer ${server.token}` } });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });
});

describe("durations in the store", () => {
  test("a finish time is kept when the agents are done, and not moved by the post", () => {
    const s = new Store(":memory:");
    const id = s.start({ repo: "r", number: 1, title: "t", url: "u", headSha: "h" }, 1000);
    s.update(id, { jobDir: "/x", status: "pending" }, 5000);
    s.update(id, { status: "posted" }, 90_000);
    const row = s.statsRows().reviews[0]!;
    expect([row.createdAt, row.finishedAt, row.updatedAt]).toEqual([1000, 5000, 90_000]);
    const a = s.startAttend({ repo: "r", number: 1, title: "t", url: "u", headSha: "h" }, 2000);
    s.updateAttend(a, { status: "posting" }, 3000);
    expect(s.statsRows().attends[0]!.finishedAt).toBeNull();
    s.updateAttend(a, { jobDir: "/y" }, 4000);
    s.updateAttend(a, { status: "done" }, 8000);
    expect(s.statsRows().attends[0]!.finishedAt).toBe(4000);
    s.close();
  });

  test("the first sight of the head comes with the review", () => {
    const s = new Store(":memory:");
    s.firstSeen("r", 1, "h", 500);
    s.start({ repo: "r", number: 1, title: "t", url: "u", headSha: "h" }, 1000);
    s.start({ repo: "r", number: 2, title: "t", url: "u", headSha: "h" }, 1000);
    expect(s.statsRows().reviews.map((r) => r.headSeenAt)).toEqual([500, null]);
    s.close();
  });

  test("a database from before finished_at gets the column and keeps its rows", async () => {
    const dir = await mkdtemp(join(tmpdir(), "cr-old-"));
    try {
      const { Database } = await import("bun:sqlite");
      const path = join(dir, "old.db");
      const old = new Database(path, { create: true });
      old.exec(`CREATE TABLE reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
        head_sha TEXT NOT NULL, status TEXT NOT NULL, event TEXT, findings INTEGER NOT NULL DEFAULT 0, job_dir TEXT, error TEXT, posted_url TEXT, signature TEXT, note TEXT,
        created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);
        INSERT INTO reviews (repo, number, head_sha, status, created_at, updated_at) VALUES ('r', 1, 'h', 'posted', 10, 20);
        CREATE TABLE attends (id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
        head_sha TEXT NOT NULL, status TEXT NOT NULL, job_dir TEXT, worktree TEXT, commit_sha TEXT, payload TEXT, error TEXT, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL);`);
      old.close();
      const s = new Store(path);
      const row = s.statsRows().reviews[0]!;
      expect([row.createdAt, row.finishedAt, row.updatedAt]).toEqual([10, null, 20]);
      s.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
