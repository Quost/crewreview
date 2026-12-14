import { useCallback, useSyncExternalStore } from "react";

// One clock per interval, shared by everything that shows a time, so only those re-render when it ticks (not the app).

interface Clock {
  now: number;
  listeners: Set<() => void>;
  handle?: ReturnType<typeof setInterval>;
}

const clocks = new Map<number, Clock>();

function clock(interval: number): Clock {
  let c = clocks.get(interval);
  if (!c) clocks.set(interval, (c = { now: Date.now(), listeners: new Set() }));
  return c;
}

function subscribe(interval: number, listener: () => void): () => void {
  const c = clock(interval);
  c.listeners.add(listener);
  if (!c.handle) {
    c.now = Date.now();
    c.handle = setInterval(() => {
      c.now = Date.now();
      c.listeners.forEach((l) => l());
    }, interval);
  }
  return () => {
    c.listeners.delete(listener);
    if (c.listeners.size === 0) {
      clearInterval(c.handle);
      clocks.delete(interval);
    }
  };
}

/** The time now, updated every `interval` ms. Re-renders only the component that asks. */
export function useNow(interval = 1000): number {
  const listen = useCallback((l: () => void) => subscribe(interval, l), [interval]);
  return useSyncExternalStore(listen, () => clock(interval).now);
}

/** How often a relative time ("5 seconds ago", "in 3 minutes") needs to change: often when it is close, rarely when far. */
export function tickFor(at: number, now = Date.now()): number {
  const away = Math.abs(at - now);
  return away < 60_000 ? 1000 : away < 3_600_000 ? 15_000 : 300_000;
}
