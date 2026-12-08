import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTranslator } from "@crewreview/i18n";
import { repoRef } from "@crewreview/hosts";
import { appDirs, cancelRunning, ConformanceStore, CrewDaemon, newRepoEntry, parseConfig, reposFile, saveRepos, startApi, Store } from "../src/index.ts";

let home: string;
let server: Awaited<ReturnType<typeof startApi>>;
let crew: CrewDaemon;
let store: Store;
let dirs: ReturnType<typeof appDirs>;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-pulls-"));
  dirs = appDirs({ CREWREVIEW_HOME: home });
  store = new Store(":memory:");
  crew = new CrewDaemon({ dirs, config: parseConfig({}), version: "test", ui: createTranslator("en"), store, conformance: ConformanceStore.in(dirs.state), registry: new Map() });
  server = await startApi({ crew, page: new Response("<html></html>", { headers: { "content-type": "text/html" } }), stateDir: dirs.state });
});

afterAll(async () => {
  await server.stop();
  await rm(home, { recursive: true, force: true });
});

const h = () => ({ authorization: `Bearer ${server.token}`, "x-crewreview": "1", "content-type": "application/json" });
const post = (path: string, body?: unknown) => fetch(`${server.url}${path}`, { method: "POST", headers: h(), body: JSON.stringify(body ?? {}) });

