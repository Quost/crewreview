import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTranslator } from "@crewreview/i18n";
import { repoRef } from "@crewreview/hosts";
import type { PullRequest } from "@crewreview/core";
import { appDirs, ConformanceStore, CrewDaemon, newRepoEntry, parseConfig, reposFile, ReviewQueue, saveRepos, startApi, Store, type PrDeps } from "../src/index.ts";
import { decideReview } from "@crewreview/core";
import { decidePull, decisionInput, startOrder } from "../src/decide.ts";
import { rulesFor } from "../src/daemon.ts";

const NOW = Date.parse("2026-06-01T12:00:00Z");
const ago = (min: number) => new Date(NOW - min * 60_000).toISOString();

const pr = (number: number, p: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `PR ${number}`,
  body: "",
  author: "ana",
  authorIsBot: false,
  draft: false,
  state: "open",
  headSha: `sha${number}`,
  headRef: `b${number}`,
  baseRef: "main",
  labels: [],
  updatedAt: ago(120),
  createdAt: ago(1000 - number),
  url: `https://github.com/acme/shop/pull/${number}`,
  fromFork: false,
  ...p,
});

function fake(slug: string, pulls: PullRequest[], ci: Record<number, string> = {}) {
  const ref = repoRef("github", "github.com", slug);
  const repo = { ...newRepoEntry(ref, { review: { mode: "inbox" } }), ref };
  const calls = { list: 0, checks: 0 };
  const host = {
    whoami: async () => "crew",
    listOpenPullRequests: async () => (calls.list++, pulls),
    getPullRequest: async (n: number) => pulls.find((x) => x.number === n)!,
    getChecks: async (p: PullRequest) => (calls.checks++, { state: ci[p.number] ?? "green", failing: [] }),
  };
  return { repo, host, calls };
}

function setup(config = {}) {
  const store = new Store(":memory:");
  const d = { config: parseConfig({ review: { settle: "3m" }, ...config }), store } as unknown as PrDeps;
  return { d, store };
}

const opts = (hosts: ReturnType<typeof fake>[], extra: { reviewing?: (r: string, n: number) => boolean; now?: number } = {}) => ({
  now: extra.now ?? NOW,
  connectTo: async (r: { id: string }) => ({ repo: hosts.find((h) => h.repo.id === r.id)!.repo, host: hosts.find((h) => h.repo.id === r.id)!.host as never, token: "t" }),
  listOrg: async () => [],
  reviewing: extra.reviewing ?? (() => false),
});

