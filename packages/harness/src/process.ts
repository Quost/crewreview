import { newLines, stallWatch } from "./stall.ts";
export interface ProcessOptions {
  argv: string[];
  cwd: string;
  env: Record<string, string>;
  stdin?: string;
  timeoutMs: number;
  stallMs?: number;
  signal?: AbortSignal;
  onStdoutLine?: (line: string) => void;
  onStderr?: (chunk: string) => void;
}

export interface ProcessResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  stalled: boolean;
  aborted: boolean;
  durationMs: number;
  spawnError?: string;
  /** Output past `MAX_OUTPUT` was dropped from the start of stdout or stderr: the end is kept. */
  truncated?: boolean;
}

const KILL_GRACE_MS = 3000;
/** How long the output may keep coming after the command exits: a process it left behind can hold the pipes. */
export const DRAIN_MS = 2000;
/** The most of stdout, and of stderr, kept in memory. Lines still reach `onStdoutLine` past it. */
export const MAX_OUTPUT = 32 * 1024 * 1024;

function pump(stream: ReadableStream<Uint8Array>, onChunk: (text: string) => void): { done: Promise<void>; cancel: () => void } {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const done = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      onChunk(decoder.decode(value, { stream: true }));
    }
    const rest = decoder.decode();
    if (rest) onChunk(rest);
  })();
  return { done, cancel: () => void reader.cancel().catch(() => {}) };
}

/** Process groups started here and still running: killed if this process exits first (POSIX). */
const groups = new Set<number>();
let exitHook = false;

function killGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {}
}

/**
 * Stop the command and everything it started. On POSIX it leads its own process group, and the whole group gets the
 * signal (while the group is still ours). On Windows, taskkill ends the tree, which it finds from the command's own
 * process: a plain kill first would end only the direct child and leave the rest out of reach.
 */
