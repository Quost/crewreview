import { useCallback, useRef, useState } from "react";
import { errorText } from "../errors.ts";
import { useT } from "../i18n.ts";
import { isOffline, useOffline } from "./live.ts";
import { invalidate } from "./resource.ts";
import { toast, type ToastOptions, type ToastTone } from "./toasts.ts";

/** A toast picked from an action's result: its tone and text (and a button, for Undo). */
export interface ToastSpec extends ToastOptions {
  tone: ToastTone;
  text: string;
}

export interface ActionOptions<A extends unknown[], R> {
  /** Said when it worked: a text, or one made from the result (`{ tone, text }` to say it worked only in part). */
  success?: string | ((result: R, ...args: A) => string | ToastSpec | undefined);
  /** Said when it failed: a text, or one made from the error. By default, "That didn't work" and the reason. */
  error?: string | ((err: unknown, ...args: A) => string | undefined);
  /** API prefixes to read again once it ends, whether it worked or not. */
  invalidate?: readonly string[];
  /** Tells calls apart (a row's id), for isBusy(key). */
  key?: (...args: A) => string;
}

export interface Action<A extends unknown[], R> {
  /** Runs it. Resolves with the result, or undefined when it failed or could not start; it never rejects. */
  run: (...args: A) => Promise<R | undefined>;
  /** Any call is on its way. */
  busy: boolean;
  /** The call with this key (see `key`) is on its way. */
  isBusy: (key: string) => boolean;
  /** Why it can't run now (the daemon is out of reach), for a disabled button's title; undefined when it can. */
  blocked: string | undefined;
}

/**
 * An action that talks to the daemon: tracks that it is busy, says how it went in a toast, and reads the data it
 * changed again. While the daemon can't be reached it doesn't start, and `blocked` says why.
 */
export function useAction<A extends unknown[], R>(fn: (...args: A) => Promise<R>, options: ActionOptions<A, R> = {}): Action<A, R> {
  const t = useT();
  const offline = useOffline();
  const [pending, setPending] = useState<readonly string[]>([]);
  const latest = useRef({ fn, options, t });
  latest.current = { fn, options, t };

  const run = useCallback(async (...args: A): Promise<R | undefined> => {
    const { fn, options: o, t } = latest.current;
    if (isOffline()) {
      toast.warn(t.t("web.offline.action"));
      return undefined;
    }
    const key = o.key?.(...args) ?? "";
    setPending((p) => [...p, key]);
    try {
      const result = await fn(...args);
      const said = typeof o.success === "function" ? o.success(result, ...args) : o.success;
      if (typeof said === "string") toast.ok(said);
      else if (said) toast[said.tone](said.text, said);
      return result;
    } catch (err) {
      const said = typeof o.error === "function" ? o.error(err, ...args) : (o.error ?? t.t("web.action.failed", { error: errorText(t, err) }));
      if (said) toast.bad(said);
      return undefined;
    } finally {
      setPending((p) => {
        const i = p.indexOf(key);
        return i < 0 ? p : [...p.slice(0, i), ...p.slice(i + 1)];
      });
      if (o.invalidate?.length) invalidate(...o.invalidate);
    }
  }, []);

  const isBusy = useCallback((key: string) => pending.includes(key), [pending]);
  return { run, busy: pending.length > 0, isBusy, blocked: offline ? t.t("web.offline.action") : undefined };
}
