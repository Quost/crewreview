import { useSyncExternalStore } from "react";
import { connectEvents, type LiveAgent, type LogEntry, type Status } from "../api.ts";
import { invalidate, invalidateFor } from "./resource.ts";

// What the daemon pushes over the WebSocket: its status, the agents at work, the activity log, and whether it can be
// reached at all. `changed` events don't land here: they mark cached data out of date (resource.ts).

export type Connection = "connecting" | "open" | "closed";

export interface Live {
  status?: Status;
  agents: LiveAgent[];
  log: LogEntry[];
  connection: Connection;
}

let state: Live = { agents: [], log: [], connection: "connecting" };
const listeners = new Set<() => void>();
const set = (patch: Partial<Live>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => (listeners.add(l), () => void listeners.delete(l));

/**
 * A part of the live state; the component re-renders only when that part changes. Select a part or a primitive (a
 * count), not a new object, or it re-renders on every message.
 */
export function useLive<T>(select: (s: Live) => T): T {
  return useSyncExternalStore(subscribe, () => select(state));
}

/** True while the daemon can't be reached: actions that need it are off, and a banner says so. */
export const useOffline = (): boolean => useLive((s) => s.connection === "closed");
export const isOffline = (): boolean => state.connection === "closed";

/** Which seats are busy: the Team page shows it, and no `changed` event says when it moves. */
const working = (agents: LiveAgent[]) =>
  agents
    .filter((a) => a.status === "running")
    .map((a) => `${a.seat ?? a.harness}:${a.job.repo}#${a.job.number}`)
    .sort()
    .join(",");

/** Connects to the daemon's events until the returned function is called. */
export function startLive(): () => void {
  let opened = false;
  return connectEvents(
    (m) => {
      if (m.type === "snapshot") set({ status: m.status, agents: m.agents, log: m.log });
      else if (m.type === "agents") {
        if (working(m.agents) !== working(state.agents)) invalidate("/api/team");
        set({ agents: m.agents });
      } else if (m.type === "status") set({ status: m.status });
      else if (m.type === "log") set({ log: [...state.log, m.entry].slice(-200) });
      else if (m.type === "changed" && typeof m.what === "string") invalidateFor(m.what);
    },
    (open) => {
      // Back after a break: whatever changed meanwhile sent no event that reached us, so everything is read again.
      if (open && opened) invalidate("/api/");
      if (open) opened = true;
      set({ connection: open ? "open" : "closed" });
    },
  );
}
