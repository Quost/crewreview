import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm, writeFile, mkdir, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMarker, type PullRequest } from "@crewreview/core";
import type { Harness, RunRequest, RunResult } from "@crewreview/harness";
import { repoRef, type HostAdapter, type PostReviewInput, type RepoRef, type Thread } from "@crewreview/hosts";
import { createTranslator } from "@crewreview/i18n";
import {
  appDirs,
  ConformanceStore,
  git,
  loadRepos,
  newRepoEntry,
  nextInterval,
  parseConfig,
  postReview,
  criteria,
  rulesFor,
  reviewPullRequest,
  JobControl,
  runCycle,
  saveRepos,
  serializeRepos,
  Store,
  type DaemonEvent,
  type LinkedRepo,
  type PrDeps,
  type PrTarget,
} from "../src/index.ts";

let root: string;
let remote: string;
let work: string;

async function sh(args: string[], cwd: string) {
  const r = await git(args, cwd);
  if (r.code !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

/** A local bare repository plays the remote; refs/pull/N/head is created like GitHub does. */
async function pushPull(n: number, branch: string) {
  const sha = await sh(["rev-parse", branch], work);
  await sh(["push", "-q", "origin", `${branch}:refs/heads/${branch}`], work);
  await sh(["update-ref", `refs/pull/${n}/head`, sha], remote);
  return sha;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "crewreview-m2-"));
  remote = join(root, "remote.git");
  work = join(root, "work");
  await sh(["init", "-q", "--bare", "-b", "main", remote], root);
  await sh(["init", "-q", "-b", "main", work], root);
  for (const [k, v] of [["user.email", "t@example.com"], ["user.name", "T"], ["commit.gpgsign", "false"], ["core.autocrlf", "false"]]) await sh(["config", k!, v!], work);
  await sh(["remote", "add", "origin", remote], work);
  await mkdir(join(work, "src"));
  await writeFile(join(work, "src", "cart.ts"), "export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\n");
  await sh(["add", "-A"], work);
  await sh(["commit", "-qm", "base"], work);
  await sh(["push", "-q", "origin", "main"], work);
  await sh(["checkout", "-qb", "discount"], work);
  await writeFile(join(work, "src", "cart.ts"), "export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\nexport const discount = (t: number, pct: number) => t - t * pct;\n");
  await sh(["commit", "-qam", "add discount"], work);
});

afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

class FakeHost implements HostAdapter {
  posted: { pr: number; input: PostReviewInput }[] = [];
  threads: Thread[] = [];
  constructor(
    readonly repo: RepoRef,
    public prs: PullRequest[],
  ) {}
  async whoami() {
    return "quost";
  }
  async listOpenPullRequests() {
    return this.prs;
  }
  async getPullRequest(n: number) {
    return this.prs.find((p) => p.number === n)!;
  }
  async listThreads() {
    return this.threads;
  }
  async listReviews() {
    return [];
  }
  async getChecks() {
    return { state: "green" as const, failing: [] };
  }
  async postReview(pr: PullRequest, input: PostReviewInput) {
    this.posted.push({ pr: pr.number, input });
    // Like a real host: the summary and every inline comment become part of the discussion.
    const n = this.posted.length;
    this.threads.push({ id: `r${n}`, resolvable: false, resolved: false, outdated: false, comments: [{ id: `r${n}`, author: "quost", authorIsBot: false, body: input.body, createdAt: "" }] });
    input.comments.forEach((c, i) =>
      this.threads.push({ id: `t${n}-${i}`, path: c.path, line: c.line, resolvable: true, resolved: false, outdated: false, comments: [{ id: `t${n}-${i}`, author: "quost", authorIsBot: false, body: c.body, createdAt: "" }] }),
    );
    return { url: `${pr.url}#review`, event: input.event, inline: input.comments.length, movedToBody: 0 };
  }
  async reply() {}
  async resolve() {}
  async permission() {
    return "write" as const;
  }
  async requestReReview() {
    return true;
  }
  asked: string[][] = [];
  async requestReviewers(_pr: PullRequest, users: string[]) {
    this.asked.push(users);
    return true;
  }
  headRefspec(n: number, local: string) {
    return `+refs/pull/${n}/head:${local}`;
  }
}

function fakeHarness(): Harness & { runs: number } {
  const h = {
    id: "claude",
    name: "Fake Claude",
    kind: "native" as const,
    capabilities: { readOnly: "enforced" as const, write: false, streaming: false, costReport: false, modelSelect: false },
    runs: 0,
    async detect() {
      return { installed: true, version: "test" };
    },
    async run(req: { prompt: string }): Promise<RunResult> {
      h.runs++;
      if (req.prompt.includes("You are the verifier")) return { ok: true, text: '{"decisions":[{"id":"F1","action":"confirm","reason":"pct is a fraction"}]}', exitCode: 0, durationMs: 1 };
      if (req.prompt.includes("Correctness reviewer")) {
        return { ok: true, text: JSON.stringify({ findings: [{ path: "src/cart.ts", line: 2, severity: "major", title: "discount accepts pct above 1", body: "A pct of 20 gives a negative total.", scenario: "A cart of 100 with pct 20 totals -1900.", confidence: "high" }] }), exitCode: 0, durationMs: 1 };
      }
      return { ok: true, text: '{"findings":[]}', exitCode: 0, durationMs: 1 };
    },
  };
  return h;
}

