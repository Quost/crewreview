import type { ReactNode } from "react";
import { tickFor, useNow } from "../data/now.ts";
import { duration, relative, useT } from "../i18n.ts";

/**
 * A time said relative to now ("5 minutes ago", "in 2 hours"), kept fresh by itself: only this re-renders as the
 * clock moves. `format` puts it in a sentence; the full date shows on hover.
 */
export function RelativeTime({ at, format, className }: { at: number; format?: (when: string) => ReactNode; className?: string }) {
  const t = useT();
  const now = useNow(tickFor(at));
  const when = relative(t, at, now);
  return (
    <time dateTime={new Date(at).toISOString()} title={new Date(at).toLocaleString(t.locale)} className={className}>
      {format ? format(when) : when}
    </time>
  );
}

/** How long something has run ("1m 05s"), counting while it runs; fixed once it has ended. */
export function Elapsed({ from, to, className }: { from: number; to?: number; className?: string }) {
  return to === undefined ? <Running from={from} className={className} /> : <span className={className}>{duration(to - from)}</span>;
}

function Running({ from, className }: { from: number; className?: string }) {
  const now = useNow(1000);
  return <span className={className}>{duration(now - from)}</span>;
}
