import { countOpenThreads, summarizeReviews, type CiState, type PullRequest, type ReviewSummary } from "@crewreview/core";
import { HostError, type HostAdapter } from "@crewreview/hosts";

/** What the pull requests page reads beyond the listing: costs a few host requests per pull request. */
export interface PullFacts {
  /** Each part is missing when it was never read: one slow or refused call doesn't hide the others. */
  review?: ReviewSummary;
  openThreads?: number;
  ci?: { state: CiState; failing: string[] };
}

export type FactPart = keyof PullFacts;

export interface PullFactsView {
  facts?: PullFacts;
  /** Nothing read yet: a request is on its way. */
  loading: boolean;
  /** Every request failed (the last time it was tried). */
  failed: boolean;
  /** Parts shown from an earlier read because the last try for them failed. */
  stale: FactPart[];
}

interface Entry {
  repo: string;
  key: string;
  at: number;
  /** Not before this time is it read again. */
  until: number;
  facts?: PullFacts;
  stale: FactPart[];
  failed: boolean;
  /** Total failures in a row: the longer, the longer the wait. */
  failures: number;
}

export interface PullFactsOptions {
  /** How long what was read serves again for the same head and update time. */
  ttlMs?: number;
  /** The wait after the first total failure; it doubles with each one in a row, up to `maxRetryMs`. */
  retryMs?: number;
  maxRetryMs?: number;
  /** Requests to the hosts at once, across every repository. */
  concurrency?: number;
  now?: () => number;
  /** Called once when the reads under way and queued are done and brought something different from what was shown. */
  onChange?: () => void;
}

const PARTS: FactPart[] = ["review", "openThreads", "ci"];

/**
 * Reviews, threads and checks of pull requests, kept in memory for a short while. `read` never waits for the host:
 * it returns what's known (even if a little old, or from before a push) and, when that is out of date, starts a
 * read in the background. Reads run a few at a time and never throw. `onChange` is called once when the queue
 * drains, not once per pull request: the page reloads on it, and each reload costs host requests.
 */
