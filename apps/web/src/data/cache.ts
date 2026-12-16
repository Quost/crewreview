// What the dashboard has read from the daemon, by request (the API path is the key). Pure: no React, no fetch, so it is
// tested on its own. useResource (resource.ts) puts it on screen.

export interface Entry<T = unknown> {
  data?: T;
  /** The last read failed. `data` stays: what was there before is still worth showing. */
  error?: unknown;
  /** When `data` arrived (ms). */
  at?: number;
  /** A request for it is on its way. */
  loading: boolean;
  /** Bumped by invalidate(): the data is older than what the daemon has. */
  version: number;
  /** The version the data (or the error) answers; -1 before the first answer. */
  loaded: number;
}

const EMPTY: Entry = Object.freeze({ loading: false, version: 0, loaded: -1 });

export class ResourceCache {
  private readonly entries = new Map<string, Entry>();
  private readonly inflight = new Map<string, { seq: number; version: number; promise: Promise<void> }>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private seq = 0;

  constructor(private readonly now: () => number = Date.now) {}

  /** The entry for a key. The same object until it changes, so React can compare it. */
  get<T>(key: string): Entry<T> {
    return (this.entries.get(key) ?? EMPTY) as Entry<T>;
  }

  /** Calls `listener` whenever the entry for `key` changes. */
  subscribe(key: string, listener: () => void): () => void {
    let set = this.listeners.get(key);
    if (!set) this.listeners.set(key, (set = new Set()));
    set.add(listener);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(key);
    };
  }

  /** Whether anyone on screen shows this key. */
  watched(key: string): boolean {
    return (this.listeners.get(key)?.size ?? 0) > 0;
  }

  /**
   * Whether the key should be read again: never read, invalidated since, its last read failed, or read longer than
   * `maxAge` ago. A key on its way already counts as fresh, unless it was invalidated after that request left.
   */
  needsFetch(key: string, maxAge: number): boolean {
    const e = this.get(key);
    const f = this.inflight.get(key);
    if (f) return f.version !== e.version;
    if (e.loaded < e.version || e.error !== undefined || e.at === undefined) return true;
    return this.now() - e.at >= maxAge;
  }

  /**
   * Reads a key. Two reads of the same key at once share one request; a read that an invalidation overtook is
   * replaced by a new one, and only the newest answer is kept. Never rejects: a failure is kept as the entry's error.
   */
  fetch<T>(key: string, fetcher: () => Promise<T>): Promise<void> {
    const version = this.get(key).version;
    const f = this.inflight.get(key);
    if (f && f.version === version) return f.promise;
    const seq = ++this.seq;
    this.update(key, { loading: true });
    const promise = Promise.resolve()
      .then(fetcher)
      .then(
        (data) => this.settle(key, seq, version, { data, error: undefined, at: this.now() }),
        (error: unknown) => this.settle(key, seq, version, { error: error ?? new Error() }),
      );
    this.inflight.set(key, { seq, version, promise });
    return promise;
  }

  private settle(key: string, seq: number, version: number, patch: Partial<Entry>): void {
    if (this.inflight.get(key)?.seq !== seq) return;
    this.inflight.delete(key);
    this.update(key, { ...patch, loading: false, loaded: version });
  }

  /** Puts data in the cache as if it had just been read (an action's answer, or a change made here first). */
  set<T>(key: string, data: T): void {
    this.update(key, { data, error: undefined, at: this.now(), loaded: this.get(key).version });
  }

  /** Marks every key that starts with one of the prefixes as out of date; on screen, they are read again. */
  invalidate(...prefixes: string[]): string[] {
    const hit = [...new Set([...this.entries.keys(), ...this.listeners.keys()])].filter((k) => prefixes.some((p) => k.startsWith(p)));
    for (const k of hit) this.update(k, { version: this.get(k).version + 1 });
    return hit;
  }

  /** Marks exactly this key out of date (a reload asked for by hand). */
  touch(key: string): void {
    this.update(key, { version: this.get(key).version + 1 });
  }

  /** Forgets every answer (a new login); what is on screen is read again, since each key's version moves on. */
  clear(): void {
    this.inflight.clear();
    for (const [k, e] of [...this.entries]) {
      this.entries.set(k, { loading: false, version: e.version + 1, loaded: -1 });
      this.notify(k);
    }
  }

  private update(key: string, patch: Partial<Entry>): void {
    this.entries.set(key, { ...this.get(key), ...patch });
    this.notify(key);
  }

  private notify(key: string): void {
    for (const l of this.listeners.get(key) ?? []) l();
  }
}

/** What each `changed` event from the daemon makes out of date, by API path prefix. */
export const INVALIDATES: Readonly<Record<string, readonly string[]>> = {
  inbox: ["/api/inbox"],
  history: ["/api/history", "/api/stats"],
  repos: ["/api/repos", "/api/pulls", "/api/reviews", "/api/stats", "/api/hosts"],
  settings: ["/api/settings", "/api/limits", "/api/reviews", "/api/team", "/api/lenses", "/api/reset"],
  harnesses: ["/api/harnesses", "/api/limits", "/api/team"],
  tasks: ["/api/tasks"],
  pulls: ["/api/pulls", "/api/reviews"],
  reviews: ["/api/reviews"],
  lenses: ["/api/lenses", "/api/skills"],
};

/** The prefixes a `changed` event invalidates; an unknown one (a newer daemon) invalidates everything. */
export function prefixesFor(what: string): readonly string[] {
  return INVALIDATES[what] ?? ["/api/"];
}