function pr(n: number, sha: string, p: Partial<PullRequest> = {}): PullRequest {
  return { number: n, title: "Add discount", body: "Adds a discount helper.", author: "ana", authorIsBot: false, draft: false, state: "open", headSha: sha, headRef: "discount", baseRef: "main", labels: [], updatedAt: "", url: `https://example.test/acme/shop/pull/${n}`, fromFork: false, ...p };
}

async function setup(mode: "inbox" | "auto") {
  const home = await mkdtemp(join(root, "home-"));
  const dirs = appDirs({ CREWREVIEW_HOME: home });
  const ref: RepoRef = { ...repoRef("github", "example.test", "acme/shop"), cloneUrl: remote };
  const repo: LinkedRepo = { ...newRepoEntry(ref, { review: { mode } }), ref };
  const config = parseConfig({ review: { settle: "0s", lenses: ["correctness", "tests"] }, schedule: { maxReviewsPerCycle: 5 } });
  const store = new Store(":memory:");
  const harness = fakeHarness();
  const d: PrDeps = { dirs, config, store, conformance: ConformanceStore.in(dirs.state), registry: new Map([["claude", harness]]), version: "test", ui: createTranslator("en") };
  return { d, repo, ref, store, harness, dirs };
}

describe("repos file", () => {
  test("round-trips through TOML and validates", async () => {
    const dir = await mkdtemp(join(root, "repos-"));
    const path = join(dir, "repos.toml");
    const e = newRepoEntry(repoRef("gitlab", "gitlab.com", "group/sub/app"), { review: { mode: "auto", authors: "all", commentLanguage: "pt-BR" } });
    await saveRepos(path, [e]);
    expect(serializeRepos([e])).toContain('[repo.review]\nmode = "auto"');
    const back = await loadRepos(path);
    expect(back[0]).toMatchObject({ id: "group-sub-app", review: { mode: "auto", authors: "all", commentLanguage: "pt-BR" } });
    expect(back[0]!.ref.apiBase).toBe("https://gitlab.com/api/v4");
    await writeFile(path, '[[repo]]\nid = "x"\nurl = "https://github.com/a/b"\n[repo.review]\nmode = "sometimes"\n');
    await expect(loadRepos(path)).rejects.toThrow();
  });
});

describe("schedule", () => {
  test("peak hours on weekdays, the long interval otherwise", () => {
    const c = parseConfig({ schedule: { interval: "3m", offHoursInterval: "20m", peakHours: "8-19" } });
    expect(nextInterval(c, new Date(2026, 10, 18, 10))).toBe(3 * 60_000); // Wednesday 10:00
    expect(nextInterval(c, new Date(2026, 10, 18, 22))).toBe(20 * 60_000);
    expect(nextInterval(c, new Date(2026, 10, 21, 10))).toBe(20 * 60_000); // Saturday
  });
});

