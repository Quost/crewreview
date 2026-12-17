import type { AttendItem } from "./attend.ts";

/** What a stack needs to know about an open pull request. */
export interface StackPr {
  number: number;
  headRef: string;
  baseRef: string;
  headSha: string;
  fromFork: boolean;
}

/**
 * The open pull request each one sits on: the one whose branch is its base. A fork's branch lives in another
 * repository, so forks never stack, either way.
 */
export function stackParents<T extends StackPr>(prs: readonly T[]): Map<number, T> {
  const byHead = new Map<string, T>();
  for (const p of prs) if (!p.fromFork && !byHead.has(p.headRef)) byHead.set(p.headRef, p);
  const out = new Map<number, T>();
  for (const p of prs) {
    if (p.fromFork) continue;
    const parent = byHead.get(p.baseRef);
    if (parent && parent.number !== p.number) out.set(p.number, parent);
  }
  return out;
}

/**
 * The pull requests in an order where each comes after the one it sits on, so a change at the bottom of a stack
 * reaches the top in one pass. Otherwise the order given is kept; a loop (A on B on A) is cut where it closes.
 */
export function stackOrder<T extends StackPr>(prs: readonly T[]): T[] {
  const parents = stackParents(prs);
  const out: T[] = [];
  const placed = new Set<number>();
  const visiting = new Set<number>();
  const place = (p: T) => {
    if (placed.has(p.number) || visiting.has(p.number)) return;
    visiting.add(p.number);
    const parent = parents.get(p.number);
    if (parent) place(parent);
    visiting.delete(p.number);
    placed.add(p.number);
    out.push(p);
  };
  for (const p of prs) place(p);
  return out;
}

/** One stack of open pull requests, or a pull request on its own, as a person reads it: bottom first. */
export interface StackChain<T> {
  /** Stable while the bottom stays open: the bottom pull request's number. */
  id: number;
  /** The branch the bottom pull request merges into, where the whole stack lands. */
  base: string;
  /** Bottom first. In a stack that branches, each branch follows the one it sits on, depth first. */
  prs: T[];
  /** One pull request has two or more sitting on it: the stack isn't a line any more. */
  branched: boolean;
  /** The bases go round in a circle (A on B on A): it was cut where it closes. */
  loop: boolean;
}

/**
 * The open pull requests grouped into stacks, each bottom first, and the ones on their own as stacks of one. Stacks
 * keep the order of the pull request of theirs that came first.
 */
export function stackChains<T extends StackPr>(prs: readonly T[]): StackChain<T>[] {
  const parents = stackParents(prs);
  const children = new Map<number, T[]>();
  for (const p of prs) {
    const parent = parents.get(p.number);
    if (parent) children.set(parent.number, [...(children.get(parent.number) ?? []), p]);
  }
  // The bottom of each pull request's stack; in a loop, the member that came first.
  const bottomOf = new Map<number, { bottom: T; loop: boolean }>();
  for (const p of prs) {
    const seen: T[] = [];
    let at: T | undefined = p;
    while (at && !seen.includes(at)) {
      seen.push(at);
      at = parents.get(at.number);
    }
    const loop = at !== undefined;
    const bottom = loop ? prs.find((x) => seen.includes(x) && parents.has(x.number) && cycleHas(parents, x))! : seen[seen.length - 1]!;
    bottomOf.set(p.number, { bottom, loop });
  }
  const out: StackChain<T>[] = [];
  const byBottom = new Map<number, StackChain<T>>();
  for (const p of prs) {
    const { bottom, loop } = bottomOf.get(p.number)!;
    if (byBottom.has(bottom.number)) continue;
    const chain: StackChain<T> = { id: bottom.number, base: bottom.baseRef, prs: [], branched: false, loop };
    const placed = new Set<number>();
    const walk = (q: T) => {
      if (placed.has(q.number)) return;
      placed.add(q.number);
      chain.prs.push(q);
      const above = (children.get(q.number) ?? []).filter((c) => !placed.has(c.number));
      if (above.length > 1) chain.branched = true;
      for (const c of above) walk(c);
    };
    walk(bottom);
    // Anything hanging off the loop that the walk missed still belongs here.
    for (const q of prs) if (!placed.has(q.number) && bottomOf.get(q.number)!.bottom === bottom) walk(q);
    byBottom.set(bottom.number, chain);
    out.push(chain);
  }
  return out;
}

