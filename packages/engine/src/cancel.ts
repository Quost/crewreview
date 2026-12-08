/** One job that can be cancelled: its signal goes to the harness runs, and `cancelled` says why it ended. */
export interface JobHandle {
  readonly signal: AbortSignal;
  /** You asked to cancel it (an abort from shutting down doesn't count). */
  cancelled(): boolean;
  /**
   * The point of no return: publishing (the push, the replies, the post) has begun, so cancel no longer stops the job.
   * Returns false when you had already cancelled it: the job must then stop instead of publishing. Safe to call twice.
   */
  lock(): boolean;
  end(): void;
}

/**
 * The jobs running right now, by pull request, so one of them can be stopped without touching the rest: the review or
 * the answer on `repo#number` takes a handle, and `cancel` aborts the signal of every handle on it.
 */
export class JobControl {
  private jobs = new Map<string, Set<{ ctl: AbortController; asked: boolean; locked: boolean }>>();

  begin(repo: string, number: number): JobHandle {
    const key = `${repo}#${number}`;
    const entry = { ctl: new AbortController(), asked: false, locked: false };
    const set = this.jobs.get(key) ?? new Set();
    set.add(entry);
    this.jobs.set(key, set);
    return {
      signal: entry.ctl.signal,
      cancelled: () => entry.asked,
      lock: () => {
        if (entry.asked) return false;
        entry.locked = true;
        return true;
      },
      end: () => {
        set.delete(entry);
        if (set.size === 0 && this.jobs.get(key) === set) this.jobs.delete(key);
      },
    };
  }

  /** Stop what runs on this pull request. Returns how many jobs it stopped (one that is publishing isn't stopped). */
  cancel(repo: string, number: number): number {
    const set = this.jobs.get(`${repo}#${number}`);
    if (!set) return 0;
    let n = 0;
    for (const e of set) {
      if (e.asked || e.locked) continue;
      e.asked = true;
      e.ctl.abort();
      n++;
    }
    return n;
  }

  /** Whether a job on this pull request is past the point of no return, so cancelling it would do nothing. */
  publishing(repo: string, number: number): boolean {
    for (const e of this.jobs.get(`${repo}#${number}`) ?? []) if (e.locked) return true;
    return false;
  }

  running(repo: string, number: number): boolean {
    return (this.jobs.get(`${repo}#${number}`)?.size ?? 0) > 0;
  }
}

/** The signal a job runs with: the daemon's own (shutting down) and the job's (cancelled by you). */
export function jobSignal(own: AbortSignal | undefined, job: JobHandle): AbortSignal {
  return own ? AbortSignal.any([own, job.signal]) : job.signal;
}