describe("pull request reviews end to end (fake host, real git, fake agents)", () => {
  test("inbox mode: review waits, approval posts inline + summary with markers, the next cycle skips it", async () => {
    const sha = await pushPull(1, "discount");
    const { d, repo, ref, store, harness } = await setup("inbox");
    const host = new FakeHost(ref, [pr(1, sha), pr(2, sha, { author: "quost" }), pr(3, sha, { draft: true })]);
    const target: PrTarget = { repo, host, token: "t" };
    const outcome = await reviewPullRequest(d, target, 1, "inbox");
    expect(outcome.kind).toBe("pending");
    expect(host.posted).toHaveLength(0);
    const row = store.inbox()[0]!;
    expect(row).toMatchObject({ repo: repo.id, number: 1, headSha: sha, status: "pending", findings: 1, event: "comment" });
    const ctx = join(row.jobDir!, "ctx");
    expect(await readFile(join(ctx, "pr.md"), "utf8")).toContain("Adds a discount helper.");
    expect(await readFile(join(ctx, "checks.md"), "utf8")).toContain("State: green");

    // Two approvals at once (a double click, the dashboard and the terminal): one posts, the other finds it taken.
    const [posted, twice] = await Promise.all([postReview(d, target, row.id), postReview(d, target, row.id)]);
    expect(posted).toMatchObject({ kind: "posted", event: "comment" });
    expect(twice).toMatchObject({ kind: "failed", error: "this review is already being posted" });
    expect(host.posted).toHaveLength(1);
    const sent = host.posted[0]!.input;
    expect(sent.comments).toHaveLength(1);
    expect(sent.comments[0]).toMatchObject({ path: "src/cart.ts", line: 2 });
    expect(parseMarker(sent.comments[0]!.body)?.kind).toBe("finding");
    expect(parseMarker(sent.body)).toMatchObject({ kind: "review", ref: sha });
    expect(sent.body).toContain("[Crewreview](https://crewreview.pururucos.com.br/?ref=github)");
    expect(store.get(row.id)?.status).toBe("posted");

    // A forced re-review finds the same problem: it isn't posted again, but it still decides the verdict.
    const forced = await reviewPullRequest(d, target, 1, "dry-run", { force: true });
    expect(forced.kind).toBe("dry-run");
    const rep = (forced as { report: { findings: unknown[]; repeated: { title: string }[]; verdict: { counts: { major: number } } } }).report;
    expect(rep.findings).toHaveLength(0);
    expect(rep.repeated.map((f) => f.title)).toEqual(["discount accepts pct above 1"]);
    expect(rep.verdict.counts.major).toBe(1);

    // Same head again: the marker on the host says it's done, no agent runs.
    const before = harness.runs;
    const again = await reviewPullRequest(d, target, 1, "inbox");
    expect(again).toMatchObject({ kind: "skipped", reason: "already-on-host" });
    expect(harness.runs).toBe(before);
  }, 60_000);

  test("review.requestSelf = on-start asks the host once per head, and the crew review goes on", async () => {
    const { d, repo, ref } = await setup("inbox");
    d.config = parseConfig({ review: { settle: "0s", lenses: ["correctness", "tests"], requestSelf: "on-start" } });
    const sha1 = await pushPull(8, "discount");
    const host = new FakeHost(ref, [pr(8, sha1)]);
    const target: PrTarget = { repo, host, token: "t" };
    expect((await reviewPullRequest(d, target, 8, "inbox")).kind).toBe("pending");
    expect(host.asked).toEqual([["quost"]]);
    // The same head reviewed again (forced): not asked twice.
    await reviewPullRequest(d, target, 8, "inbox", { force: true });
    expect(host.asked).toHaveLength(1);
    // A push is a new head: asked again.
    await writeFile(join(work, "src", "cart.ts"), "export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\nexport const discount = (t: number, pct: number) => t - t * Math.min(pct, 1) - 0;\n");
    await sh(["commit", "-qam", "again"], work);
    const sha2 = await pushPull(8, "discount");
    host.prs = [pr(8, sha2)];
    await reviewPullRequest(d, target, 8, "inbox");
    expect(host.asked).toHaveLength(2);
  }, 60_000);

  test("auto mode posts at once; a push that only merges the base is skipped; a stale inbox item is refused", async () => {
    const { d, repo, ref, store } = await setup("auto");
    const sha1 = await pushPull(5, "discount");
    const host = new FakeHost(ref, [pr(5, sha1)]);
    const target: PrTarget = { repo, host, token: "t" };
    expect((await reviewPullRequest(d, target, 5, "auto")).kind).toBe("posted");

    // main moves and is merged into the branch: the branch's own lines are the same.
    await sh(["checkout", "-q", "main"], work);
    await writeFile(join(work, "README.md"), "# shop\n");
    await sh(["add", "-A"], work);
    await sh(["commit", "-qm", "docs"], work);
    await sh(["push", "-q", "origin", "main"], work);
    await sh(["checkout", "-q", "discount"], work);
    await sh(["merge", "-q", "--no-edit", "main"], work);
    const sha2 = await pushPull(5, "discount");
    host.prs = [pr(5, sha2)];
    host.threads = []; // pretend the host lost our marker, so only the signature check can catch it
    expect(await reviewPullRequest(d, target, 5, "auto")).toMatchObject({ kind: "skipped", reason: "merge-only" });

    // A real change, reviewed into the inbox, then another push before approval.
    await writeFile(join(work, "src", "cart.ts"), "export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);\nexport const discount = (t: number, pct: number) => t - t * Math.min(pct, 1);\n");
    await sh(["commit", "-qam", "clamp pct"], work);
    const sha3 = await pushPull(5, "discount");
    host.prs = [pr(5, sha3)];
    const pending = await reviewPullRequest(d, target, 5, "inbox");
    expect(pending.kind).toBe("pending");
    const id = (pending as { reviewId: number }).reviewId;
    const report = JSON.parse(await readFile(join(store.get(id)!.jobDir!, "report.json"), "utf8"));
    expect(report.delta).toBe(sha1); // delta from the last posted review
    host.prs = [pr(5, "0000000000000000000000000000000000000000")];
    expect(await postReview(d, target, id)).toMatchObject({ kind: "stale" });
    expect(store.get(id)?.status).toBe("stale");
  }, 60_000);

  test("a review account posts the review, and one without a token never falls back to you", async () => {
    const sha = await pushPull(20, "discount");
    const { d, repo, ref, store } = await setup("inbox");
    // Your own pull request: the crew knows you through your login, and the bot posts.
    const you = new FakeHost(ref, [pr(20, sha, { author: "quost" })]);
    const bot = new FakeHost(ref, [pr(20, sha, { author: "quost" })]);
    const own = { ...repo, review: { ...repo.review, authors: "all" as const, account: "quost-bot" } };
    expect((await reviewPullRequest(d, { repo: own, host: you, token: "t" }, 20, "inbox")).kind).toBe("pending");
    const row = store.inbox().find((r) => r.number === 20)!;

    const broken = await postReview(d, { repo: own, host: you, token: "t", poster: { error: "can't post as quost-bot: not signed in" } }, row.id);
    expect(broken).toMatchObject({ kind: "failed", error: "can't post as quost-bot: not signed in" });
    expect(you.posted).toHaveLength(0);
    expect(store.get(row.id)?.status).toBe("pending"); // still in the inbox, to retry

    expect(await postReview(d, { repo: own, host: you, token: "t", poster: bot }, row.id)).toMatchObject({ kind: "posted" });
    expect(bot.posted.map((x) => x.pr)).toEqual([20]);
    expect(you.posted).toHaveLength(0);
  });

  test("runCycle respects eligibility and the per-cycle limit", async () => {
    const { d, repo, ref } = await setup("inbox");
    const sha = await pushPull(12, "discount");
    const host = new FakeHost(ref, [pr(10, sha, { author: "quost" }), pr(11, sha, { labels: ["no-ai-review"] }), pr(12, sha)]);
    const events: DaemonEvent[] = [];
    const cycle = await runCycle(d, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
    expect(cycle).toEqual({ reviewed: 1, waiting: 0 });
    expect(events.filter((e) => e.type === "skip").map((e) => (e as { reason: string }).reason)).toEqual(["label"]);
    expect(events.find((e) => e.type === "outcome")).toMatchObject({ number: 12, outcome: { kind: "pending" } });
  }, 60_000);

  test("a skip is reported once per commit and reason; a change too large is skipped once, not failed", async () => {
    const { d, repo, ref } = await setup("inbox");
    const sha = await pushPull(16, "discount");
    // A branch that changes three lines, over a limit of one.
    await sh(["checkout", "-qB", "big", "main"], work);
    await writeFile(join(work, "src", "big.ts"), "export const a = 1;\nexport const b = 2;\nexport const c = 3;\n");
    await sh(["add", "."], work);
    await sh(["commit", "-qm", "big"], work);
    await sh(["checkout", "-q", "discount"], work);
    const big = await pushPull(17, "big");
    const host = new FakeHost(ref, [pr(16, sha, { draft: true }), pr(17, big)]);
    const deps = { ...d, config: { ...d.config, limits: { ...d.config.limits, maxDiffLines: 1 } }, skipsSaid: new Map<string, string>() };
    const first: DaemonEvent[] = [];
    await runCycle(deps, [repo], (e) => first.push(e), Date.now, async () => ({ repo, host, token: "t" }));
    expect(first.filter((e) => e.type === "skip").map((e) => (e as { number: number }).number)).toEqual([16]);
    expect(first.find((e) => e.type === "outcome")).toMatchObject({ number: 17, outcome: { kind: "skipped", reason: "too-large", limit: 1 } });
    const second: DaemonEvent[] = [];
    await runCycle(deps, [repo], (e) => second.push(e), Date.now, async () => ({ repo, host, token: "t" }));
    // The draft was already said; the large one isn't tried again on the same commit.
    expect(second.filter((e) => e.type === "skip" || e.type === "outcome")).toEqual([]);
  }, 60_000);

  test("a pull request pushed yesterday doesn't wait to settle when the crew first sees it; one pushed now does", async () => {
    const { d, repo, ref } = await setup("inbox");
    const sha = await pushPull(14, "discount");
    await pushPull(15, "discount");
    const now = Date.now();
    const config = { ...d.config, review: { ...d.config.review, settle: 5 * 60_000 } };
    const host = new FakeHost(ref, [pr(14, sha, { updatedAt: new Date(now - 86_400_000).toISOString() }), pr(15, sha, { updatedAt: new Date(now - 30_000).toISOString() })]);
    const events: DaemonEvent[] = [];
    await runCycle({ ...d, config }, [repo], (e) => events.push(e), () => now, async () => ({ repo, host, token: "t" }));
    const skips = events.filter((e) => e.type === "skip") as { number: number; reason: string }[];
    expect(skips.map((e) => [e.number, e.reason])).toEqual([[15, "settling"]]);
    expect(events.find((e) => e.type === "outcome")).toMatchObject({ number: 14 });
  }, 60_000);
});


describe("cancelling, hands-off and the order of the reviews", () => {
  test("a cancelled review kills the agents, isn't a failed run, and isn't started again on the same commit", async () => {
    const sha = await pushPull(40, "discount");
    const { d, repo, ref, store } = await setup("inbox");
    let started: () => void = () => {};
    const began = new Promise<void>((r) => (started = r));
    let killed = 0;
    const waiting = {
      ...fakeHarness(),
      async run(req: { signal?: AbortSignal }): Promise<RunResult> {
        started();
        await new Promise<void>((resolve) => (req.signal?.aborted ? resolve() : req.signal?.addEventListener("abort", () => resolve(), { once: true })));
        killed++;
        return { ok: false, text: "", exitCode: null, durationMs: 1, failure: "aborted", error: "aborted" };
      },
    };
    const control = new JobControl();
    const deps: PrDeps = { ...d, registry: new Map([["claude", waiting as never]]), control };
    const host = new FakeHost(ref, [pr(40, sha)]);
    const target: PrTarget = { repo, host, token: "t" };

    const running = reviewPullRequest(deps, target, 40, "inbox");
    await began;
    expect(control.cancel(repo.id, 40)).toBe(1);
    const outcome = await running;

    expect(outcome).toMatchObject({ kind: "cancelled" });
    expect(killed).toBeGreaterThan(0);
    const row = store.get((outcome as { reviewId: number }).reviewId)!;
    expect(row).toMatchObject({ status: "cancelled", error: null });
    expect(store.failures(repo.id, 40, sha)).toBe(0);
    expect(store.inbox()).toEqual([]);
    expect(host.posted).toEqual([]);
    expect(control.running(repo.id, 40)).toBe(false);

    // The same commit isn't reviewed again by itself; a new one is.
    const events: DaemonEvent[] = [];
    const harness = fakeHarness();
    await runCycle({ ...d, registry: new Map([["claude", harness]]) }, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
    expect(harness.runs).toBe(0);
    expect(events.filter((e) => e.type === "start")).toEqual([]);
    host.prs = [pr(40, "b".repeat(40))];
    await runCycle({ ...d, registry: new Map([["claude", harness]]) }, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
    expect(events.filter((e) => e.type === "start")).toHaveLength(1);
  }, 60_000);

  test("a cancel that comes while the post is on its way is refused, and a failed post stays a failure", async () => {
    const sha = await pushPull(42, "discount");
    const { d, repo, ref, store, harness } = await setup("auto");
    const control = new JobControl();
    let stopped = -1;
    class Failing extends FakeHost {
      override async postReview(): Promise<never> {
        // Asked for while the post runs: too late to take back.
        stopped = control.cancel(repo.id, 42);
        throw new Error("the host said no");
      }
    }
    const host = new Failing(ref, [pr(42, sha)]);
    const outcome = await reviewPullRequest({ ...d, registry: new Map([["claude", harness]]), control }, { repo, host, token: "t" }, 42, "auto");
    expect(stopped).toBe(0);
    // The failure is reported as it is, and counts against the commit.
    expect(outcome).toMatchObject({ kind: "failed", error: "the host said no" });
    expect(store.get((outcome as { reviewId: number }).reviewId)).toMatchObject({ status: "failed" });
    expect(store.failures(repo.id, 42, sha)).toBe(1);
  }, 60_000);

  test("a cancel that comes as the run ends stops it before anything is posted or parked", async () => {
    const sha = await pushPull(43, "discount");
    const { d, repo, ref, store, harness } = await setup("auto");
    const control = new JobControl();
    // The last agent answers fine, and you cancel at that moment.
    const late = {
      ...harness,
      async run(req: RunRequest): Promise<RunResult> {
        const r = await harness.run(req);
        if (req.prompt.includes("You are the verifier")) control.cancel(repo.id, 43);
        return r;
      },
    };
    const host = new FakeHost(ref, [pr(43, sha)]);
    const outcome = await reviewPullRequest({ ...d, registry: new Map([["claude", late as never]]), control }, { repo, host, token: "t" }, 43, "auto");
    expect(outcome).toMatchObject({ kind: "cancelled" });
    expect(host.posted).toEqual([]);
    expect(store.get((outcome as { reviewId: number }).reviewId)).toMatchObject({ status: "cancelled", error: null });
    expect(store.failures(repo.id, 43, sha)).toBe(0);
  }, 60_000);

  test("hands-off is checked again just before each review: marked or labelled while an earlier one ran", async () => {
    const shaA = await pushPull(44, "discount");
    const shaB = await pushPull(45, "discount");
    const shaC = await pushPull(46, "discount");
    const { d, repo, ref, store, harness } = await setup("inbox");
    const config = parseConfig({ review: { settle: "0s", lenses: ["correctness"] }, schedule: { maxReviewsPerCycle: 5, parallelReviews: 1 } });
    const host = new FakeHost(ref, [pr(44, shaA), pr(45, shaB), pr(46, shaC)]);
    // While the first review runs, you mark #45 in the dashboard and put the skip label on #46 at the host.
    const during = {
      ...harness,
      async run(req: RunRequest): Promise<RunResult> {
        store.setHandsOff(repo.id, 45, true);
        host.prs = host.prs.map((p) => (p.number === 46 ? { ...p, labels: ["crewreview:skip"] } : p));
        return harness.run(req);
      },
    };
    const events: DaemonEvent[] = [];
    const r = await runCycle({ ...d, config, registry: new Map([["claude", during as never]]), skipsSaid: new Map() }, [repo], (e) => events.push(e), () => 10_000, async () => ({ repo, host, token: "t" }));
    expect(events.filter((e) => e.type === "start").map((e) => (e as { number: number }).number)).toEqual([44]);
    expect(events.filter((e) => e.type === "skip")).toMatchObject([{ number: 45, reason: "hands-off" }, { number: 46, reason: "label" }]);
    expect(r).toMatchObject({ reviewed: 1, waiting: 0 });
  }, 120_000);

  describe("review criteria", () => {
    test("a repository's own criteria win over the global ones; unset ones follow them", async () => {
      const { repo } = await setup("inbox");
      const config = parseConfig({ review: { ci: "passing", conflicts: "skip", trigger: "asked", askLabel: "ai" } });
      expect(rulesFor(repo, config)).toMatchObject({ ci: "passing", conflicts: "skip", trigger: "asked", askLabel: "ai" });
      const own = { ...repo, review: { ...repo.review, ci: "any" as const, trigger: "all" as const, askLabel: "bot" } };
      expect(rulesFor(own, config)).toMatchObject({ ci: "any", conflicts: "skip", trigger: "all", askLabel: "bot" });
      expect(rulesFor(repo, parseConfig({}))).toMatchObject({ ci: "any", conflicts: "review", trigger: "all", askLabel: "crewreview" });
    });

    test("the daemon asks for CI when ci needs it, even with no wait for running CI", async () => {
      const sha = await pushPull(70, "discount");
      const { d, repo, ref } = await setup("inbox");
      const config = parseConfig({ review: { settle: "0s", ciMaxWait: "0s", ci: "not-failing", lenses: ["correctness"] } });
      const host = new FakeHost(ref, [pr(70, sha)]);
      host.getChecks = (async () => ({ state: "red", failing: [] })) as never;
      const events: DaemonEvent[] = [];
      await runCycle({ ...d, config, skipsSaid: new Map() }, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
      expect(events.filter((e) => e.type === "skip")).toMatchObject([{ number: 70, reason: "ci-failing" }]);
      expect(events.some((e) => e.type === "start")).toBe(false);
    });

    test("a pull request nobody asked for is skipped; a conflicting one too when conflicts = skip", async () => {
      const sha = await pushPull(71, "discount");
      const { d, repo, ref } = await setup("inbox");
      const config = parseConfig({ review: { settle: "0s", trigger: "asked", conflicts: "skip", lenses: ["correctness"] } });
      const host = new FakeHost(ref, [pr(71, sha), pr(72, sha, { conflicts: true, requestedReviewers: ["Quost"] }), pr(73, sha, { requestedReviewers: ["quost"] })]);
      const events: DaemonEvent[] = [];
      await runCycle({ ...d, config, skipsSaid: new Map() }, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
      expect(events.filter((e) => e.type === "skip").map((e) => [(e as { number: number }).number, (e as { reason: string }).reason])).toEqual([[71, "not-asked"], [72, "conflicts"]]);
      expect(events.filter((e) => e.type === "start").map((e) => (e as { number: number }).number)).toEqual([73]);
    }, 60_000);

    test("review now: the daemon starts that pull request first, past settling, and the ask is used up", async () => {
      const sha = await pushPull(74, "discount");
      await pushPull(75, "discount");
      const { d, repo, ref, store } = await setup("inbox");
      // A long settle time: nothing is due, except what you asked for now.
      const config = parseConfig({ review: { settle: "10h", lenses: ["correctness"] }, schedule: { maxReviewsPerCycle: 5, parallelReviews: 1 } });
      const host = new FakeHost(ref, [pr(74, sha, { createdAt: new Date(2026, 0, 1).toISOString() }), pr(75, sha, { createdAt: new Date(2026, 0, 2).toISOString() })]);
      store.setReviewNow(repo.id, 75, sha);
      const events: DaemonEvent[] = [];
      await runCycle({ ...d, config, skipsSaid: new Map() }, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
      expect(events.filter((e) => e.type === "start").map((e) => (e as { number: number }).number)).toEqual([75]);
      expect(events.filter((e) => e.type === "skip")).toMatchObject([{ number: 74, reason: "settling" }]);
      expect(store.reviewNowSha(repo.id, 75)).toBeUndefined();
    }, 60_000);

    test("the API validates the criteria it is sent", () => {
      expect(criteria(undefined)).toEqual({ values: {} });
      expect(criteria({ ci: "passing", conflicts: "skip", trigger: "asked", askLabel: " ai " })).toEqual({ values: { ci: "passing", conflicts: "skip", trigger: "asked", askLabel: "ai" } });
      expect(criteria({ ci: null, askLabel: "" })).toEqual({ values: { ci: null, askLabel: null } });
      expect(criteria({ ci: "green" })).toEqual({ error: "review.ci" });
      expect(criteria({ conflicts: true })).toEqual({ error: "review.conflicts" });
      expect(criteria({ trigger: "some" })).toEqual({ error: "review.trigger" });
      expect(criteria({ askLabel: "a\nb" })).toEqual({ error: "review.askLabel" });
      expect(criteria({ askLabel: 3 })).toEqual({ error: "review.askLabel" });
    });
  });

  describe("parallel reviews share the crew's agent slots", () => {
    /** Wraps the fake agents: each run takes a while, and the runs in flight (overall and per pull request) are counted. */
    function watched(inner: Harness, delay = 25, hold?: { pr: number; until: number }) {
      const w = { active: 0, peak: 0, byPr: new Map<number, { first: number; last: number }>(), order: [] as number[] };
      const h = {
        ...inner,
        async run(req: RunRequest): Promise<RunResult> {
          const n = Number(/-(\d+)-\d{4}-/.exec(req.cwd ?? "")?.[1]);
          w.active++;
          w.peak = Math.max(w.peak, w.active);
          const t = w.byPr.get(n) ?? { first: Date.now(), last: 0 };
          w.byPr.set(n, t);
          if (!w.order.includes(n)) w.order.push(n);
          await new Promise((r) => setTimeout(r, delay));
          // A slow runner may finish one review before the next reaches an agent: hold it until the other one has.
          for (let i = 0; hold && n === hold.pr && !w.byPr.has(hold.until) && i < 500; i++) await new Promise((r) => setTimeout(r, 10));
          const r = await inner.run(req);
          t.last = Date.now();
          w.active--;
          return r;
        },
      };
      return { w, h: h as never };
    }
    const run = async (schedule: Record<string, unknown>, limits: Record<string, unknown>, numbers: number[], hold?: { pr: number; until: number }) => {
      const sha = await pushPull(numbers[0]!, "discount");
      for (const n of numbers.slice(1)) await pushPull(n, "discount");
      const { d, repo, ref, harness } = await setup("inbox");
      const config = parseConfig({ review: { settle: "0s", lenses: ["correctness", "tests", "security"] }, schedule: { maxReviewsPerCycle: 10, ...schedule }, limits });
      // The first in the queue is the slowest to look up: starts must still happen in queue order.
      class Slow extends FakeHost {
        override async getPullRequest(n: number) {
          await new Promise((r) => setTimeout(r, (numbers.length - numbers.indexOf(n)) * 15));
          return super.getPullRequest(n);
        }
      }
      const host = new Slow(ref, numbers.map((n, i) => pr(n, sha, { createdAt: new Date(2026, 0, 1 + i).toISOString() })));
      const { w, h } = watched(harness, 25, hold);
      const events: DaemonEvent[] = [];
      const r = await runCycle({ ...d, config, registry: new Map([["claude", h]]), skipsSaid: new Map() }, [repo], (e) => events.push(e), () => Date.now() + 3_600_000, async () => ({ repo, host, token: "t" }));
      return { w, events, r };
    };

    test("two reviews overlap, and they start in queue order", async () => {
      const { w, events, r } = await run({ parallelReviews: 2 }, { maxConcurrentAgents: 8 }, [60, 61, 62], { pr: 60, until: 61 });
      expect(r).toEqual({ reviewed: 3, waiting: 0 });
      // Each one really ran: two fetches into the same mirror at once used to fail on its ref locks.
      expect(events.filter((e) => e.type === "outcome").map((e) => (e as { outcome: { kind: string } }).outcome.kind)).not.toContain("failed");
      expect(events.filter((e) => e.type === "start").map((e) => (e as { number: number }).number)).toEqual([60, 61, 62]);
      // The two that start together reach their first agent in whichever order their look-ups end; the third waits for a slot.
      expect(w.order.slice(0, 2).sort()).toEqual([60, 61]);
      expect(w.order[2]).toBe(62);
      const a = w.byPr.get(60)!;
      const b = w.byPr.get(61)!;
      expect(b.first).toBeLessThan(a.last); // 61 began before 60 ended
      expect(events.filter((e) => e.type === "outcome")).toHaveLength(3);
    }, 120_000);

    test("the agent cap holds across all the reviews at once", async () => {
      const { w, r } = await run({ parallelReviews: 3 }, { maxConcurrentAgents: 2 }, [63, 64, 65]);
      expect(r.reviewed).toBe(3);
      expect(w.peak).toBe(2);
    }, 120_000);

    test("with one review at a time nothing overlaps", async () => {
      const { w, r } = await run({ parallelReviews: 1 }, { maxConcurrentAgents: 8 }, [66, 67]);
      expect(r.reviewed).toBe(2);
      expect(w.byPr.get(67)!.first).toBeGreaterThanOrEqual(w.byPr.get(66)!.last);
    }, 120_000);
  });

  test("the hands-off label of a repository is attend.skipLabels, whatever review.skipLabels was saved with", async () => {
    const sha = await pushPull(47, "discount");
    const { d, repo, ref, harness } = await setup("inbox");
    // A repos.toml written before the label existed carries its own review.skipLabels.
    const old = { ...repo, review: { ...repo.review, skipLabels: ["no-ai-review"] } };
    const host = new FakeHost(ref, [pr(47, sha, { labels: ["crewreview:skip"] })]);
    const events: DaemonEvent[] = [];
    await runCycle({ ...d, skipsSaid: new Map() }, [old], (e) => events.push(e), Date.now, async () => ({ repo: old, host, token: "t" }));
    expect(events.filter((e) => e.type === "skip")).toMatchObject([{ number: 47, reason: "label" }]);
    expect(harness.runs).toBe(0);
    // Its own label for this repository is the one that counts.
    const own = { ...old, attend: { ...old.attend, skipLabels: ["parked"] } };
    host.prs = [pr(47, sha, { labels: ["parked"] })];
    const again: DaemonEvent[] = [];
    await runCycle({ ...d, skipsSaid: new Map() }, [own], (e) => again.push(e), Date.now, async () => ({ repo: own, host, token: "t" }));
    expect(again.filter((e) => e.type === "skip")).toMatchObject([{ number: 47, reason: "label" }]);
    expect(harness.runs).toBe(0);
  }, 60_000);

  test("a pull request marked hands-off is not reviewed, said once, and is reviewed when unmarked", async () => {
    const sha = await pushPull(41, "discount");
    const { d, repo, ref, store, harness } = await setup("inbox");
    const host = new FakeHost(ref, [pr(41, sha)]);
    const deps = { ...d, skipsSaid: new Map<string, string>() };
    const cycle = async () => {
      const events: DaemonEvent[] = [];
      await runCycle(deps, [repo], (e) => events.push(e), Date.now, async () => ({ repo, host, token: "t" }));
      return events.filter((e) => e.type === "skip" || e.type === "start");
    };
    store.setHandsOff(repo.id, 41, true);
    expect(await cycle()).toMatchObject([{ type: "skip", number: 41, reason: "hands-off" }]);
    expect(await cycle()).toEqual([]);
    expect(harness.runs).toBe(0);
    store.setHandsOff(repo.id, 41, false);
    host.prs = [pr(41, sha, { labels: ["crewreview:skip"] })]; // the label every repository skips by default
    expect(await cycle()).toMatchObject([{ type: "skip", reason: "label" }]);
    host.prs = [pr(41, sha)];
    expect(await cycle()).toMatchObject([{ type: "start", number: 41 }]);
  }, 60_000);

  test("reviews follow the order of the setting; a stack still goes bottom up", async () => {
    const shas = new Map([[31, await pushPull(31, "discount")], [32, await pushPull(32, "discount")], [33, await pushPull(33, "discount")]]);
    // Opened (first seen) in the order 31, 32, 33; last touched in the order 32, 33, 31.
    const opened = new Map([[31, 1000], [32, 2000], [33, 3000]]);
    const updated = new Map([[31, 300], [32, 100], [33, 200]]);
    const started = async (order: string, tweak: (p: PullRequest) => PullRequest = (p) => p) => {
      const { d, repo, ref, store } = await setup("inbox");
      for (const [n, t] of opened) store.firstSeen(repo.id, n, shas.get(n)!, t);
      const host = new FakeHost(ref, [31, 32, 33].map((n) => tweak(pr(n, shas.get(n)!, { updatedAt: new Date(updated.get(n)!).toISOString() }))));
      const config = parseConfig({ review: { settle: "0s", lenses: ["correctness"] }, schedule: { maxReviewsPerCycle: 5, order } });
      const events: DaemonEvent[] = [];
      await runCycle({ ...d, config }, [repo], (e) => events.push(e), () => 10_000, async () => ({ repo, host, token: "t" }));
      return events.filter((e) => e.type === "start").map((e) => (e as { number: number }).number);
    };
    expect(await started("oldest")).toEqual([31, 32, 33]);
    expect(await started("newest")).toEqual([33, 32, 31]);
    expect(await started("stale")).toEqual([32, 33, 31]);
    expect(await started("recent")).toEqual([31, 33, 32]);
    // 32 sits on 31's branch: newest first would put 33 and 32 ahead, but 31 still goes before 32.
    const onTop = (p: PullRequest) => (p.number === 31 ? { ...p, headRef: "base-branch" } : p.number === 32 ? { ...p, baseRef: "base-branch" } : p);
    expect(await started("newest", onTop)).toEqual([33, 31, 32]);
    // The host's creation time wins over when the crew first saw the head: #33 was opened first.
    const day = 86_400_000;
    const opening = (p: PullRequest) => ({ ...p, createdAt: new Date(Date.now() - (p.number - 30) * 10 * day).toISOString() });
    const reversed = (p: PullRequest) => ({ ...p, createdAt: new Date(Date.now() - (34 - p.number) * 10 * day).toISOString() });
    expect(await started("oldest", opening)).toEqual([33, 32, 31]);
    expect(await started("oldest", reversed)).toEqual([31, 32, 33]);
    expect(await started("newest", opening)).toEqual([31, 32, 33]);
  }, 120_000);
});
