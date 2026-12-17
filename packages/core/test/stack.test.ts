import { describe, expect, test } from "bun:test";
import { stackWait, behindService, linkSpent, shouldLinkCommand, holdsStack, stackChains, stackOrder, stackPlaces, stackParents, syncItem, syncPlan, type StackPr, type StackStanding } from "../src/index.ts";

const pr = (number: number, headRef: string, baseRef: string, fromFork = false): StackPr => ({ number, headRef, baseRef, headSha: `h${number}`, fromFork });

describe("stacks", () => {
  test("a pull request sits on the one whose branch is its base", () => {
    const prs = [pr(606, "c", "b"), pr(605, "b", "a"), pr(604, "a", "develop"), pr(700, "x", "develop")];
    const parents = stackParents(prs);
    expect(parents.get(606)?.number).toBe(605);
    expect(parents.get(605)?.number).toBe(604);
    expect(parents.has(604)).toBe(false);
    expect(parents.has(700)).toBe(false);
  });

  test("forks never stack", () => {
    expect(stackParents([pr(2, "b", "a"), pr(1, "a", "main", true)]).size).toBe(0);
    expect(stackParents([pr(2, "b", "a", true), pr(1, "a", "main")]).size).toBe(0);
  });

  test("the bottom of a stack comes first, the rest keeps its order", () => {
    const prs = [pr(606, "c", "b"), pr(700, "x", "develop"), pr(605, "b", "a"), pr(604, "a", "develop")];
    expect(stackOrder(prs).map((p) => p.number)).toEqual([604, 605, 606, 700]);
  });

  test("a loop doesn't hang or drop anyone", () => {
    const order = stackOrder([pr(1, "a", "b"), pr(2, "b", "a")]).map((p) => p.number);
    expect(order.sort()).toEqual([1, 2]);
  });
});

describe("stackChains", () => {
  const view = (prs: StackPr[]) => stackChains(prs).map((c) => ({ id: c.id, base: c.base, prs: c.prs.map((p) => p.number), branched: c.branched, loop: c.loop }));

  test("a linear stack reads bottom first, whatever order the host listed it in", () => {
    const prs = [pr(862, "ux67", "ux79"), pr(859, "ux83", "ux76"), pr(858, "ux76", "develop"), pr(857, "ux79", "ux47"), pr(856, "ux47", "ux83"), pr(855, "docs", "develop")];
    expect(view(prs)).toEqual([
      { id: 858, base: "develop", prs: [858, 859, 856, 857, 862], branched: false, loop: false },
      { id: 855, base: "develop", prs: [855], branched: false, loop: false },
    ]);
  });

  test("two pull requests on the same one: a stack that branches", () => {
    const [c] = view([pr(3, "c", "a"), pr(2, "b", "a"), pr(1, "a", "main")]);
    expect(c).toEqual({ id: 1, base: "main", prs: [1, 3, 2], branched: true, loop: false });
  });

  test("each branch follows the one it sits on", () => {
    expect(view([pr(1, "a", "main"), pr(2, "b", "a"), pr(3, "c", "a"), pr(4, "d", "b")])[0]!.prs).toEqual([1, 2, 4, 3]);
  });

  test("forks stand alone", () => {
    expect(view([pr(2, "b", "a", true), pr(1, "a", "main")]).map((c) => c.prs)).toEqual([[2], [1]]);
  });

  test("a loop is one stack, cut where it closes, with nobody dropped", () => {
    const chains = view([pr(9, "x", "a"), pr(1, "a", "b"), pr(2, "b", "a")]);
    expect(chains).toHaveLength(1);
    expect(chains[0]!.loop).toBe(true);
    expect(chains[0]!.id).toBe(1);
    expect([...chains[0]!.prs].sort()).toEqual([1, 2, 9]);
  });

  test("nothing open, nothing to show", () => {
    expect(stackChains([])).toEqual([]);
  });
});

describe("stackPlaces", () => {
  test("each pull request of a stack knows its place; one on its own has none", () => {
    const { order, places } = stackPlaces([pr(859, "ux83", "ux76"), pr(855, "docs", "develop"), pr(858, "ux76", "develop")]);
    expect(order.map((p) => p.number)).toEqual([858, 859, 855]);
    expect(places.get(858)).toEqual({ id: 858, position: 1, total: 2, base: "develop", branched: false, loop: false });
    expect(places.get(859)).toEqual({ id: 858, position: 2, total: 2, base: "develop", parent: 858, branched: false, loop: false });
    expect(places.has(855)).toBe(false);
  });
});

describe("syncPlan", () => {
  const link = { parent: 605, parentRef: "b", parentSha: "p605" };

  test("nothing to do when the base is already in the branch", () => {
    expect(syncPlan({ baseRef: "b", parent: { number: 605 }, behind: false, linkInHead: true })).toEqual({ kind: "none" });
  });

  test("a stacked branch behind the one below takes it in", () => {
    expect(syncPlan({ baseRef: "b", parent: { number: 605 }, link, behind: true, linkInHead: true })).toEqual({ kind: "merge", why: "stacked", parent: 605 });
  });

  test("after the one below is merged, the base comes in compared from its last head", () => {
    expect(syncPlan({ baseRef: "develop", link, behind: true, linkInHead: true })).toEqual({ kind: "merge", why: "restack", parent: 605, mergeBase: "p605" });
  });

  test("a branch not built on the last head seen gets the usual conflict handling", () => {
    expect(syncPlan({ baseRef: "develop", link, behind: true, linkInHead: false })).toEqual({ kind: "none" });
  });

  test("a branch that isn't stacked is left to the usual conflict handling", () => {
    expect(syncPlan({ baseRef: "develop", behind: true, linkInHead: false })).toEqual({ kind: "none" });
  });

  test("the link is spent once the branch took its new base in, or wasn't built on it", () => {
    expect(linkSpent({ baseRef: "develop", link, behind: false, linkInHead: true })).toBe(true);
    expect(linkSpent({ baseRef: "develop", link, behind: true, linkInHead: false })).toBe(true);
    expect(linkSpent({ baseRef: "develop", link, behind: true, linkInHead: true })).toBe(false);
    expect(linkSpent({ baseRef: "b", link, behind: false, linkInHead: true })).toBe(false);
  });
});