describe("what waits on you in a pull request", () => {
  test("the store lists what isn't handled, and one item can be tried again", () => {
    store.markItems("acme-shop", 7, ["thread:T1:c1"], "handled");
    store.markItems("acme-shop", 7, ["thread:T2:c2"], "needs-human");
    store.markItems("acme-shop", 7, ["conflict:abc"], "needs-human");
    store.failItems("acme-shop", 7, ["ci:abc"], 1);
    expect(store.blockedItems("acme-shop", 7).map((b) => [b.key, b.status]).sort()).toEqual([
      ["ci:abc", "gave-up"],
      ["conflict:abc", "needs-human"],
      ["thread:T2:c2", "needs-human"],
    ]);
    expect(store.retryItem("acme-shop", 7, "conflict:abc")).toBe(true);
    // A handled item isn't "waiting": trying it again does nothing.
    expect(store.retryItem("acme-shop", 7, "thread:T1:c1")).toBe(false);
    expect(store.attendDone("acme-shop", 7).has("conflict:abc")).toBe(false);
    expect(store.attendDone("acme-shop", 7).has("thread:T1:c1")).toBe(true);
  });

  test("from the dashboard: try one again, or mark it done", async () => {
    const retried = await post("api/pulls/acme-shop/7/retry", { key: "thread:T2:c2" });
    expect(retried.status).toBe(200);
    expect(store.attendDone("acme-shop", 7).has("thread:T2:c2")).toBe(false);
    const done = await post("api/pulls/acme-shop/7/dismiss", { key: "ci:abc" });
    expect(done.status).toBe(200);
    expect(store.blockedItems("acme-shop", 7)).toEqual([]);
    // Done for good: not offered again.
    expect(store.attendDone("acme-shop", 7).has("ci:abc")).toBe(true);
    expect((await post("api/pulls/acme-shop/7/dismiss", { key: "ci:abc" })).status).toBe(404);
    expect((await post("api/pulls/acme-shop/7/retry", {})).status).toBe(400);
    expect((await post("api/pulls/acme-shop/7/retry", { key: "x".repeat(301) })).status).toBe(400);
  });

  test("answer now: only on a linked repository that answers reviews", async () => {
    const nowhere = await post("api/pulls/nope/1/attend");
    expect([nowhere.status, ((await nowhere.json()) as { error: string }).error]).toEqual([404, "not-found"]);
    await saveRepos(reposFile(dirs), [newRepoEntry(repoRef("github", "github.com", "acme/shop"))]);
    const off = await post("api/pulls/acme-shop/1/attend");
    expect([off.status, ((await off.json()) as { error: string }).error]).toEqual([409, "off"]);
    await saveRepos(reposFile(dirs), []);
  });

  test("the list leaves out repositories that don't answer reviews", async () => {
    await saveRepos(reposFile(dirs), [newRepoEntry(repoRef("github", "github.com", "acme/shop"))]);
    const res = await fetch(`${server.url}api/pulls`, { headers: h() });
    expect(await res.json()).toEqual([]);
    await saveRepos(reposFile(dirs), []);
  });

  test("cancel: stops the job running on a pull request, and says so when nothing runs", async () => {
    const none = await post("api/jobs/acme-shop/9/cancel");
    expect([none.status, ((await none.json()) as { error: string }).error]).toEqual([404, "not-running"]);
    const job = crew.control.begin("acme-shop", 9);
    expect(job.signal.aborted).toBe(false);
    const res = await post("api/jobs/acme-shop/9/cancel");
    expect([res.status, await res.json()]).toEqual([200, { ok: true, stopped: 1 }]);
    expect(job.signal.aborted).toBe(true);
    expect(job.cancelled()).toBe(true);
    job.end();
    // Another pull request's job is left alone, and the terminal's helper reaches the same endpoint.
    const other = crew.control.begin("acme-shop", 10);
    expect(await cancelRunning(server, "acme-shop", 9)).toBe(0);
    expect(other.signal.aborted).toBe(false);
    expect(await cancelRunning(server, "acme-shop", 10)).toBe(1);
    other.end();
    expect((await fetch(`${server.url}api/jobs/acme-shop/9/cancel`, { method: "POST", headers: { authorization: h().authorization } })).status).toBe(400);
    expect((await fetch(`${server.url}api/jobs/acme-shop/9/cancel`, { method: "POST", headers: { "x-crewreview": "1" } })).status).toBe(401);
  });

  test("hands off: marks the pull request, cancels what runs on it, and can be taken back", async () => {
    expect(store.handsOff("acme-shop", 8)).toBe(false);
    expect((await post("api/pulls/acme-shop/8/hands-off", { on: "yes" })).status).toBe(400);
    const job = crew.control.begin("acme-shop", 8);
    const res = await post("api/pulls/acme-shop/8/hands-off", { on: true });
    expect([res.status, await res.json()]).toEqual([200, { ok: true, cancelled: 1 }]);
    expect(store.handsOff("acme-shop", 8)).toBe(true);
    expect(store.handsOffIn("acme-shop")).toEqual(new Set([8]));
    expect(store.handsOffIn("acme-shop2")).toEqual(new Set());
    expect(job.cancelled()).toBe(true);
    job.end();
    // Taking it back cancels nothing.
    const back = await post("api/pulls/acme-shop/8/hands-off", { on: false });
    expect(await back.json()).toEqual({ ok: true, cancelled: 0 });
    expect(store.handsOff("acme-shop", 8)).toBe(false);
  });

  test("answer now on a hands-off pull request says so, before any token is looked for", async () => {
    await saveRepos(reposFile(dirs), [newRepoEntry(repoRef("github", "github.com", "acme/shop"), { attend: { mode: "inbox" } })]);
    store.setHandsOff("acme-shop", 3, true);
    const res = await post("api/pulls/acme-shop/3/attend");
    expect([res.status, ((await res.json()) as { error: string }).error]).toEqual([409, "hands-off"]);
    store.setHandsOff("acme-shop", 3, false);
    await saveRepos(reposFile(dirs), []);
  });

  test("the work order is a setting the dashboard can read", async () => {
    const res = (await (await fetch(`${server.url}api/settings`, { headers: h() })).json()) as { values: Record<string, unknown> };
    expect(res.values["schedule.order"]).toBe("oldest");
  });

  test("writes need the token and the custom header", async () => {
    expect((await fetch(`${server.url}api/pulls/acme-shop/7/retry`, { method: "POST", body: "{}" })).status).toBe(401);
    expect((await fetch(`${server.url}api/pulls/acme-shop/7/retry`, { method: "POST", headers: { authorization: `Bearer ${server.token}` }, body: "{}" })).status).toBe(400);
  });
});
