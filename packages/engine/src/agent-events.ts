import { redactLog } from "@crewreview/core";

/**
 * What one agent run did, for the live board: when it started and ended, the tools it called (with short arguments),
 * what it said (cut short) and its status lines. Kept in memory only, a bounded number per run and a bounded number of
 * finished runs, and redacted before it's kept: nothing here holds a secret we recognize.
 */
export type AgentEventKind = "start" | "tool" | "message" | "status" | "end";

export interface AgentEvent {
  at: number;
  kind: AgentEventKind;
  text: string;
}

export interface AgentRun {
  id: string;
  role: string;
  harness: string;
  startedAt: number;
  endedAt?: number;
  status: "running" | "ok" | "failed";
  /** The newest events, oldest first. */
  events: AgentEvent[];
  /** Events that fell out of the buffer. */
  dropped: number;
}

/** Events kept per run. */
export const RUN_EVENTS = 100;
/** Finished runs kept after they end. */
export const FINISHED_RUNS = 20;
const TOOL_MAX = 200;
const MESSAGE_MAX = 400;
/** Text is redacted before it's cut, so a cut can't split a secret into pieces the patterns no longer see. */
const READ_MAX = 4000;

const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
/** One line, redacted, cut. A message keeps its trailing space: the next chunk goes right after it. */
const clean = (s: string, max: number, message = false) => {
  const one = redactLog(s.slice(0, READ_MAX)).replace(/\s+/g, " ");
  return clip(message ? one.trimStart() : one.trim(), max);
};

export class AgentRuns {
  private running = new Map<string, AgentRun>();
  private finished: AgentRun[] = [];

  constructor(
    private readonly perRun = RUN_EVENTS,
    private readonly keepFinished = FINISHED_RUNS,
  ) {}

  private add(run: AgentRun, e: AgentEvent): AgentEvent {
    run.events.push(e);
    const over = run.events.length - this.perRun;
    if (over > 0) {
      run.events.splice(0, over);
      run.dropped += over;
    }
    return e;
  }

  private retire(run: AgentRun): void {
    this.running.delete(run.id);
    this.finished = [...this.finished.filter((r) => r.id !== run.id), run].slice(-this.keepFinished);
  }

  /** A new run under this id; one still running under it (a retry) is retired as failed first. */
  start(id: string, role: string, harness: string, now = Date.now()): AgentEvent {
    const old = this.running.get(id);
    if (old) this.end(id, false, undefined, now);
    const run: AgentRun = { id, role, harness, startedAt: now, status: "running", events: [], dropped: 0 };
    this.running.set(id, run);
    return this.add(run, { at: now, kind: "start", text: clean(harness, TOOL_MAX) });
  }

  /**
   * One thing the harness said. Returns the event when it's worth pushing to the dashboard (tools and status lines);
   * a message chunk joins the message before it and isn't pushed on its own. stderr is left out: it's noise here and
   * the place secrets leak first.
   */
  event(id: string, e: { type: string; text: string; at?: number }): AgentEvent | undefined {
    const run = this.running.get(id);
    if (!run) return undefined;
    const at = e.at ?? Date.now();
    if (e.type === "tool") return this.add(run, { at, kind: "tool", text: clean(e.text, TOOL_MAX) });
    if (e.type === "status") return this.add(run, { at, kind: "status", text: clean(e.text, TOOL_MAX) });
    if (e.type !== "text") return undefined;
    const last = run.events[run.events.length - 1];
    if (last?.kind === "message" && last.text.length < MESSAGE_MAX) {
      // Redacted again as a whole, so a secret split across chunks is still caught.
      last.text = clean(`${last.text}${e.text}`, MESSAGE_MAX, true);
      return undefined;
    }
    const text = clean(e.text, MESSAGE_MAX, true);
    if (text.trim()) this.add(run, { at, kind: "message", text });
    return undefined;
  }

  end(id: string, ok: boolean, detail?: string, now = Date.now()): AgentEvent | undefined {
    const run = this.running.get(id);
    if (!run) return undefined;
    run.status = ok ? "ok" : "failed";
    run.endedAt = now;
    const e = this.add(run, { at: now, kind: "end", text: clean(`${ok ? "ok" : "failed"}${detail ? `: ${detail}` : ""}`, TOOL_MAX) });
    this.retire(run);
    return e;
  }

  /** The run under this id: the one running, or the latest that finished. A copy, so the caller can't change it. */
  get(id: string): AgentRun | undefined {
    const run = this.running.get(id) ?? this.finished.findLast((r) => r.id === id);
    return run ? { ...run, events: run.events.map((e) => ({ ...e })) } : undefined;
  }
}