describe("syncItem", () => {
  const s = { headSha: "h606", baseSha: "b1", baseRef: "b" };

  test("one item per pair of commits, merged like a conflict", () => {
    const it = syncItem({ kind: "merge", why: "stacked", parent: 605 }, s, new Set());
    expect(it?.key).toBe("sync:h606:b1");
    expect(it?.kind).toBe("conflict");
    expect(it?.text).toContain("#605");
    expect(syncItem({ kind: "merge", why: "stacked", parent: 605 }, s, new Set(["sync:h606:b1"]))).toBeUndefined();
  });

  test("after a merge below, it says the base was compared from that pull request's last head", () => {
    const it = syncItem({ kind: "merge", why: "restack", parent: 605, mergeBase: "p605" }, { ...s, baseRef: "develop" }, new Set());
    expect(it?.text).toContain("has been merged");
    expect(it?.text).toContain("develop");
  });
});

describe("one crewreview for app and terminal", () => {
  const app = "/Applications/Crewreview.app/Contents/MacOS/crewreview";

  test("a terminal copy older than the running service is behind; no service, nothing to compare", () => {
    expect(behindService("0.14.1", "0.15.0")).toBe(true);
    expect(behindService("0.15.0", "0.15.0")).toBe(false);
    expect(behindService("0.16.0", "0.15.0")).toBe(false);
    expect(behindService("0.15.0", undefined)).toBe(false);
  });

  test("the app takes over a copy of its own or a link to an app that moved, nothing else", () => {
    expect(shouldLinkCommand({ kind: "file", version: "0.14.1" }, app)).toBe(true);
    expect(shouldLinkCommand({ kind: "file" }, app)).toBe(false); // not Crewreview, or it didn't answer
    expect(shouldLinkCommand({ kind: "missing" }, app)).toBe(false);
    expect(shouldLinkCommand({ kind: "link", target: app, exists: true }, app)).toBe(false);
    expect(shouldLinkCommand({ kind: "link", target: "/Users/me/Downloads/Crewreview.app/Contents/MacOS/crewreview", exists: true }, app)).toBe(true);
    expect(shouldLinkCommand({ kind: "link", target: "/gone/crewreview", exists: false }, app)).toBe(true);
    expect(shouldLinkCommand({ kind: "link", target: "/opt/homebrew/Cellar/crewreview/0.15.0/bin/crewreview", exists: true }, app)).toBe(false);
  });
});

describe("the pull request that merges first leads its stack", () => {
  const out = (outcome: StackStanding["outcome"], rest: Partial<StackStanding> = {}): StackStanding => ({ outcome, ...rest });
  test("holds the stack while work is in flight or still actionable", () => {
    expect(holdsStack(out({ kind: "waiting", reason: "settling" }))).toBe(true);
    expect(holdsStack(out({ kind: "done", commit: "abc", replies: 0, unresolved: 0 }))).toBe(true);
    expect(holdsStack(out({ kind: "done", replies: 2, unresolved: 0 }))).toBe(true);
    expect(holdsStack(out({ kind: "failed" }))).toBe(true);
    expect(holdsStack(out({ kind: "nothing" }, { ci: "red" }))).toBe(true);
    expect(holdsStack(out({ kind: "nothing" }, { ci: "running" }))).toBe(true);
    expect(holdsStack(out({ kind: "nothing" }, { conflicts: true }))).toBe(true);
  });
  test("lets the stack go on when the pull request is round or waits on a person", () => {
    expect(holdsStack(out({ kind: "nothing" }, { ci: "green", conflicts: false }))).toBe(false);
    expect(holdsStack(out({ kind: "nothing", blocked: 2 }, { ci: "red" }))).toBe(false);
    expect(holdsStack(out({ kind: "pending" }))).toBe(false);
    expect(holdsStack(out({ kind: "harness" }))).toBe(false);
    expect(holdsStack(out({ kind: "waiting", reason: "not-yours" }))).toBe(false);
  });
});

describe("how long a pull request waits for the one below it", () => {
  const patience = 20 * 60_000;
  test("nothing below holds it: it doesn't wait", () => {
    expect(stackWait({ parentHolds: false, since: 5, now: 100, patience })).toEqual({ wait: false, since: undefined });
  });
  test("the first time it is held, it starts waiting now", () => {
    expect(stackWait({ parentHolds: true, since: undefined, now: 1000, patience })).toEqual({ wait: true, since: 1000 });
  });
  test("it keeps its start while it waits", () => {
    expect(stackWait({ parentHolds: true, since: 1000, now: 1000 + patience - 1, patience })).toEqual({ wait: true, since: 1000 });
  });
  test("once the patience has passed, it goes, and the wait starts over", () => {
    expect(stackWait({ parentHolds: true, since: 1000, now: 1000 + patience, patience })).toEqual({ wait: false, since: undefined });
  });
  test("when the one below lets go, the wait is forgotten", () => {
    expect(stackWait({ parentHolds: false, since: 1000, now: 2000, patience })).toEqual({ wait: false, since: undefined });
  });
  test("no patience at all: it never waits", () => {
    expect(stackWait({ parentHolds: true, since: undefined, now: 1000, patience: 0 }).wait).toBe(false);
  });
});
