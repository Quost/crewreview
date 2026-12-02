/**
 * Says when a run has gone quiet for too long. The computer's sleep doesn't count: a check that comes much later
 * than it was due means the process was suspended, and that gap is taken off the silence instead of blamed on
 * the agent. Without this, a laptop that sleeps for nine minutes kills every agent it was running.
 */
export interface StallWatch {
  /** The agent did something: printed, asked or answered. */
  activity(): void;
  /** Call on every tick. True when the run is stalled. */
  check(): boolean;
}

export function stallWatch(stallMs: number, tickMs: number, now: () => number = Date.now): StallWatch {
  let last = now();
  let lastTick = last;
  // A tick may come late under load; only a gap far past it is a suspension.
  const late = Math.max(tickMs * 3, 15_000);
  return {
    activity() {
      last = now();
    },
    check() {
      const t = now();
      const gap = t - lastTick;
      lastTick = t;
      if (gap > late) last += gap - tickMs;
      return t - last > stallMs;
    },
  };
}

/**
 * Tells progress from noise on a stream: a line counts only the first time it shows up, numbers aside. A harness
 * that prints the same warning every few seconds (a telemetry upload retrying, say) while doing nothing else
 * would otherwise keep a stuck run alive until its timeout.
 */
export function newLines(limit = 2000): (chunk: string) => boolean {
  const seen = new Set<string>();
  let partial = "";
  return (chunk) => {
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    let fresh = false;
    for (const line of lines) {
      const key = line.replace(/\d+/g, "#").trim();
      if (!key || seen.has(key)) continue;
      fresh = true;
      if (seen.size < limit) seen.add(key);
    }
    return fresh;
  };
}
