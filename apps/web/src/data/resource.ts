import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { api } from "../api.ts";
import { ResourceCache, prefixesFor, type Entry } from "./cache.ts";

/** The one cache of the dashboard: every page reads through it, so two pages asking for the same list ask once. */
export const cache = new ResourceCache();

/** A read this recent is shown as it is when a page opens again, without asking the daemon a second time. */
const FRESH_MS = 1000;

/** Marks keys out of date by prefix (`/api/repos` covers `/api/repos/acme/shop/preview` too); on screen, they reload. */
export const invalidate = (...prefixes: string[]) => cache.invalidate(...prefixes);

/** What a `changed` event from the daemon makes out of date. */
export const invalidateFor = (what: string) => cache.invalidate(...prefixesFor(what));

export interface Resource<T> {
  data: T | undefined;
  /** The last read failed. `data` may still hold what an earlier read gave. */
  error: unknown;
  /** A read is on its way (the first one, or a refresh in the background while `data` shows). */
  loading: boolean;
  /** Reads it again now; resolves with the fresh data (undefined when it failed). */
  reload: () => Promise<T | undefined>;
  /** Replaces the cached data, for an action whose answer is the new state. */
  mutate: (next: T | ((prev: T | undefined) => T)) => void;
}

const NONE: Entry = Object.freeze({ loading: false, version: 0, loaded: -1 });
const noop = () => () => {};

/**
 * Data from the daemon, by key (the API path). Shows what is cached at once and reads again in the background
 * (stale-while-revalidate); reads again when the daemon says it changed (see INVALIDATES) or when one of `deps`
 * changes. A null key reads nothing. The fetcher defaults to GET on the key.
 *
 * `keepPrevious`: while a new key loads for the first time (a filter changed), keep showing the last key's data.
 */
export function useResource<T>(key: string | null, fetcher?: (() => Promise<T>) | null, options: { deps?: readonly unknown[]; keepPrevious?: boolean } = {}): Resource<T> {
  const get = useRef(fetcher);
  get.current = fetcher;
  const run = useCallback((k: string) => cache.fetch<T>(k, () => (get.current ? get.current() : api.get<T>(k))), []);

  const subscribe = useCallback((l: () => void) => (key ? cache.subscribe(key, l) : noop()), [key]);
  const entry = useSyncExternalStore(subscribe, () => (key ? cache.get<T>(key) : (NONE as Entry<T>)));

  // On first show (or a new key): read unless a read this instant already did. When invalidated: read again.
  useEffect(() => {
    if (key && cache.needsFetch(key, FRESH_MS)) void run(key);
  }, [key, entry.version, run]);

  // A change in `deps` asks again, fresh or not.
  const depsKey = JSON.stringify(options.deps ?? []);
  const lastDeps = useRef(depsKey);
  useEffect(() => {
    if (lastDeps.current === depsKey) return;
    lastDeps.current = depsKey;
    if (key) void cache.fetch(key, () => (get.current ? get.current() : api.get<T>(key)));
  }, [depsKey, key]);

  const previous = useRef<T | undefined>(undefined);
  if (entry.data !== undefined) previous.current = entry.data;
  const data = entry.data ?? (options.keepPrevious && entry.error === undefined ? previous.current : undefined);

  const reload = useCallback(async () => {
    if (!key) return undefined;
    cache.touch(key);
    await run(key);
    const e = cache.get<T>(key);
    return e.error === undefined ? e.data : undefined;
  }, [key, run]);

  const mutate = useCallback(
    (next: T | ((prev: T | undefined) => T)) => {
      if (!key) return;
      cache.set(key, typeof next === "function" ? (next as (prev: T | undefined) => T)(cache.get<T>(key).data) : next);
    },
    [key],
  );

  return { data, error: entry.error, loading: entry.loading, reload, mutate };
}
