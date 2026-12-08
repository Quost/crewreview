import { describe, expect, test } from "bun:test";
import type { PullRequest } from "@crewreview/core";
import { HostError, repoRef, type HostAdapter, type Review, type Thread } from "@crewreview/hosts";
import { autoMergeStep, newRepoEntry, parseConfig, Store, type AttendOutcome, type PrTarget } from "../src/index.ts";

const ref = repoRef("github", "github.com", "acme/shop");
const pr = (over: Partial<PullRequest> = {}): PullRequest => ({
  number: 7, title: "t", body: "", author: "quost", authorIsBot: false, draft: false, state: "open", headSha: "h1", headRef: "a", baseRef: "main",
  labels: [], updatedAt: "2026-12-04T10:00:00Z", url: "", fromFork: false, conflicts: false, autoMerge: false, ...over,
});

function setup(o: { method?: "squash" | "off"; pr?: Partial<PullRequest>; threads?: Thread[]; reviews?: Review[]; fail?: string | Error; result?: "enabled" | "merged" | "waiting"; ci?: string } = {}) {
  let current = pr(o.pr);
  const calls: string[] = [];
  const asked: string[] = [];
  const opts: unknown[] = [];
  const host = {
    repo: ref,
    getPullRequest: async () => (asked.push("pr"), current),
    listThreads: async () => (asked.push("threads"), o.threads ?? []),
    listReviews: async () => (asked.push("reviews"), o.reviews ?? [{ id: "1", author: "ana", state: "approved", body: "" }]),
    getChecks: async () => (asked.push("checks"), { state: o.ci ?? "green", failing: [] }),
    setAutoMerge: async (_p: PullRequest, m: string, op?: unknown) => {
      calls.push(m);
      opts.push(op);
      if (o.fail) throw typeof o.fail === "string" ? new Error(o.fail) : o.fail;
      if (o.result === "waiting") return "waiting";
      if (m === "off") return "disabled";
      current = { ...current, autoMerge: true };
      return o.result ?? "enabled";
    },
  } as unknown as HostAdapter;
  const repo = { ...newRepoEntry(ref, { attend: { autoMerge: o.method ?? "squash" } }), ref };
  const x = { repo, host, token: "", poster: undefined } as unknown as PrTarget;
  const d = { store: new Store(":memory:"), config: parseConfig({}) };
  const set = (p: Partial<PullRequest>) => (current = { ...current, ...p });
  return { x, d, calls, asked, opts, set, get: () => current };
}

const idle: AttendOutcome = { kind: "nothing" };
const run = (s: ReturnType<typeof setup>, outcome: AttendOutcome = idle, stacked = false) => autoMergeStep(s.d, s.x, s.get(), { me: "quost", stacked, outcome });

