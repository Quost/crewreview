import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PullRequest } from "@crewreview/core";
import { HostError, repoRef, type Checks, type HostAdapter, type Review, type Thread } from "@crewreview/hosts";
import { createTranslator } from "@crewreview/i18n";
import { appDirs, ConformanceStore, CrewDaemon, newRepoEntry, parseConfig, reposFile, saveRepos, Store } from "../src/index.ts";
import { PullFactsCache } from "../src/pull-status.ts";

const pr = (number: number, over: Partial<PullRequest> = {}): PullRequest => ({
  number,
  title: `PR ${number}`,
  body: "",
  author: "quost",
  authorIsBot: false,
  draft: false,
  state: "open",
  headSha: `h${number}`,
  headRef: `b${number}`,
  baseRef: "main",
  labels: [],
  updatedAt: "2026-12-01T10:00:00Z",
  url: `https://github.com/acme/shop/pull/${number}`,
  fromFork: false,
  conflicts: false,
  ...over,
});

interface Fake {
  host: HostAdapter;
  calls: string[];
  fail: Set<string>;
  inFlight: { now: number; max: number };
  reviews: Record<number, Review[]>;
  delay: number;
}

function fakeHost(prs: PullRequest[]): Fake {
  const f: Fake = { host: undefined as never, calls: [], fail: new Set(), inFlight: { now: 0, max: 0 }, reviews: {}, delay: 0 };
  const track = async <T>(what: string, n: number, value: T): Promise<T> => {
    f.calls.push(`${what}:${n}`);
    f.inFlight.now++;
    f.inFlight.max = Math.max(f.inFlight.max, f.inFlight.now);
    try {
      if (f.delay) await new Promise((r) => setTimeout(r, f.delay));
      if (f.fail.has(`${what}:${n}`) || f.fail.has(`${what}:*`)) throw new Error("host down");
      return value;
    } finally {
      f.inFlight.now--;
    }
  };
  f.host = {
    whoami: async () => "quost",
    listOpenPullRequests: async () => prs,
    getPullRequest: async (n: number) => prs.find((p) => p.number === n)!,
    listReviews: (n: number) => track("reviews", n, f.reviews[n] ?? []),
    listThreads: (n: number) => track<Thread[]>("threads", n, [{ id: "t", resolvable: true, resolved: false, outdated: false, comments: [] }, { id: "u", resolvable: true, resolved: true, outdated: false, comments: [] }]),
    getChecks: (p: PullRequest) => track<Checks>("checks", p.number, p.number === 2 ? { state: "red", failing: [{ name: "test", allowedToFail: false }, { name: "lint", allowedToFail: true }] } : { state: "green", failing: [] }),
  } as unknown as HostAdapter;
  return f;
}

