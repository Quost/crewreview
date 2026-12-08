import { countOpenThreads, type CiState, type PullRequest } from "@crewreview/core";
import type { HostAdapter, Review } from "@crewreview/hosts";

/** What the pull requests page reads beyond the listing: costs a few host requests per pull request. */
export interface PullFacts {
  /** Each part is missing when its request failed: one slow or refused call doesn't hide the others. */
  reviews?: Review[];
  openThreads?: number;
  ci?: { state: CiState; failing: string[] };
}

export interface PullFactsView {
  facts?: PullFacts;
  /** Nothing read yet: a request is on its way. */
  loading: boolean;
  /** Every request failed (the last time it was tried). */
  failed: boolean;
}

interface Entry {
  key: string;
  at: number;
  facts?: PullFacts;
  failed: boolean;
}

export interface PullFactsOptions {
  /** How long what was read serves again for the same head and update time. */
  ttlMs?: number;
  /** How long to wait before asking again after every request failed. */
  retryMs?: number;
  /** Requests to the hosts at once, across every repository. */
  concurrency?: number;
  now?: () => number;
  /** Called when a read brought something different from what was shown. */
  onChange?: () => void;
}

/**
 * Reviews, threads and checks of pull requests, kept in memory for a short while. `read` never waits for the host:
 * it returns what's known (even if a little old, or from before a push) and, when that is out of date, starts a
 * read in the background that calls `onChange` once it lands. Reads run a few at a time and never throw.
 */
export class PullFactsCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Set<string>();
  private readonly queue: (() => Promise<void>)[] = [];
  private running = 0;
  private readonly ttl: number;
  private readonly retry: number;
  private readonly limit: number;
  private readonly now: () => number;

  constructor(private readonly opts: PullFactsOptions = {}) {
    this.ttl = opts.ttlMs ?? 60_000;
    this.retry = opts.retryMs ?? 15_000;
    this.limit = Math.max(1, opts.concurrency ?? 4);
    this.now = opts.now ?? Date.now;
  }

  /** The cache key: a new head or any activity on the pull request makes what was read out of date. */
  static key(repo: string, pr: Pick<PullRequest, "number" | "headSha" | "updatedAt">): string {
    return `${repo}#${pr.number}@${pr.headSha}+${pr.updatedAt}`;
  }

  read(repo: string, host: HostAdapter, pr: PullRequest): PullFactsView {
    const slot = `${repo}#${pr.number}`;
    const key = PullFactsCache.key(repo, pr);
    const entry = this.entries.get(slot);
    const fresh = entry && entry.key === key && this.now() - entry.at < (entry.failed ? this.retry : this.ttl);
    if (!fresh) this.schedule(slot, key, host, pr);
    return { facts: entry?.facts, loading: !entry, failed: entry?.failed ?? false };
  }

  /** Waits for the reads under way and those queued: for tests, and for a caller that wants the answer. */
  async idle(): Promise<void> {
    while (this.inflight.size > 0) await new Promise((r) => setTimeout(r, 1));
  }

  /** Drops what's kept for pull requests no longer listed in a repository. */
  forget(repo: string, keep: readonly number[]): void {
    const alive = new Set(keep.map((n) => `${repo}#${n}`));
    for (const slot of this.entries.keys()) if (slot.startsWith(`${repo}#`) && !alive.has(slot)) this.entries.delete(slot);
  }

  private schedule(slot: string, key: string, host: HostAdapter, pr: PullRequest): void {
    const flight = `${slot}@${key}`;
    if (this.inflight.has(flight)) return;
    this.inflight.add(flight);
    this.queue.push(async () => {
      try {
        const facts = await readFacts(host, pr);
        const failed = Object.keys(facts).length === 0;
        const before = this.entries.get(slot);
        // All requests failed: keep what was known, only note it so it isn't asked again in a tight loop.
        this.entries.set(slot, { key, at: this.now(), facts: failed ? before?.facts : facts, failed });
        if (JSON.stringify(before?.facts) !== JSON.stringify(failed ? before?.facts : facts) || (!before && failed)) this.opts.onChange?.();
      } finally {
        this.inflight.delete(flight);
      }
    });
    this.pump();
  }

  private pump(): void {
    while (this.running < this.limit && this.queue.length > 0) {
      const job = this.queue.shift()!;
      this.running++;
      void job()
        .catch(() => undefined)
        .finally(() => {
          this.running--;
          this.pump();
        });
    }
  }
}

/** Three independent requests: what one of them can't read stays out, and the others still show. */
export async function readFacts(host: HostAdapter, pr: PullRequest): Promise<PullFacts> {
  const [reviews, threads, checks] = await Promise.allSettled([host.listReviews(pr.number), host.listThreads(pr.number), host.getChecks(pr)]);
  return {
    ...(reviews.status === "fulfilled" ? { reviews: reviews.value } : {}),
    ...(threads.status === "fulfilled" ? { openThreads: countOpenThreads(threads.value) } : {}),
    ...(checks.status === "fulfilled" ? { ci: { state: checks.value.state, failing: checks.value.failing.filter((f) => !f.allowedToFail).map((f) => f.name).slice(0, 5) } } : {}),
  };
}
