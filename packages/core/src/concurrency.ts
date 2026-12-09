/** Run tasks with at most `limit` in flight. Results keep the input order. Never rejects: failures are captured. */
export async function mapLimit<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      try {
        results[i] = { status: "fulfilled", value: await fn(items[i]!, i) };
      } catch (reason) {
        results[i] = { status: "rejected", reason };
      }
    }
  };
  const n = Math.max(1, Math.min(limit, items.length));
  await Promise.all(Array.from({ length: n }, worker));
  return results;
}

/** A counting semaphore: at most `limit` holders at once, served first come, first served. */
export class Limiter {
  private free: number;
  private waiting: { grant: () => void }[] = [];

  constructor(readonly limit: number) {
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError(`limit must be a whole number of at least 1, got ${limit}`);
    this.free = limit;
  }

  /** Slots held right now. */
  get active(): number {
    return this.limit - this.free;
  }

  /** Tasks waiting for a slot. */
  get queued(): number {
    return this.waiting.length;
  }

  /**
   * Wait for a slot. The answer is the function that gives it back (safe to call twice). Rejects when the signal
   * aborts while waiting; the place in line is dropped and no slot is taken.
   */
  acquire(signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) return Promise.reject(signal.reason ?? new Error("aborted"));
    return new Promise((resolve, reject) => {
      const take = () => {
        let released = false;
        resolve(() => {
          if (released) return;
          released = true;
          this.pass();
        });
      };
      if (this.free > 0 && this.waiting.length === 0) {
        this.free--;
        return take();
      }
      const entry = {
        grant: () => {
          signal?.removeEventListener("abort", onAbort);
          take();
        },
      };
      const onAbort = () => {
        const i = this.waiting.indexOf(entry);
        if (i >= 0) this.waiting.splice(i, 1);
        reject(signal!.reason ?? new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  /** Run `fn` holding a slot; the slot is given back when it finishes or throws. */
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    const release = await this.acquire(signal);
    try {
      return await fn();
    } finally {
      release();
    }
  }

  private pass(): void {
    const next = this.waiting.shift();
    if (next) next.grant();
    else this.free++;
  }
}
