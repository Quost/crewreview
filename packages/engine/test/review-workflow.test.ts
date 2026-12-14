import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Finding, PullRequest } from "@crewreview/core";
import type { Harness } from "@crewreview/harness";
import { repoRef, type PostReviewInput } from "@crewreview/hosts";
import { createTranslator } from "@crewreview/i18n";
import { AgentRuns, appDirs, ConformanceStore, CrewDaemon, git, mirrorPath, newRepoEntry, parseConfig, reposFile, saveRepos, startApi, Store, type ReviewEvent } from "../src/index.ts";

let home: string;
let server: Awaited<ReturnType<typeof startApi>>;
let crew: CrewDaemon;
let store: Store;
let sha: string;
let reviewId: number;
const posted: PostReviewInput[] = [];
const ref = repoRef("github", "github.com", "acme/shop");
const leak = `ghp_${"a1B2".repeat(9)}`;

const f = (id: string, severity: Finding["severity"], line: number, p: Partial<Finding> = {}): Finding => ({ id, lens: "correctness", lenses: ["correctness"], path: "src/a.ts", line, severity, title: `title ${id}`, body: `body ${id}`, confidence: "high", ...p });

async function sh(args: string[], cwd: string): Promise<string> {
  const r = await git(args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-workflow-"));
  const dirs = appDirs({ CREWREVIEW_HOME: home });
  await saveRepos(reposFile(dirs), [newRepoEntry(ref)]);

  // The crew's own mirror of the repository, holding the reviewed commit.
  const mirror = mirrorPath(dirs.data, ref);
  await mkdir(mirror, { recursive: true });
  await sh(["init", "-q", "--bare", mirror], home);
  const work = join(home, "work");
  await sh(["init", "-q", "-b", "main", work], home);
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) await sh(["config", k!, v!], work);
  await mkdir(join(work, "src"));
  const lines = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`);
  await writeFile(join(work, "src", "a.ts"), `${lines.join("\n")}\n`);
  await sh(["add", "-A"], work);
  await sh(["commit", "-qm", "base"], work);
  await sh(["push", "-q", mirror, "main"], work);
  sha = await sh(["rev-parse", "HEAD"], work);

  // A finished review waiting in the inbox: a blocker and a nit on lines the diff shows, one more on a path that
  // tries to leave the repository, and one on a file that isn't there.
  const jobDir = join(home, "runs", "job1");
  await mkdir(join(jobDir, "ctx"), { recursive: true });
  await writeFile(join(jobDir, "ctx", "diff.patch"), `diff --git a/src/a.ts b/src/a.ts\n--- /dev/null\n+++ b/src/a.ts\n@@ -0,0 +1,30 @@\n${lines.map((l) => `+${l}`).join("\n")}\n`);
  const findings = [f("F1", "blocker", 10), f("F2", "nit", 3, { lens: "tests", lenses: ["tests"] }), f("F3", "minor", 1, { path: "../../etc/passwd" }), f("F4", "minor", 1, { path: "src/gone.ts" })];
  const report = {
    version: "test",
    promptVersion: "6",
    target: { branch: "b", base: "main", baseSha: sha, headSha: sha, rulesRef: sha, ci: "green", mergeBaseSha: sha },
    files: [{ path: "src/a.ts", status: "added", additions: 30, deletions: 0 }],
    changedLines: 30,
    lenses: [
      { lens: "correctness", harness: "claude", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 1 },
      { lens: "tests", harness: "codex", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 1 },
    ],
    findings,
    repeated: [],
    coveredByThreads: 0,
    droppedByEvidence: 0,
    verifier: { ran: true, ok: true, dropped: [], downgraded: 0 },
    verdict: { event: "request_changes", reasons: ["blocking-findings"], counts: { blocker: 1, major: 0, minor: 2, nit: 1 } },
    trust: { level: "untrusted", reasons: ["blocker-open"] },
    jobDir,
  };
  await writeFile(join(jobDir, "report.json"), JSON.stringify(report));

  store = new Store(":memory:");
  const url = "https://github.com/acme/shop/pull/7";
  reviewId = store.start({ repo: "acme-shop", number: 7, title: "Add a", url, headSha: sha });
  store.update(reviewId, { jobDir, findings: findings.length, event: "request_changes", status: "pending" });

  const pr: PullRequest = { number: 7, title: "Add a", body: "", author: "ana", authorIsBot: false, draft: false, state: "open", headSha: sha, headRef: "b", baseRef: "main", labels: [], updatedAt: "", url, fromFork: false };
  const host = {
    async getPullRequest() {
      return pr;
    },
    async postReview(_pr: PullRequest, input: PostReviewInput) {
      posted.push(input);
      return { url: `${url}#review`, event: input.event, inline: input.comments.length, movedToBody: 0 };
    },
  };
  crew = new CrewDaemon({
    dirs,
    config: parseConfig({}),
    version: "test",
    ui: createTranslator("en"),
    store,
    conformance: ConformanceStore.in(dirs.state),
    registry: new Map([["claude", {} as Harness]]),
    connect: (async (repo: unknown) => ({ repo, host, token: "t" })) as never,
  });
  server = await startApi({ crew, page: new Response("<html></html>", { headers: { "content-type": "text/html" } }), stateDir: dirs.state });
}, 30_000);