describe("facts of a pull request: cached, bounded, never blocking", () => {
  test("the first read answers at once with nothing; the facts land in the background and are served from memory", async () => {
    const f = fakeHost([]);
    let changes = 0;
    const c = new PullFactsCache({ onChange: () => changes++ });
    const first = c.read("acme-shop", f.host, pr(1));
    expect(first).toEqual({ facts: undefined, loading: true, failed: false, stale: [] });
    await c.idle();
    expect(changes).toBe(1);
    const again = c.read("acme-shop", f.host, pr(1));
    expect(again).toMatchObject({ loading: false, failed: false, facts: { openThreads: 1, ci: { state: "green", failing: [] }, review: { state: "waiting", approvedBy: [] } } });
    await c.idle();
    expect(f.calls).toHaveLength(3);
  });

  test("it serves for the ttl, then reads again when the time is up, the head moves or the pull request is updated", async () => {
    const f = fakeHost([]);
    let now = 1_000;
    const c = new PullFactsCache({ ttlMs: 60_000, now: () => now });
    c.read("r", f.host, pr(1));
    await c.idle();
    const total = () => f.calls.length;
    expect(total()).toBe(3);
    now += 59_000;
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(total()).toBe(3);
    // A new commit, and any activity: read again, and meanwhile what was known is still shown.
    const moved = c.read("r", f.host, pr(1, { headSha: "new" }));
    expect(moved.loading).toBe(false);
    expect(moved.facts).toBeDefined();
    await c.idle();
    expect(total()).toBe(6);
    c.read("r", f.host, pr(1, { headSha: "new", updatedAt: "2026-12-02T10:00:00Z" }));
    await c.idle();
    expect(total()).toBe(9);
    now += 61_000;
    c.read("r", f.host, pr(1, { headSha: "new", updatedAt: "2026-12-02T10:00:00Z" }));
    await c.idle();
    expect(total()).toBe(12);
  });

  test("asking again while a read is under way doesn't send a second one", async () => {
    const f = fakeHost([]);
    f.delay = 5;
    const c = new PullFactsCache();
    c.read("r", f.host, pr(1));
    c.read("r", f.host, pr(1));
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(f.calls).toHaveLength(3);
  });

  test("at most `concurrency` pull requests are read at once", async () => {
    const prs = Array.from({ length: 10 }, (_, i) => pr(i + 1));
    const f = fakeHost(prs);
    f.delay = 3;
    const c = new PullFactsCache({ concurrency: 2 });
    for (const p of prs) c.read("r", f.host, p);
    await c.idle();
    expect(f.calls).toHaveLength(30);
    // Each read has three requests in flight; two reads at a time is six.
    expect(f.inFlight.max).toBeLessThanOrEqual(6);
  });

  test("a host error on one part, or one pull request, leaves the rest", async () => {
    const f = fakeHost([]);
    f.fail.add("threads:1");
    f.fail.add("reviews:3");
    f.fail.add("checks:3");
    f.fail.add("threads:3");
    const c = new PullFactsCache();
    for (const n of [1, 2, 3]) c.read("r", f.host, pr(n));
    await c.idle();
    const one = c.read("r", f.host, pr(1));
    expect(one.facts).toMatchObject({ review: { state: "waiting" }, ci: { state: "green" } });
    expect(one.stale).toEqual([]);
    expect(one.facts?.openThreads).toBeUndefined();
    // Failing jobs that may fail aren't what's red.
    expect(c.read("r", f.host, pr(2)).facts?.ci).toEqual({ state: "red", failing: ["test"] });
    expect(c.read("r", f.host, pr(3))).toMatchObject({ failed: true, loading: false, facts: undefined });
  });

  test("after a total failure it tries again sooner than the ttl, and keeps what it knew", async () => {
    const f = fakeHost([]);
    let now = 0;
    const c = new PullFactsCache({ ttlMs: 60_000, retryMs: 15_000, now: () => now });
    c.read("r", f.host, pr(1));
    await c.idle();
    now += 61_000;
    f.fail.add("reviews:*");
    f.fail.add("threads:*");
    f.fail.add("checks:*");
    c.read("r", f.host, pr(1));
    await c.idle();
    const before = f.calls.length;
    const kept = c.read("r", f.host, pr(1));
    expect(kept).toMatchObject({ failed: true, facts: { openThreads: 1 } });
    await c.idle();
    expect(f.calls.length).toBe(before);
    now += 16_000;
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(f.calls.length).toBe(before + 3);
  });

  test("ten pull requests read in a burst tell the listener once, when the queue drains", async () => {
    const prs = Array.from({ length: 10 }, (_, i) => pr(i + 1));
    const f = fakeHost(prs);
    f.delay = 2;
    let changes = 0;
    const c = new PullFactsCache({ concurrency: 3, onChange: () => changes++ });
    for (const p of prs) c.read("r", f.host, p);
    await c.idle();
    expect(changes).toBe(1);
    // Nothing different on a read that brings the same: no call at all.
    c.read("r", f.host, prs[0]!, "me");
    await c.idle();
    expect(changes).toBe(1);
  });

  test("a part that fails keeps what it had and is marked stale; the others are replaced", async () => {
    const f = fakeHost([]);
    let now = 0;
    const c = new PullFactsCache({ now: () => now });
    c.read("r", f.host, pr(1));
    await c.idle();
    f.fail.add("checks:1");
    f.reviews[1] = [{ id: "1", author: "ana", state: "approved", body: "", commitId: "h1", submittedAt: "2026-12-01T09:00:00Z" }];
    now += 61_000;
    c.read("r", f.host, pr(1));
    await c.idle();
    const v = c.read("r", f.host, pr(1));
    expect(v).toMatchObject({ failed: false, stale: ["ci"], facts: { review: { state: "approved" }, ci: { state: "green" }, openThreads: 1 } });
    // It comes back: no longer stale.
    f.fail.clear();
    now += 61_000;
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(c.read("r", f.host, pr(1)).stale).toEqual([]);
  });

  test("total failures wait 15s, 30s, 60s... up to five minutes, and success starts over", async () => {
    const f = fakeHost([]);
    let now = 0;
    const c = new PullFactsCache({ now: () => now });
    f.fail.add("reviews:*");
    f.fail.add("threads:*");
    f.fail.add("checks:*");
    const tries = async () => {
      const before = f.calls.length;
      c.read("r", f.host, pr(1));
      await c.idle();
      return f.calls.length - before;
    };
    expect(await tries()).toBe(3);
    const wait = async (ms: number) => {
      // Just before: still waiting. At the time: asks again.
      now += ms - 1;
      expect(await tries()).toBe(0);
      now += 1;
      expect(await tries()).toBe(3);
    };
    await wait(15_000);
    await wait(30_000);
    await wait(60_000);
    await wait(120_000);
    await wait(240_000);
    await wait(300_000);
    await wait(300_000);
    f.fail.clear();
    now += 300_000;
    expect(await tries()).toBe(3);
    expect(c.read("r", f.host, pr(1)).failed).toBe(false);
    f.fail.add("reviews:*");
    f.fail.add("threads:*");
    f.fail.add("checks:*");
    now += 61_000;
    expect(await tries()).toBe(3);
    now += 15_000;
    expect(await tries()).toBe(3);
  });

  test("a rate limit's retryAt (or Retry-After) is waited for, even when longer than the backoff", async () => {
    const f = fakeHost([]);
    let now = 1_000_000;
    const c = new PullFactsCache({ now: () => now });
    let asked = 0;
    const limited = async (): Promise<never> => {
      asked++;
      throw new HostError("rate-limit", 429, "slow down", now + 120_000);
    };
    f.host.listReviews = limited;
    f.host.listThreads = limited;
    f.host.getChecks = limited;
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(asked).toBe(3);
    now += 100_000;
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(asked).toBe(3);
    now += 20_000;
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(asked).toBe(6);
  });

  test("a request that throws before it starts counts as failed, not as loading forever", async () => {
    const f = fakeHost([]);
    f.host.listReviews = () => {
      throw new Error("bug in the adapter");
    };
    f.host.listThreads = () => {
      throw new Error("bug in the adapter");
    };
    f.host.getChecks = () => {
      throw new Error("bug in the adapter");
    };
    const c = new PullFactsCache();
    c.read("r", f.host, pr(1));
    await c.idle();
    expect(c.read("r", f.host, pr(1))).toMatchObject({ loading: false, failed: true });
  });

  test("your own approval doesn't count, and it keeps no review bodies", async () => {
    const f = fakeHost([]);
    f.reviews[1] = [{ id: "1", author: "Me", state: "approved", body: "x".repeat(5000), commitId: "h1", submittedAt: "2026-12-01T09:00:00Z" }];
    const c = new PullFactsCache();
    c.read("r", f.host, pr(1), "me");
    await c.idle();
    const v = c.read("r", f.host, pr(1), "me");
    expect(v.facts?.review?.state).toBe("waiting");
    expect(JSON.stringify(v.facts)).not.toContain("xxxx");
  });

  test("it forgets pull requests no longer listed and repositories no longer linked", async () => {
    const f = fakeHost([]);
    const c = new PullFactsCache();
    for (const [r, n] of [["a", 1], ["a", 2], ["b", 1]] as const) c.read(r, f.host, pr(n));
    await c.idle();
    c.forget("a", [1]);
    expect(c.read("a", f.host, pr(2)).loading).toBe(true);
    c.forgetRepos(["a"]);
    await c.idle();
    expect(c.read("b", f.host, pr(1)).loading).toBe(true);
    expect(c.read("a", f.host, pr(1)).loading).toBe(false);
  });
});

