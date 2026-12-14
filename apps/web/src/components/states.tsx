import type { ReactNode } from "react";
import { useOffline } from "../data/live.ts";
import { errorText } from "../errors.ts";
import { useT } from "../i18n.ts";

/** Nothing to show, said in words. */
export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>;
}

/** A load that failed: says so, why, and offers to try again, so a failure never looks like an empty list. */
export function ErrorState({ error, onRetry, title }: { error: unknown; onRetry: () => void; title?: string }) {
  const t = useT();
  return (
    <div className="error-state" role="alert">
      <p>
        <strong>{title ?? t.t("web.error.load")}</strong> {errorText(t, error)}
      </p>
      <button type="button" className="btn" onClick={onRetry}>
        {t.t("web.error.retry")}
      </button>
    </div>
  );
}

/**
 * The shape of what is loading, in place of a bare "Loading…": a few grey bars (or rows, for a list). A screen reader
 * hears "Loading…" once.
 */
export function Skeleton({ lines = 3, rows }: { lines?: number; rows?: number }) {
  const t = useT();
  return (
    <div className="skeleton" role="status" aria-busy="true">
      <span className="sr">{t.t("web.loading")}</span>
      {rows
        ? Array.from({ length: rows }, (_, i) => (
            <div key={i} className="sk-row" aria-hidden="true">
              <span className="sk-line sk-short" />
              <span className="sk-line" />
            </div>
          ))
        : Array.from({ length: lines }, (_, i) => <span key={i} className={`sk-line${i === lines - 1 && lines > 1 ? " sk-short" : ""}`} aria-hidden="true" />)}
    </div>
  );
}

/** Says, on every page, that the daemon can't be reached: what shows is the last thing read, and actions are off. */
export function OfflineBanner() {
  const t = useT();
  const offline = useOffline();
  return (
    <div className="live" role="status" aria-live="polite">
      {offline && <p className="notice warn offline-banner">{t.t("web.offline.banner")}</p>}
    </div>
  );
}