/** Where a pull request sits in its stack, as the pull requests page shows it. */
export interface StackPlace {
  /** The bottom pull request's number: the same for the whole stack. */
  id: number;
  /** 1 is the bottom, the one that merges first. */
  position: number;
  total: number;
  /** The branch the whole stack lands on. */
  base: string;
  /** The open pull request it sits on. */
  parent?: number;
  branched: boolean;
  loop: boolean;
}

/** The pull requests in reading order (stacks bottom first) and the place of each one that is in a stack. */
export function stackPlaces<T extends StackPr>(prs: readonly T[]): { order: T[]; places: Map<number, StackPlace> } {
  const parents = stackParents(prs);
  const chains = stackChains(prs);
  const places = new Map<number, StackPlace>();
  for (const c of chains) {
    if (c.prs.length < 2) continue;
    c.prs.forEach((p, i) => {
      const parent = parents.get(p.number)?.number;
      places.set(p.number, { id: c.id, position: i + 1, total: c.prs.length, base: c.base, ...(parent !== undefined ? { parent } : {}), branched: c.branched, loop: c.loop });
    });
  }
  return { order: chains.flatMap((c) => c.prs), places };
}

function cycleHas<T extends StackPr>(parents: Map<number, T>, p: T): boolean {
  let at = parents.get(p.number);
  const seen = new Set<number>();
  while (at && !seen.has(at.number)) {
    if (at.number === p.number) return true;
    seen.add(at.number);
    at = parents.get(at.number);
  }
  return false;
}

/** A pull request's link to the one below it, as last seen while both were open. */
export interface StackLink {
  parent: number;
  /** The branch of the pull request below, which was this one's base. */
  parentRef: string;
  /** Its newest head we saw. */
  parentSha: string;
}

export interface SyncInput {
  /** The pull request's base branch now. */
  baseRef: string;
  /** The open pull request it sits on, if any. */
  parent?: { number: number };
  /** The link remembered from before, if any. */
  link?: StackLink;
  /** The base's newest commit isn't in the branch yet. */
  behind: boolean;
  /** The link's last parent head is in the branch (the branch was built on it). */
  linkInHead: boolean;
}

export type SyncPlan =
  | { kind: "none" }
  /**
   * Merge the base into the branch. `stacked`: the pull request below moved. `restack`: the one below was merged
   * (often squashed) and this one now targets its base; the merge then compares from `mergeBase`, the last head
   * of the one below, so the commits it shared with that pull request don't conflict with their own squash.
   */
  | { kind: "merge"; why: "stacked" | "restack"; parent: number; mergeBase?: string };

/** Whether a branch in a stack needs its base merged in, and how. Pure: git answers `behind` and `linkInHead`. */
export function syncPlan(i: SyncInput): SyncPlan {
  if (!i.behind) return { kind: "none" };
  if (i.parent) return { kind: "merge", why: "stacked", parent: i.parent.number };
  if (i.link && i.link.parentRef !== i.baseRef && i.linkInHead) return { kind: "merge", why: "restack", parent: i.link.parent, mergeBase: i.link.parentSha };
  return { kind: "none" };
}

/**
 * Whether the remembered link has done its job: the branch moved off the pull request below and either took its
 * base in already or wasn't built on its last head. Keeping it longer would compare later merges from too far back.
 */
export function linkSpent(i: SyncInput): boolean {
  return !!i.link && i.link.parentRef !== i.baseRef && (!i.behind || !i.linkInHead);
}

/**
 * The item that merges the base into a stacked branch. Its key names both commits: a new push on either side is a
 * new try, and one left to you doesn't come back for the same pair.
 */