afterAll(async () => {
  await server.stop();
  await rm(home, { recursive: true, force: true });
});

const h = () => ({ authorization: `Bearer ${server.token}`, "x-crewreview": "1", "content-type": "application/json" });
const get = async (path: string) => fetch(`${server.url}${path}`, { headers: h() });
const post = async (path: string, body: unknown, method = "POST") => fetch(`${server.url}${path}`, { method, headers: h(), body: JSON.stringify(body) });

interface Preview {
  event: string;
  verdict: { event: string; reasons: string[]; counts: Record<string, number> };
  trust: { level: string };
  body: string;
  comments: { path: string; line: number; body: string }[];
  outside: { id: string }[];
}

describe("the review workflow API", () => {
  test("preview without edits is the review as written", async () => {
    const p = (await (await post(`api/inbox/r${reviewId}/preview`, {})).json()) as Preview;
    expect(p.event).toBe("request_changes");
    expect(p.comments.map((c) => [c.path, c.line])).toEqual([["src/a.ts", 10], ["src/a.ts", 3]]);
    // Not lines the diff shows: listed in the summary instead.
    expect(p.outside.map((o) => o.id).sort()).toEqual(["F3", "F4"]);
    expect(p.body).toContain("Crewreview · request changes");
  });

  test("bad edits and unknown findings are refused before anything is posted", async () => {
    const bad = await post(`api/inbox/r${reviewId}/approve`, { edits: { edit: [{ id: "F1", severity: "critical" }] } });
    expect([bad.status, ((await bad.json()) as { field: string }).field]).toEqual([400, "edits.edit.severity"]);
    const unknown = await post(`api/inbox/r${reviewId}/approve`, { edits: { drop: ["F9"] } });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unknown-finding", ids: ["F9"] });
    expect((await post(`api/inbox/r${reviewId}/preview`, { edits: { drop: ["F9"] } })).status).toBe(400);
    expect((await post("api/inbox/r999/preview", {})).status).toBe(404);
    expect((await post("api/inbox/f1/preview", {})).status).toBe(404);
    expect((await post("api/inbox/f999/approve", { edits: { drop: ["F1"] } })).status).toBe(200); // missing, as before
    expect(posted).toHaveLength(0);
    expect(store.get(reviewId)?.status).toBe("pending");
  });

  test("approve with edits posts exactly the preview, and the verdict is decided again", async () => {
    const edits = { drop: ["F1", "F3", "F4"], edit: [{ id: "F2", title: `Rename it ${leak}`, body: "Plain words.", severity: "minor" }] };
    const preview = (await (await post(`api/inbox/r${reviewId}/preview`, { edits, event: "approve" })).json()) as Preview;
    // Without the blocker the review comments (approvals are off by default); the client's word doesn't count.
    expect(preview.event).toBe("comment");
    expect(preview.verdict.counts).toEqual({ blocker: 0, major: 0, minor: 1, nit: 0 });
    expect(preview.comments).toHaveLength(1);
    expect(preview.comments[0]!.body).toContain("**Rename it [REDACTED]**");
    expect(preview.comments[0]!.body).not.toContain(leak);
    const res = await post(`api/inbox/r${reviewId}/approve`, { edits });
    expect(await res.json()).toMatchObject({ kind: "posted", event: "comment", findings: 1 });
    expect(posted).toHaveLength(1);
    expect(posted[0]!.body).toBe(preview.body);
    expect(posted[0]!.comments.map((c) => c.body)).toEqual(preview.comments.map((c) => c.body));
    expect(posted[0]!.event).toBe("comment");
    expect(store.get(reviewId)).toMatchObject({ status: "posted", findings: 1, event: "comment" });
    // What was changed is kept next to the report.
    expect(JSON.parse(await readFile(join(store.get(reviewId)!.jobDir!, "edits.json"), "utf8")).drop).toEqual(["F1", "F3", "F4"]);
  });

  test("the code around a finding at the reviewed commit, with a link to the line", async () => {
    const r = (await (await get(`api/findings/r${reviewId}/F1/context?radius=2`)).json()) as { url: string; sha: string; context: { start: number; line: number; lines: string[] } };
    expect(r.sha).toBe(sha);
    expect(r.url).toBe(`https://github.com/acme/shop/blob/${sha}/src/a.ts#L10`);
    expect(r.context).toEqual({ start: 8, line: 10, lines: ["line 8", "line 9", "line 10", "line 11", "line 12"], total: 30 } as never);
    const def = (await (await get(`api/findings/r${reviewId}/F2/context`)).json()) as { context: { lines: string[] } };
    expect(def.context.lines).toHaveLength(9); // line 3, six above cut at the top, six below
    // A path that leaves the repository never reaches git; a file that isn't there is null too.
    expect(await (await get(`api/findings/r${reviewId}/F3/context`)).json()).toMatchObject({ url: null, context: null });
    expect(await (await get(`api/findings/r${reviewId}/F4/context`)).json()).toMatchObject({ context: null });
    expect((await get(`api/findings/r${reviewId}/F9/context`)).status).toBe(404);
    expect((await get(`api/findings/r${reviewId}/..%2F..%2Fx/context`)).status).toBe(404);
  });

  test("feedback per finding: kept locally, shown on the history, counted per lens and harness", async () => {
    expect((await post(`api/findings/r${reviewId}/F1/feedback`, { value: "noise" })).status).toBe(200);
    expect((await post(`api/findings/r${reviewId}/F2/feedback`, { value: "useful" })).status).toBe(200);
    expect((await post(`api/findings/r${reviewId}/F2/feedback`, { value: "great" })).status).toBe(400);
    expect((await post(`api/findings/r${reviewId}/F9/feedback`, { value: "useful" })).status).toBe(404);
    const history = (await (await get("api/history")).json()) as { id: string; feedback?: Record<string, string> }[];
    expect(history.find((x) => x.id === `r${reviewId}`)?.feedback).toEqual({ F1: "noise", F2: "useful" });
    const sum = (await (await get("api/feedback?days=7")).json()) as { days: number; useful: number; noise: number; byLens: unknown[]; byHarness: unknown[] };
    expect([sum.days, sum.useful, sum.noise]).toEqual([7, 1, 1]);
    expect(sum.byHarness).toEqual([
      { key: "claude", useful: 0, noise: 1 },
      { key: "codex", useful: 1, noise: 0 },
    ]);
    // Taken back: with a null value or DELETE.
    expect((await post(`api/findings/r${reviewId}/F1/feedback`, { value: null })).status).toBe(200);
    expect((await post(`api/findings/r${reviewId}/F2/feedback`, {}, "DELETE")).status).toBe(200);
    expect(((await (await get("api/feedback")).json()) as { useful: number; noise: number }).useful).toBe(0);
    expect((await get("api/feedback?days=0")).status).toBe(400);
  });

  test("an agent run's steps by id, redacted, pushed over the WebSocket", async () => {
    const pushed: unknown[] = [];
    const off = crew.subscribe((e) => {
      if (e.type === "agent-event") pushed.push(e);
    });
    const job = { repo: "acme-shop", number: 7, title: "Add a", kind: "review" as const };
    const send = (e: ReviewEvent) => (crew as unknown as { onJobEvent(j: typeof job, e: ReviewEvent): void }).onJobEvent(job, e);
    send({ type: "lens-start", lens: "correctness", harness: "claude" });
    send({ type: "agent", role: "correctness", event: { type: "tool", text: `Read src/a.ts with GH_TOKEN=${leak}`, at: 1 } });
    send({ type: "agent", role: "correctness", event: { type: "text", text: "Looking at ", at: 2 } });
    send({ type: "agent", role: "correctness", event: { type: "text", text: "the loop.", at: 3 } });
    const id = encodeURIComponent("acme-shop#7:correctness");
    const live = (await (await get(`api/agents/${id}/events`)).json()) as { status: string; events: { kind: string; text: string }[] };
    expect(live.status).toBe("running");
    expect(live.events.map((e) => e.kind)).toEqual(["start", "tool", "message"]);
    expect(live.events[1]!.text).toContain("[REDACTED]");
    expect(JSON.stringify(live)).not.toContain(leak);
    expect(live.events[2]!.text).toBe("Looking at the loop.");
    send({ type: "lens-done", result: { lens: "correctness", harness: "claude", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 1 } });
    const done = (await (await get(`api/agents/${id}/events`)).json()) as { status: string; events: { kind: string }[] };
    expect(done.status).toBe("ok");
    expect(done.events.at(-1)!.kind).toBe("end");
    // Tools, the start and the end are pushed; message chunks aren't.
    expect(pushed.map((e) => (e as { event: { kind: string } }).event.kind)).toEqual(["start", "tool", "end"]);
    expect(JSON.stringify(pushed)).not.toContain(leak);
    expect((await get(`api/agents/${encodeURIComponent("nobody#1:x")}/events`)).status).toBe(404);
    off();
  });
});