export class PullFactsCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Set<string>();
  private readonly queue: (() => Promise<void>)[] = [];
  private running = 0;
  private dirty = false;
  private readonly ttl: number;
  private readonly retry: number;
  private readonly maxRetry: number;
  private readonly limit: number;
  private readonly now: () => number;

  constructor(private readonly opts: PullFactsOptions = {}) {
    this.ttl = opts.ttlMs ?? 60_000;
    this.retry = opts.retryMs ?? 15_000;
    this.maxRetry = Math.max(this.retry, opts.maxRetryMs ?? 300_000);
    this.limit = Math.max(1, opts.concurrency ?? 4);
    this.now = opts.now ?? Date.now;
  }

  /** The cache key: a new head or any activity on the pull request makes what was read out of date. */
  static key(repo: string, pr: Pick<PullRequest, "number" | "headSha" | "updatedAt">): string {
    return `${repo}#${pr.number}@${pr.headSha}+${pr.updatedAt}`;
  }

  /** `me`: the account the token belongs to; its own approval doesn't count as someone else's. */
  read(repo: string, host: HostAdapter, pr: PullRequest, me = ""): PullFactsView {
    const slot = `${repo}#${pr.number}`;
    const key = PullFactsCache.key(repo, pr);
    const entry = this.entries.get(slot);
    const fresh = entry && entry.key === key && this.now() < entry.until;
    if (!fresh) this.schedule(slot, key, repo, host, pr, me);
    return { facts: entry?.facts, loading: !entry, failed: entry?.failed ?? false, stale: entry?.stale ?? [] };
  }

  /** Waits for the reads under way and those queued: for tests, and for a caller that wants the answer. */
  async idle(): Promise<void> {
    while (this.inflight.size > 0 || this.running > 0) await new Promise((r) => setTimeout(r, 1));
  }

  /** Drops what's kept for pull requests no longer listed in a repository. */
  forget(repo: string, keep: readonly number[]): void {
    const alive = new Set(keep.map((n) => `${repo}#${n}`));
    for (const [slot, e] of this.entries) if (e.repo === repo && !alive.has(slot)) this.entries.delete(slot);
  }

  /** Drops what's kept for repositories that are no longer linked (or no longer shown). */
  forgetRepos(keep: readonly string[]): void {
    const alive = new Set(keep);
    for (const [slot, e] of this.entries) if (!alive.has(e.repo)) this.entries.delete(slot);
  }

  /** How long to wait after the `failures`-th failure in a row: doubling, capped, and never before the host's say. */
  private backoff(failures: number, hostRetryAt?: number): number {
    const own = Math.min(this.retry * 2 ** Math.max(0, failures - 1), this.maxRetry);
    return Math.max(own, hostRetryAt !== undefined ? hostRetryAt - this.now() : 0);
  }

  private schedule(slot: string, key: string, repo: string, host: HostAdapter, pr: PullRequest, me: string): void {
    const flight = `${slot}@${key}`;
    if (this.inflight.has(flight)) return;
    this.inflight.add(flight);
    this.queue.push(async () => {
      try {
        const before = this.entries.get(slot);
        const read = await readFacts(host, pr, me);
        const got = PARTS.filter((k) => read.facts[k] !== undefined);
        const failed = got.length === 0;
        // A part that failed keeps what was known for it (marked stale); the ones that landed replace theirs.
        const facts: PullFacts = { ...before?.facts, ...read.facts };
        const stale = PARTS.filter((k) => facts[k] !== undefined && read.facts[k] === undefined);
        const failures = failed ? (before?.failures ?? 0) + 1 : 0;
        const at = this.now();
        const until = failed ? at + this.backoff(failures, read.retryAt) : at + this.ttl;
        const entry: Entry = { repo, key, at, until, facts: Object.keys(facts).length > 0 ? facts : undefined, stale, failed, failures };
        this.entries.set(slot, entry);
        if (!before || JSON.stringify([before.facts, before.stale, before.failed]) !== JSON.stringify([entry.facts, entry.stale, entry.failed])) this.dirty = true;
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
          if (this.running === 0 && this.queue.length === 0 && this.dirty) {
            this.dirty = false;
            try {
              this.opts.onChange?.();
            } catch {
              // A listener that throws must not stop the reads.
            }
          }
        });
    }
  }
}

/**
 * Three independent requests: what one of them can't read stays out, and the others still show. A request that
 * throws before it even starts (a bug in an adapter) counts as a failed one. `retryAt`: the latest time a host
 * asked us to wait until (rate limit, Retry-After).
 */
export async function readFacts(host: HostAdapter, pr: PullRequest, me = ""): Promise<{ facts: PullFacts; retryAt?: number }> {
  const call = async <T>(f: () => Promise<T>): Promise<T> => f();
  const [reviews, threads, checks] = await Promise.allSettled([call(() => host.listReviews(pr.number)), call(() => host.listThreads(pr.number)), call(() => host.getChecks(pr))]);
  const retryAt = [reviews, threads, checks].flatMap((r) => (r.status === "rejected" && r.reason instanceof HostError && r.reason.retryAt ? [r.reason.retryAt] : [])).sort((a, b) => b - a)[0];
  const facts: PullFacts = {
    ...(reviews.status === "fulfilled" ? { review: summarizeReviews({ reviews: reviews.value, author: pr.author, skip: me ? [me] : [], headSha: pr.headSha, requestedReviewers: pr.requestedReviewers, requestedTeams: pr.requestedTeams }) } : {}),
    ...(threads.status === "fulfilled" ? { openThreads: countOpenThreads(threads.value) } : {}),
    ...(checks.status === "fulfilled" ? { ci: { state: checks.value.state, failing: checks.value.failing.filter((f) => !f.allowedToFail).map((f) => f.name).slice(0, 5) } } : {}),
  };
  return { facts, ...(retryAt ? { retryAt } : {}) };
}