describe("pulls() with the status of each pull request", () => {
  let home: string;
  let crew: CrewDaemon;
  let store: Store;
  let fake: Fake;
  let events: string[];

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "crewreview-pulls-status-"));
    const dirs = appDirs({ CREWREVIEW_HOME: home });
    store = new Store(":memory:");
    const ref = repoRef("github", "github.com", "acme/shop");
    await saveRepos(reposFile(dirs), [newRepoEntry(ref, { attend: { mode: "inbox" } })]);
    fake = fakeHost([
      pr(1, { requestedReviewers: ["bia"], requestedTeams: ["core"], autoMerge: true, headSha: "h1" }),
      pr(2, { conflicts: true, draft: true }),
      pr(3),
    ]);
    fake.reviews[1] = [{ id: "1", author: "ana", state: "approved", body: "", commitId: "h1", submittedAt: "2026-12-01T09:00:00Z" }];
    fake.reviews[2] = [{ id: "2", author: "bia", state: "changes_requested", body: "", commitId: "h2", submittedAt: "2026-12-01T09:00:00Z" }];
    store.setAutoMergeByCrew("acme-shop", 1, "h1");
    events = [];
    crew = new CrewDaemon({
      dirs,
      config: parseConfig({}),
      version: "test",
      ui: createTranslator("en"),
      store,
      conformance: ConformanceStore.in(dirs.state),
      registry: new Map(),
      connect: async (repo) => ({ repo, host: fake.host, token: "t", poster: undefined as never }),
    });
    crew.subscribe((e) => events.push(e.type === "changed" ? `changed:${e.what}` : e.type));
  });

  afterAll(async () => {
    await rm(home, { recursive: true, force: true });
  });

  test("the first answer has the listing and no status yet; the next one has it", async () => {
    const first = (await crew.pulls({ status: true }))[0]!.pulls;
    expect(first.map((p) => p.number).sort()).toEqual([1, 2, 3]);
    expect(first.every((p) => p.status.loading)).toBe(true);
    await (crew as unknown as { pullFacts: PullFactsCache }).pullFacts.idle();
    const next = (await crew.pulls({ status: true }))[0]!.pulls;
    const [a, b, c] = [1, 2, 3].map((n) => next.find((p) => p.number === n)!);
    expect(a!.status).toMatchObject({ loading: false, failed: false, review: { state: "approved", approvedBy: ["ana"], requested: ["bia"], teams: ["core"] }, ci: { state: "green", failing: [] }, openThreads: 1 });
    expect(a!.autoMerge).toEqual({ on: true, byCrew: true });
    expect(a!.updatedAt).toBe(Date.parse("2026-12-01T10:00:00Z"));
    expect(b!.status).toMatchObject({ review: { state: "changes-requested", changesBy: ["bia"] }, ci: { state: "red", failing: ["test"] } });
    expect(b!).toMatchObject({ conflicts: true, draft: true, baseRef: "main", autoMerge: { on: false, byCrew: false } });
    expect(c!.status.review?.state).toBe("waiting");
    expect(events).toContain("changed:pulls");
  });

  test("without status the host's facts aren't read", async () => {
    const other = fakeHost([pr(7)]);
    const dirs = appDirs({ CREWREVIEW_HOME: home });
    const c2 = new CrewDaemon({ dirs, config: parseConfig({}), version: "test", ui: createTranslator("en"), store: new Store(":memory:"), conformance: ConformanceStore.in(dirs.state), registry: new Map(), connect: async (repo) => ({ repo, host: other.host, token: "t", poster: undefined as never }) });
    const out = (await c2.pulls())[0]!.pulls;
    await (c2 as unknown as { pullFacts: PullFactsCache }).pullFacts.idle();
    expect(out).toHaveLength(1);
    expect(other.calls).toEqual([]);
    await c2.pulls({ status: true });
    await (c2 as unknown as { pullFacts: PullFactsCache }).pullFacts.idle();
    expect(other.calls).toHaveLength(3);
  });

  test("repeated calls come from memory", async () => {
    await crew.pulls({ status: true });
    const before = fake.calls.length;
    await crew.pulls({ status: true });
    await crew.pulls({ status: true });
    await (crew as unknown as { pullFacts: PullFactsCache }).pullFacts.idle();
    expect(fake.calls.length).toBe(before);
  });

  test("a host failing on one pull request doesn't break the page", async () => {
    fake.fail.add("reviews:3");
    fake.fail.add("threads:3");
    fake.fail.add("checks:3");
    await crew.pulls({ status: true });
    // A new head makes it out of date.
    (await fake.host.listOpenPullRequests()).find((p) => p.number === 3)!.headSha = "moved";
    await crew.pulls({ status: true });
    await (crew as unknown as { pullFacts: PullFactsCache }).pullFacts.idle();
    const pulls = (await crew.pulls({ status: true }))[0]!.pulls;
    expect(pulls).toHaveLength(3);
    expect(pulls.find((p) => p.number === 3)!.status.failed).toBe(true);
    expect(pulls.find((p) => p.number === 1)!.status.review?.state).toBe("approved");
  });
});