describe("agent runs in memory", () => {
  test("a bounded buffer per run and a bounded number of finished runs", () => {
    const runs = new AgentRuns(3, 2);
    runs.start("a", "tests", "claude", 1);
    for (let i = 0; i < 5; i++) runs.event("a", { type: "tool", text: `t${i}`, at: 2 + i });
    runs.event("a", { type: "stderr", text: "noise" });
    expect(runs.get("a")).toMatchObject({ dropped: 3, events: [{ text: "t2" }, { text: "t3" }, { text: "t4" }] });
    runs.end("a", true, undefined, 10);
    runs.start("b", "docs", "claude");
    runs.end("b", false, "stalled");
    runs.start("c", "docs", "claude");
    runs.end("c", true);
    expect(runs.get("a")).toBeUndefined();
    expect(runs.get("b")?.events.at(-1)?.text).toBe("failed: stalled");
    // A restart under the same id retires the run before it.
    runs.start("c", "docs", "claude");
    expect(runs.get("c")?.status).toBe("running");
    // A copy: changing it changes nothing kept.
    runs.get("c")!.events.length = 0;
    expect(runs.get("c")!.events).toHaveLength(1);
    // Events for a run nobody started are dropped.
    expect(runs.event("zzz", { type: "tool", text: "x" })).toBeUndefined();
  });

  test("a long message is cut and a secret split across chunks is still redacted", () => {
    const runs = new AgentRuns();
    runs.start("a", "tests", "claude");
    runs.event("a", { type: "text", text: `token: ${leak.slice(0, 10)}` });
    runs.event("a", { type: "text", text: `${leak.slice(10)} and more` });
    const msg = runs.get("a")!.events.at(-1)!.text;
    expect(msg).not.toContain(leak.slice(10));
    runs.event("a", { type: "text", text: "x".repeat(5000) });
    for (const e of runs.get("a")!.events) expect(e.text.length).toBeLessThanOrEqual(400);
  });
});