export function syncItem(plan: Extract<SyncPlan, { kind: "merge" }>, s: { headSha: string; baseSha: string; baseRef: string }, done: ReadonlySet<string>): AttendItem | undefined {
  const key = `sync:${s.headSha}:${s.baseSha}`;
  if (done.has(key)) return undefined;
  const text =
    plan.why === "stacked"
      ? `This branch sits on #${plan.parent} (${s.baseRef}), which moved. ${s.baseRef} has been merged into the working copy so the stack stays in line. If any file has conflict markers, resolve them keeping what both sides meant: this branch builds on ${s.baseRef}, so keep its own changes on top of what came from there.`
      : `#${plan.parent}, the pull request this branch sat on, has been merged, and this branch now targets ${s.baseRef}. ${s.baseRef} has been merged into the working copy, compared from #${plan.parent}'s last head so the commits both shared don't conflict with their squash. If any file still has conflict markers, resolve them keeping this branch's own changes on top of ${s.baseRef}.`;
  return { key, kind: "conflict", author: "", text, createdAt: "", fromCrew: false };
}

/** How long a pull request waits for the one below it, by default, before it is answered anyway. */
export const DEFAULT_STACK_PATIENCE = 20 * 60_000;

/**
 * Whether a pull request in a stack keeps waiting for the one below it. The one below leads: while it has work in
 * flight, the ones above wait, so a push there doesn't land under them. But a pull request below that is always busy
 * (a reviewer answering each round, CI, another round) would keep the ones above waiting for good, with reviews
 * piling up on them. So the wait has a limit: `since` is when it started waiting (undefined: not waiting), and once
 * `patience` has passed it is answered anyway, and the wait starts over. Pure: the caller keeps `since`.
 */
export function stackWait(i: { parentHolds: boolean; since: number | undefined; now: number; patience: number }): { wait: boolean; since: number | undefined } {
  if (!i.parentHolds) return { wait: false, since: undefined };
  const since = i.since ?? i.now;
  // Patience spent: it goes now, and the next wait starts from zero.
  if (i.now - since >= i.patience) return { wait: false, since: undefined };
  return { wait: true, since };
}

/** What happened to a pull request in a stack when the crew attended it, and what is still open on it. */
export interface StackStanding {
  /** The attendant's answer: what it did, or why it didn't. */
  outcome:
    | { kind: "nothing"; blocked?: number }
    | { kind: "waiting"; reason: "settling" | "fork" | "not-yours" | "no-push" | "stack" | "busy"; on?: number }
    | { kind: "pending" }
    | { kind: "done"; commit?: string; replies: number; unresolved: number }
    | { kind: "stale" }
    | { kind: "failed" }
    | { kind: "cancelled" }
    | { kind: "harness" }
    | { kind: "dry-run" };
  /** A conflict with the base the repository asks the crew to fix. Leave it out when the repository doesn't. */
  conflicts?: boolean;
  /** The CI state, only when the repository asks the crew to fix it. */
  ci?: "green" | "green-with-warnings" | "running" | "red" | "none" | "unknown";
}

/**
 * Whether this pull request keeps the ones above it in the stack waiting. The one that merges first leads: while
 * it has something the crew can still act on, or something in flight, the crew stays on it and goes up the stack
 * only when it is round. What waits on a person (a parked proposal, items left to you, a pull request nobody can
 * change) doesn't hold the stack, or one stuck pull request would stop the whole stack for good.
 */
export function holdsStack(s: StackStanding): boolean {
  const o = s.outcome;
  switch (o.kind) {
    case "nothing":
      if (o.blocked) return false;
      return s.conflicts === true || s.ci === "red" || s.ci === "running";
    case "waiting":
      return o.reason === "settling" || o.reason === "busy";
    case "done":
      // A push or a reply starts a new round: CI runs again and the reviewer may answer. Come back to it.
      return !!o.commit || o.replies > 0 || o.unresolved > 0;
    case "stale":
    case "failed":
      return true;
    default:
      return false;
  }
}