describe("auto-merge step", () => {
  test("turns it on when the pull request is round, once", async () => {
    const s = setup();
    expect(await run(s)).toEqual({ type: "auto-merge", repo: s.x.repo.id, number: 7, action: "enabled", method: "squash" });
    expect(s.d.store.autoMergeByCrew(s.x.repo.id, 7)).toBe("h1");
    expect(await run(s)).toBeUndefined();
    expect(s.calls).toEqual(["squash"]);
  });

  test("hands off: takes back the auto-merge the crew turned on, and never turns it on", async () => {
    const on = setup({ pr: { autoMerge: true } });
    on.d.store.setAutoMergeByCrew(on.x.repo.id, 7, "h1");
    const off = await autoMergeStep(on.d, on.x, on.get(), { me: "quost", stacked: false, outcome: idle, handsOff: true });
    expect(off).toMatchObject({ action: "disabled", why: "hands-off" });
    expect(on.calls).toEqual(["off"]);
    expect(on.d.store.autoMergeByCrew(on.x.repo.id, 7)).toBeUndefined();

    const round = setup();
    expect(await autoMergeStep(round.d, round.x, round.get(), { me: "quost", stacked: false, outcome: idle, handsOff: true })).toBeUndefined();
    expect(round.calls).toEqual([]);
    // Without the mark, the same pull request would have been turned on.
    expect((await run(setup()))?.action).toBe("enabled");
  });

  test("says merged when the host had nothing left to wait for", async () => {
    const s = setup({ result: "merged" });
    expect((await run(s))?.action).toBe("merged");
    expect(s.d.store.autoMergeByCrew(s.x.repo.id, 7)).toBeUndefined();
  });

  test("off by default, and never while the attendant works, for a stacked one, or a draft", async () => {
    expect(await autoMergeStep(setup().d, { ...setup().x, repo: { ...newRepoEntry(ref), ref } } as PrTarget, pr(), { me: "quost", stacked: false, outcome: idle })).toBeUndefined();
    const s = setup();
    expect(await run(s, { kind: "waiting", reason: "settling" })).toBeUndefined();
    expect(await run(s, { kind: "nothing", blocked: 1 })).toBeUndefined();
    expect(await run(s, idle, true)).toBeUndefined();
    s.set({ draft: true });
    expect(await run(s)).toBeUndefined();
    expect(s.calls).toEqual([]);
  });

  test("a new thread after the crew turned it on turns it off", async () => {
    const s = setup();
    await run(s);
    const open: Thread = { id: "T", resolvable: true, resolved: false, outdated: false, comments: [] };
    const t = setup({ threads: [open] });
    t.d.store.setAutoMergeByCrew(t.x.repo.id, 7, "h1");
    t.set({ autoMerge: true });
    expect(await run(t, { kind: "waiting", reason: "settling" })).toMatchObject({ action: "disabled", why: "threads" });
    expect(t.calls).toEqual(["off"]);
    expect(t.d.store.autoMergeByCrew(t.x.repo.id, 7)).toBeUndefined();
  });

  test("one you turned on yourself is left alone", async () => {
    const s = setup({ reviews: [{ id: "1", author: "ana", state: "changes_requested", body: "" }], pr: { autoMerge: true } });
    expect(await run(s)).toBeUndefined();
    expect(s.calls).toEqual([]);
  });

  test("you turned it off on the host: that head isn't turned on again", async () => {
    const s = setup();
    await run(s);
    s.set({ autoMerge: false });
    expect(await run(s)).toBeUndefined();
    expect(await run(s)).toBeUndefined();
    expect(s.calls).toEqual(["squash"]);
    s.set({ headSha: "h2" });
    expect((await run(s))?.action).toBe("enabled");
  });

  test("a refusal is said once per head", async () => {
    const s = setup({ fail: "Auto merge is not allowed for this repository" });
    expect(await run(s)).toMatchObject({ action: "failed", error: "Auto merge is not allowed for this repository" });
    expect(await run(s)).toBeUndefined();
    expect(s.calls).toEqual(["squash"]);
  });

  test("CI still running: auto-merge on, never a merge right away", async () => {
    const s = setup({ ci: "running" });
    expect((await run(s))?.action).toBe("enabled");
    expect(s.opts).toEqual([{ mergeNow: false }]);
    const w = setup({ ci: "running", result: "waiting" });
    expect(await run(w)).toBeUndefined();
    expect(w.d.store.autoMergeFailed(w.x.repo.id, 7)).toBeUndefined();
  });

  test("a hiccup on the host is tried again, not held against the head", async () => {
    const s = setup({ fail: new HostError("server", 502, "bad gateway") });
    expect(await run(s)).toBeUndefined();
    expect(await run(s)).toBeUndefined();
    expect(s.calls).toEqual(["squash", "squash"]);
  });

  test("a new head turned it off on its own: looked at again, not taken as you turning it off", async () => {
    const s = setup();
    await run(s);
    s.set({ autoMerge: false, headSha: "h2" });
    expect((await run(s))?.action).toBe("enabled");
    expect(s.d.store.autoMergeByCrew(s.x.repo.id, 7)).toBe("h2");
  });

  test("the setting turned off: the crew takes back what it turned on", async () => {
    const s = setup({ method: "off" });
    s.d.store.setAutoMergeByCrew(s.x.repo.id, 7, "h1");
    s.set({ autoMerge: true });
    expect(await run(s)).toMatchObject({ action: "disabled", why: "off" });
  });

  test("waiting on an approval asks the host once until the pull request changes", async () => {
    const s = setup({ reviews: [] });
    expect(await run(s)).toBeUndefined();
    expect(s.asked).toEqual(["pr", "threads", "reviews"]);
    expect(await run(s)).toBeUndefined();
    expect(s.asked).toHaveLength(3);
    s.set({ updatedAt: "2026-12-04T11:00:00Z" });
    await run(s);
    expect(s.asked).toHaveLength(6);
  });
});