describe("feedback in the database", () => {
  test("a database from before feedback gets its table, and its rows stay", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crewreview-fb-"));
    try {
      const path = join(dir, "state.db");
      const old = new Database(path, { create: true });
      old.exec(`CREATE TABLE reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT, repo TEXT NOT NULL, number INTEGER NOT NULL, title TEXT NOT NULL DEFAULT '', url TEXT NOT NULL DEFAULT '',
        head_sha TEXT NOT NULL, status TEXT NOT NULL, event TEXT, findings INTEGER NOT NULL DEFAULT 0, job_dir TEXT, error TEXT, posted_url TEXT,
        signature TEXT, note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
      old.exec("INSERT INTO reviews (repo, number, head_sha, status, created_at, updated_at) VALUES ('r', 1, 'abc', 'posted', 1, 1)");
      old.close();
      const s = new Store(path);
      expect(s.get(1)?.status).toBe("posted");
      s.setFeedback(1, "F1", "useful", { repo: "r", lens: "tests", harness: "claude", severity: "nit" }, 5);
      s.setFeedback(1, "F1", "noise", { repo: "r", lens: "tests", harness: "claude", severity: "nit" }, 6);
      s.setFeedback(1, "F2", "useful", { repo: "r", lens: "docs", harness: "codex", severity: "minor" }, 7);
      expect(s.feedbackOf([1, 2]).get(1)).toEqual({ F1: "noise", F2: "useful" });
      expect(s.feedbackRows({ since: 7 })).toEqual([{ lens: "docs", harness: "codex", value: "useful", at: 7 }]);
      expect(s.feedbackRows({ repo: "other" })).toEqual([]);
      s.setFeedback(1, "F1", null, { repo: "r", lens: "tests", harness: "claude", severity: "nit" });
      expect(s.feedbackOf([1]).get(1)).toEqual({ F2: "useful" });
      s.close();
      // Opening it again changes nothing.
      const again = new Store(path);
      expect(again.feedbackOf([1]).get(1)).toEqual({ F2: "useful" });
      again.close();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