function killTree(proc: ReturnType<typeof Bun.spawn>, signal: NodeJS.Signals): void {
  const kill = () => {
    try {
      proc.kill(signal);
    } catch {}
  };
  if (process.platform !== "win32") {
    if (groups.has(proc.pid)) killGroup(proc.pid, signal);
    return kill();
  }
  try {
    const tk = Bun.spawn(["taskkill", "/T", "/F", "/PID", String(proc.pid)], { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
    void tk.exited.then(kill, kill);
  } catch {
    kill();
  }
}

/** Append, keeping at most `MAX_OUTPUT` characters: past it, the older half goes, so a flood stays cheap. */
function keep(buffer: string, text: string): { text: string; cut: boolean } {
  const next = buffer + text;
  return next.length > MAX_OUTPUT ? { text: next.slice(next.length - MAX_OUTPUT / 2), cut: true } : { text: next, cut: false };
}

/** Run a command, capture its output, and stop it on timeout, stall or abort. Never throws. */
export async function runProcess(o: ProcessOptions): Promise<ProcessResult> {
  const started = performance.now();
  let proc: ReturnType<typeof Bun.spawn>;
  try {
    proc = Bun.spawn(o.argv, {
      cwd: o.cwd,
      env: o.env,
      stdin: o.stdin === undefined ? "ignore" : new Blob([o.stdin]),
      stdout: "pipe",
      stderr: "pipe",
      // Its own process group on POSIX, so a timeout stops what it started too (Windows uses taskkill /T instead).
      detached: process.platform !== "win32",
    });
  } catch (e) {
    return {
      exitCode: null, stdout: "", stderr: "", timedOut: false, stalled: false, aborted: false,
      durationMs: performance.now() - started, spawnError: e instanceof Error ? e.message : String(e),
    };
  }

  const group = process.platform !== "win32" ? proc.pid : undefined;
  if (group !== undefined) {
    groups.add(group);
    if (!exitHook) {
      exitHook = true;
      // The group is no longer this process's: on the way out, take whatever is still running with it.
      process.once("exit", () => {
        for (const g of groups) killGroup(g, "SIGKILL");
      });
    }
  }

  let stdout = "";
  let stderr = "";
  let truncated = false;
  let pending = "";
  const tickMs = o.stallMs ? Math.min(o.stallMs, 5000) : 5000;
  const watch = stallWatch(o.stallMs ?? 0, tickMs);
  let timedOut = false;
  let stalled = false;
  let aborted = false;

  const stop = () => {
    killTree(proc, "SIGTERM");
    setTimeout(() => killTree(proc, "SIGKILL"), KILL_GRACE_MS).unref?.();
  };

  const timer = setTimeout(() => {
    timedOut = true;
    stop();
  }, o.timeoutMs);
  const stallTimer = o.stallMs
    ? setInterval(() => {
        if (watch.check()) {
          stalled = true;
          stop();
        }
      }, tickMs)
    : undefined;
  const onAbort = () => {
    aborted = true;
    stop();
  };
  o.signal?.addEventListener("abort", onAbort, { once: true });

  const out = pump(proc.stdout as ReadableStream<Uint8Array>, (text) => {
    watch.activity();
    const kept = keep(stdout, text);
    stdout = kept.text;
    truncated ||= kept.cut;
    if (!o.onStdoutLine) return;
    pending += text;
    let nl: number;
    while ((nl = pending.indexOf("\n")) !== -1) {
      o.onStdoutLine(pending.slice(0, nl).replace(/\r$/, ""));
      pending = pending.slice(nl + 1);
    }
  });
  // The same warning over and over on stderr isn't progress; stdout and any new line are.
  const fresh = newLines();
  const err = pump(proc.stderr as ReadableStream<Uint8Array>, (text) => {
    if (fresh(text)) watch.activity();
    const kept = keep(stderr, text);
    stderr = kept.text;
    truncated ||= kept.cut;
    o.onStderr?.(text);
  });

  const exitCode = await proc.exited;
  // Something it started in the background can keep the pipes open long after: wait a little, then stop it and move on.
  let drain: ReturnType<typeof setTimeout> | undefined;
  const drained = await Promise.race([
    Promise.allSettled([out.done, err.done]).then(() => true),
    new Promise<false>((resolve) => (drain = setTimeout(() => resolve(false), DRAIN_MS))),
  ]);
  clearTimeout(drain);
  if (!drained) {
    if (group !== undefined) killGroup(group, "SIGKILL");
    out.cancel();
    err.cancel();
  }
  if (group !== undefined) groups.delete(group);
  if (pending && o.onStdoutLine) o.onStdoutLine(pending);
  clearTimeout(timer);
  if (stallTimer) clearInterval(stallTimer);
  o.signal?.removeEventListener("abort", onAbort);

  return { exitCode, stdout, stderr, timedOut, stalled, aborted, durationMs: performance.now() - started, ...(truncated ? { truncated } : {}) };
}

/** Find an executable on PATH. */
/** Where `name` is on this PATH, or on another one (the PATH a background service starts with). */
/**
 * Find an executable on PATH. Always the current PATH: Bun.which alone uses the one the process started with, and the
 * desktop app sets a fuller one later (an app opened from the Dock starts with a bare PATH).
 */
export function which(name: string, path: string = process.env.PATH ?? ""): string | undefined {
  return Bun.which(name, { PATH: path }) ?? undefined;
}

/** First line of `<exe> --version`, or undefined. */
export async function versionOf(executable: string, args: string[] = ["--version"]): Promise<string | undefined> {
  const r = await runProcess({ argv: [executable, ...args], cwd: process.cwd(), env: { ...process.env, NO_COLOR: "1" } as Record<string, string>, timeoutMs: 15000 });
  if (r.exitCode !== 0) return undefined;
  const line = (r.stdout || r.stderr).trim().split("\n")[0]?.trim();
  return line || undefined;
}