describe("GET /api/reviews: the review queue", () => {
  test("says what the crew does with each pull request, and why", async () => {
    const shop = fake("acme/shop", [
      pr(1), // oldest eligible
      pr(2, { draft: true }),
      pr(3, { updatedAt: ago(1) }), // pushed a minute ago: settling
      pr(4, { authorIsBot: true, author: "dependabot[bot]" }),
      pr(5, { labels: ["no-ai-review"] }),
      pr(6), // reviewed
      pr(7), // running
      pr(8, { conflicts: true }),
      pr(9, { author: "crew" }),
    ]);
    const { d, store } = setup();
    store.setHandsOff(shop.repo.id, 8, true);
    const id = store.start({ repo: shop.repo.id, number: 6, title: "", url: "", headSha: "sha6" });
    store.update(id, { status: "posted", postedUrl: "https://github.com/acme/shop/pull/6#review-1" });
    const view = await new ReviewQueue().view(d, [shop.repo], opts([shop], { reviewing: (_r, n) => n === 7 }));
    const by = Object.fromEntries(view.repos[0]!.pulls.map((p) => [p.number, p]));
    expect(view.repos[0]).toMatchObject({ repo: shop.repo.id, me: "crew", trigger: "all", askLabel: "crewreview" });
    expect(by[1]).toMatchObject({ state: "queued", position: 1 });
    expect(by[2]).toMatchObject({ state: "skipped", reason: "draft", draft: true, canNow: false });
    expect(by[3]).toMatchObject({ state: "skipped", reason: "settling", canNow: true, retryAt: NOW - 60_000 + 3 * 60_000 });
    expect(by[4]).toMatchObject({ state: "skipped", reason: "bot-author" });
    expect(by[5]).toMatchObject({ state: "skipped", reason: "label" });
    expect(by[6]).toMatchObject({ state: "reviewed", result: "posted", resultUrl: "https://github.com/acme/shop/pull/6#review-1" });
    expect(by[7]).toMatchObject({ state: "reviewing" });
    expect(by[8]).toMatchObject({ state: "skipped", reason: "hands-off", handsOff: "marked", conflicts: true, canNow: false });
    expect(by[9]).toMatchObject({ state: "skipped", reason: "own" });
  });

  test("queue positions run over every repository in the daemon's order, and 'now' goes first", async () => {
    const shop = fake("acme/shop", [pr(10, { createdAt: ago(500) }), pr(11, { createdAt: ago(300) })]);
    const api = fake("acme/api", [pr(20, { createdAt: ago(400) }), pr(21, { createdAt: ago(100) })]);
    const { d, store } = setup();
    const q = new ReviewQueue();
    const positions = async () => Object.fromEntries((await q.view(d, [shop.repo, api.repo], opts([shop, api]))).repos.flatMap((r) => r.pulls.map((p) => [`${r.repo}#${p.number}`, p.position])));
    expect(await positions()).toEqual({ "acme-shop#10": 1, "acme-shop#11": 3, "acme-api#20": 2, "acme-api#21": 4 });
    // The same order the daemon starts them in.
    const input = (r: typeof shop, p: PullRequest) => ({ repo: r.repo.id, pr: p, firstSeen: 0, forced: false });
    const items = [input(shop, pr(10, { createdAt: ago(500) })), input(shop, pr(11, { createdAt: ago(300) })), input(api, pr(20, { createdAt: ago(400) })), input(api, pr(21, { createdAt: ago(100) }))];
    expect(startOrder(items, "oldest", (x) => x).map((x) => x.pr.number)).toEqual([10, 20, 11, 21]);
    // Review now on #21: it moves to the front, the rest keep their order.
    store.setReviewNow(api.repo.id, 21, "sha21");
    expect(await positions()).toEqual({ "acme-shop#10": 2, "acme-shop#11": 4, "acme-api#20": 3, "acme-api#21": 1 });
    const newest = setup({ schedule: { order: "newest" } });
    const rev = await new ReviewQueue().view(newest.d, [shop.repo, api.repo], opts([shop, api]));
    expect(Object.fromEntries(rev.repos.flatMap((r) => r.pulls.map((p) => [`${r.repo}#${p.number}`, p.position])))).toEqual({ "acme-shop#10": 4, "acme-shop#11": 2, "acme-api#20": 3, "acme-api#21": 1 });
  });

  test("the criteria show up as reasons: not asked, CI failing, conflicts", async () => {
    const shop = fake("acme/shop", [pr(30), pr(31, { requestedReviewers: ["Crew"] }), pr(32, { labels: ["CrewReview"] }), pr(33, { conflicts: true, requestedReviewers: ["crew"] }), pr(34, { requestedReviewers: ["crew"] })], { 34: "red" });
    const { d } = setup({ review: { settle: "0s", trigger: "asked", conflicts: "skip", ci: "not-failing" } });
    const view = await new ReviewQueue().view(d, [shop.repo], opts([shop]));
    const reasons = Object.fromEntries(view.repos[0]!.pulls.map((p) => [p.number, p.state === "queued" ? "queued" : p.reason]));
    expect(reasons).toEqual({ 30: "not-asked", 31: "queued", 32: "queued", 33: "conflicts", 34: "ci-failing" });
    expect(view.repos[0]!.pulls.find((p) => p.number === 34)).toMatchObject({ ci: "red", canNow: false });
  });

  test("the host is asked once a minute, and CI reads are bounded", async () => {
    const many = Array.from({ length: 30 }, (_, i) => pr(100 + i));
    const shop = fake("acme/shop", many);
    const { d } = setup();
    const q = new ReviewQueue();
    await q.view(d, [shop.repo], opts([shop]));
    expect(shop.calls).toEqual({ list: 1, checks: 20 });
    await q.view(d, [shop.repo], opts([shop], { now: NOW + 30_000 }));
    expect(shop.calls.list).toBe(1);
    // CI read within the minute isn't read again; the rest get their turn.
    expect(shop.calls.checks).toBe(30);
    await q.view(d, [shop.repo], opts([shop], { now: NOW + 61_000 }));
    expect(shop.calls.list).toBe(2);
  });

  test("a repository whose host fails, a paused one and one with review off", async () => {
    const bad = fake("acme/bad", []);
    bad.host.listOpenPullRequests = async () => {
      throw new Error("503 from the host");
    };
    const paused = { ...fake("acme/paused", []).repo, paused: true };
    const off = fake("acme/off", [pr(1)]);
    off.repo.review.mode = "off";
    const { d } = setup();
    const view = await new ReviewQueue().view(d, [bad.repo, paused, off.repo], opts([bad]));
    expect(view.repos.map((r) => [r.repo, r.error, r.paused])).toEqual([
      ["acme-bad", "503 from the host", false],
      ["acme-paused", undefined, true],
    ]);
  });

  test("the daemon's decision and the queue's agree: review now flows through both", async () => {
    const shop = fake("acme/shop", [pr(40, { updatedAt: ago(1) })]);
    const { d, store } = setup();
    const rules = rulesFor(shop.repo, d.config);
    const p = pr(40, { updatedAt: ago(1) });
    const input = decisionInput(store, shop.repo, p, { me: "crew", rules, firstSeenAt: NOW - 60_000, now: NOW });
    expect((await decidePull(input, async () => "green")).decision).toEqual({ eligible: false, reason: "settling" });
    expect(decideReview(input)).toEqual({ eligible: false, reason: "settling" });
    store.setReviewNow(shop.repo.id, 40, "sha40");
    const forced = decisionInput(store, shop.repo, p, { me: "crew", rules, firstSeenAt: NOW - 60_000, now: NOW });
    expect((await decidePull(forced, async () => "green")).decision).toEqual({ eligible: true });
    // A new commit cancels the ask.
    const later = decisionInput(store, shop.repo, { ...p, headSha: "new" }, { me: "crew", rules, firstSeenAt: NOW, now: NOW });
    expect(later.reviewNow).toBe(false);
  });
});

