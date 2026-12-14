// The queue of toasts: short messages about what an action did. Pure apart from the timer it is given, so it is tested
// without a browser; <Toaster/> (components/toaster.tsx) shows it.

export type ToastTone = "ok" | "warn" | "bad";

export interface ToastAction {
  label: string;
  run: () => void;
}

export interface Toast {
  id: number;
  tone: ToastTone;
  text: string;
  action?: ToastAction;
  /** Milliseconds on screen; undefined stays until dismissed (errors). */
  timeout?: number;
}

export interface ToastOptions {
  action?: ToastAction;
  /** Overrides the tone's time on screen; null keeps it until dismissed. */
  timeout?: number | null;
}

/** How long each tone stays. An error stays until dismissed; anything with a button stays long enough to reach it. */
export function timeoutFor(tone: ToastTone, hasAction: boolean): number | undefined {
  if (tone === "bad") return undefined;
  if (hasAction) return 10_000;
  return tone === "warn" ? 7_000 : 4_000;
}

/** Adds a toast at the end; past `max`, the oldest that would leave by itself goes first, then the oldest of all. */
export function addToast(list: readonly Toast[], toast: Toast, max: number): Toast[] {
  const next = [...list.filter((x) => !(x.text === toast.text && x.tone === toast.tone && !x.action && !toast.action)), toast];
  while (next.length > max) {
    const i = next.findIndex((x) => x.timeout !== undefined && x !== toast);
    next.splice(i >= 0 ? i : 0, 1);
  }
  return next;
}

export interface Timer {
  set: (fn: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

const browserTimer: Timer = { set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export class ToastStore {
  private list: readonly Toast[] = [];
  private readonly timers = new Map<number, unknown>();
  private readonly listeners = new Set<() => void>();
  private nextId = 1;

  constructor(
    private readonly timer: Timer = browserTimer,
    readonly max = 4,
  ) {}

  /** The toasts on screen, oldest first. The same array until it changes. */
  items = (): readonly Toast[] => this.list;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** Shows a toast and returns its id. A repeat of one already on screen (same text, no button) replaces it. */
  show(tone: ToastTone, text: string, options: ToastOptions = {}): number {
    const id = this.nextId++;
    const timeout = options.timeout === null ? undefined : (options.timeout ?? timeoutFor(tone, !!options.action));
    const before = new Set(this.list.map((x) => x.id));
    this.list = addToast(this.list, { id, tone, text, ...(options.action ? { action: options.action } : {}), ...(timeout !== undefined ? { timeout } : {}) }, this.max);
    for (const old of before) if (!this.list.some((x) => x.id === old)) this.stop(old);
    this.start(id);
    this.emit();
    return id;
  }

  dismiss(id: number): void {
    if (!this.list.some((x) => x.id === id)) return;
    this.stop(id);
    this.list = this.list.filter((x) => x.id !== id);
    this.emit();
  }

  /** Holds a toast while the pointer or focus is on it, so it can be read and its button reached. */
  pause(id: number): void {
    this.stop(id);
  }

  /** Lets it go again, for its whole time. */
  resume(id: number): void {
    if (!this.timers.has(id)) this.start(id);
  }

  /** Runs a toast's button, then dismisses it. */
  act(id: number): void {
    const toast = this.list.find((x) => x.id === id);
    this.dismiss(id);
    toast?.action?.run();
  }

  private start(id: number): void {
    const toast = this.list.find((x) => x.id === id);
    if (toast?.timeout === undefined) return;
    this.timers.set(id, this.timer.set(() => this.dismiss(id), toast.timeout));
  }

  private stop(id: number): void {
    if (!this.timers.has(id)) return;
    this.timer.clear(this.timers.get(id));
    this.timers.delete(id);
  }

  private emit(): void {
    this.listeners.forEach((l) => l());
  }
}

/** The dashboard's toasts. */
export const toasts = new ToastStore();

/** Shows the result of an action: `toast.ok(text)`, `toast.warn(text)`, `toast.bad(text, { action: { label, run } })`. */
export const toast = {
  ok: (text: string, options?: ToastOptions) => toasts.show("ok", text, options),
  warn: (text: string, options?: ToastOptions) => toasts.show("warn", text, options),
  bad: (text: string, options?: ToastOptions) => toasts.show("bad", text, options),
  dismiss: (id: number) => toasts.dismiss(id),
};