describe("the dashboard's review queue over HTTP", () => {
  const cleanup: (() => Promise<unknown>)[] = [];
  afterAll(async () => {
    for (const c of cleanup) await c();
  });

  test("GET /api/reviews, and review now: soft waits only", async () => {
    const home = await mkdtemp(join(tmpdir(), "crewreview-queue-"));
    const dirs = appDirs({ CREWREVIEW_HOME: home });
    const store = new Store(":memory:");
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    const shop = fake("acme/shop", [pr(1, { updatedAt: minuteAgo }), pr(2, { draft: true, updatedAt: minuteAgo }), pr(3, { updatedAt: minuteAgo, state: "closed" })]);
    await saveRepos(reposFile(dirs), [{ ...shop.repo, ref: undefined } as never]);
    const crew = new CrewDaemon({
      dirs,
      config: parseConfig({ review: { settle: "3m" } }),
      version: "test",
      ui: createTranslator("en"),
      store,
      conformance: ConformanceStore.in(dirs.state),
      registry: new Map(),
      connect: (async (r: { id: string }) => ({ repo: r, host: shop.host, token: "t" })) as never,
    });
    const server = await startApi({ crew, page: new Response("<html></html>", { headers: { "content-type": "text/html" } }), stateDir: dirs.state });
    cleanup.push(async () => {
      await server.stop();
      await rm(home, { recursive: true, force: true });
    });
    const h = { authorization: `Bearer ${server.token}`, "x-crewreview": "1", "content-type": "application/json" };
    const get = async () => (await (await fetch(`${server.url}api/reviews`, { headers: h })).json()) as { repos: { repo: string; pulls: { number: number; state: string; reason?: string; forced: boolean }[] }[] };
    const now = (repo: string, n: number) => fetch(`${server.url}api/reviews/${repo}/${n}/now`, { method: "POST", headers: h, body: "{}" });

    // The criteria a repository sets for itself, from the dashboard.
    const patch = (body: unknown) => fetch(`${server.url}api/repos/acme-shop`, { method: "PATCH", headers: h, body: JSON.stringify(body) });
    expect((await patch({ review: { reviewDrafts: true, reviewBots: true, baseBranches: ["main", "develop"], trigger: "asked", askLabel: "ai" } })).status).toBe(200);
    const saved = ((await (await fetch(`${server.url}api/repos`, { headers: h })).json()) as { review: Record<string, unknown> }[])[0]!.review;
    expect(saved).toMatchObject({ reviewDrafts: true, reviewBots: true, baseBranches: ["main", "develop"], trigger: "asked", askLabel: "ai" });
    expect((await patch({ review: { reviewDrafts: false, baseBranches: [], trigger: null, askLabel: null } })).status).toBe(200);
    const reset = ((await (await fetch(`${server.url}api/repos`, { headers: h })).json()) as { review: Record<string, unknown> }[])[0]!.review;
    expect(reset).toMatchObject({ reviewDrafts: false, reviewBots: true, baseBranches: [] });
    expect(reset.trigger).toBeUndefined();
    expect((await patch({ review: { baseBranches: ["a b"] } })).status).toBe(200); // not a branch name: left alone
    expect(((await (await fetch(`${server.url}api/repos`, { headers: h })).json()) as { review: { baseBranches: string[] } }[])[0]!.review.baseBranches).toEqual([]);

    expect((await fetch(`${server.url}api/reviews`)).status).toBe(401);
    const before = await get();
    expect(before.repos[0]!.pulls.map((p) => [p.number, p.state, p.reason])).toEqual([[3, "skipped", "closed"], [2, "skipped", "draft"], [1, "skipped", "settling"]]);

    expect((await now("acme-nope", 1)).status).toBe(404);
    const draft = await now("acme-shop", 2);
    expect([draft.status, await draft.json()]).toEqual([409, { error: "refused", reason: "draft" }]);
    expect(store.reviewNowSha("acme-shop", 2)).toBeUndefined();
    const ok = await now("acme-shop", 1);
    expect([ok.status, await ok.json()]).toEqual([200, { ok: true }]);
    expect(store.reviewNowSha("acme-shop", 1)).toBe("sha1");
    const after = await get();
    expect(after.repos[0]!.pulls.find((p) => p.number === 1)).toMatchObject({ state: "queued", position: 1, forced: true });
  });
});
