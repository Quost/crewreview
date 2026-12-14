import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { api, inDesktopApp } from "./api.ts";
import { errorText } from "./errors.ts";
import { useT } from "./i18n.ts";

export function Pill({ tone = "neutral", title, children }: { tone?: "neutral" | "ok" | "warn" | "bad" | "accent" | "live"; title?: string; children: ReactNode }) {
  return (
    <span className={`pill pill-${tone}`} title={title}>
      {children}
    </span>
  );
}

export function Card({ title, actions, children, className = "" }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={`card ${className}`}>
      {(title || actions) && (
        <header className="card-head">
          {title && <h2>{title}</h2>}
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children}
    </section>
  );
}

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

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Toggle({ checked, onChange, label, describedBy }: { checked: boolean; onChange: (v: boolean) => void; label: string; describedBy?: string }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={checked} aria-describedby={describedBy} onChange={(e) => onChange(e.target.checked)} />
      <span className="track" aria-hidden="true" />
      <span>{label}</span>
    </label>
  );
}

/**
 * Opens a page on another site. In a browser it opens a new tab. In the desktop app a new window does nothing
 * (WebKitGTK), so the click navigates this window instead: the app's navigation handler sees an outside address,
 * opens it in the system browser and keeps this page where it is.
 */
export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  const t = useT();
  return (
    <a
      href={href}
      className={`ext-link${className ? ` ${className}` : ""}`}
      target="_blank"
      rel="noreferrer noopener"
      onClick={(e) => {
        if (!inDesktopApp() || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        if (!/^https?:\/\//i.test(href)) return;
        e.preventDefault();
        window.location.assign(href);
      }}
    >
      {children}
      <svg className="ext-icon" viewBox="0 0 16 16" width="0.8em" height="0.8em" aria-hidden="true" focusable="false">
        <path d="M9 2h5v5M14 2 7.5 8.5M12 9.5V13a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      <span className="sr"> ({t.t("web.link.external")})</span>
    </a>
  );
}

const SEV_TONE = { blocker: "bad", major: "warn", minor: "accent", nit: "neutral" } as const;
export function SeverityPill({ severity, label }: { severity: keyof typeof SEV_TONE; label: string }) {
  return <Pill tone={SEV_TONE[severity]}>{label}</Pill>;
}

/** The text of a finding or a reply: `code` spans as code, everything else as plain text (never HTML). */
export function Inline({ text }: { text: string }) {
  return (
    <>
      {text.split(/(`[^`\n]+`)/g).map((part, i) =>
        part.length > 2 && part.startsWith("`") && part.endsWith("`") ? <code key={i}>{part.slice(1, -1)}</code> : part,
      )}
    </>
  );
}

/** A light badge: a small label with an optional tone. */
export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "ok" | "warn" | "bad" | "accent" | "live" }) {
  return <span className={`badge-soft ${tone === "neutral" ? "" : tone}`}>{children}</span>;
}

/** An avatar with initials (or one letter), colored by tone. */
export function Avatar({ label, size = 30, tone = "accent" }: { label: string; size?: number; tone?: "ok" | "warn" | "bad" | "accent" | "live" }) {
  const initials = label
    .split(/\s+/)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
  return (
    <span
      className={`avatar-simple ${tone}`}
      aria-label={label}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.4) }}
    >
      {initials}
    </span>
  );
}

/** A statistic card: a big number and its label. */
export function StatCard({ value, label, tone }: { value: ReactNode; label: ReactNode; tone?: "ok" | "warn" | "bad" | "accent" | "live" }) {
  return (
    <div className="stat-card">
      <span className={`badge-soft ${tone ?? ''}`}>{label}</span>
      <div className="value">{value}</div>
    </div>
  );
}

/** A page title with its actions on the right. */
export function SectionHead({ title, actions }: { title: ReactNode; actions?: ReactNode }) {
  return (
    <header className="page-head">
      <h1>{title}</h1>
      {actions && <div className="card-actions">{actions}</div>}
    </header>
  );
}

/**
 * Proves an agent's locks with a real run: the button starts the proof, "proving…" shows while it runs (the list
 * updates when it ends), or the failed result. Where reviews need the proof (ACP and custom agents) it is offered until
 * it passes; with `any`, any agent not proven yet can be (the harnesses table), since a built-in one is trusted but not
 * yet shown to hold its lock.
 */
export function ProveButton({ h, any, write }: { h: { id: string; review?: string; proving?: boolean; capabilities?: { write: boolean }; conformance?: { readOnly?: string; writeScope?: string; at?: string } }; any?: boolean; write?: boolean }) {
  const t = useT();
  const [asked, setAsked] = useState(false);
  // The click shows "proving" at once; the list takes over from there and says when it ended.
  useEffect(() => {
    if (h.proving) setAsked(false);
  }, [h.proving]);
  useEffect(() => setAsked(false), [h.conformance?.at]);
  if (write) {
    // The write test, once the read-only one is recorded: a harness that failed it (or never ran it) can try again.
    if (!h.capabilities?.write || !h.conformance?.readOnly || h.conformance.writeScope === "pass") return null;
    if (h.proving || asked) return <Pill tone="live">{t.t("web.setup.proving")}</Pill>;
  } else {
    if (h.proving || asked) return <Pill tone="live">{t.t("web.setup.proving")}</Pill>;
    if (h.review === "failed-conformance") return <Pill tone="bad">{t.t("web.setup.proofFailed")}</Pill>;
    if (h.review !== "needs-conformance" && !(any && !h.conformance?.readOnly)) return null;
  }
  return (
    <button
      className="btn ghost sm"
      title={t.t("web.setup.proveHint")}
      onClick={() => {
        setAsked(true);
        api.post(`/api/harnesses/${h.id}/prove`).catch(() => setAsked(false));
      }}
    >
      {t.t(write ? "web.setup.proveWrite" : "web.setup.prove")}
    </button>
  );
}

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])';

/**
 * A modal dialog: named by its title, focus moves in (to the element marked data-autofocus, else the first control),
 * Tab stays inside, Esc calls onClose, and focus goes back to where it was when it closes.
 */
export function Dialog({ title, onClose, children, actions }: { title: string; onClose: () => void; children: ReactNode; actions: ReactNode }) {
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const first = box.current?.querySelector<HTMLElement>("[data-autofocus]") ?? box.current?.querySelector<HTMLElement>(FOCUSABLE) ?? box.current;
    first?.focus();
    return () => before?.focus?.();
  }, []);
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close.current();
      return;
    }
    if (e.key !== "Tab" || !box.current) return;
    const items = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
    if (!items.length) return e.preventDefault();
    const [a, z] = [items[0]!, items[items.length - 1]!];
    if (e.shiftKey && (document.activeElement === a || !box.current.contains(document.activeElement))) (e.preventDefault(), z.focus());
    else if (!e.shiftKey && (document.activeElement === z || !box.current.contains(document.activeElement))) (e.preventDefault(), a.focus());
  };
  return createPortal(
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close.current()}>
      <div ref={box} className="dialog" role="dialog" aria-modal="true" aria-labelledby={`${id}-title`} tabIndex={-1} onKeyDown={onKeyDown}>
        <h2 id={`${id}-title`}>{title}</h2>
        <div className="dialog-body">{children}</div>
        <div className="row dialog-actions">{actions}</div>
      </div>
    </div>,
    document.body,
  );
}

/** Asks before something that can't be undone: what will happen, the action, and a way out (focused first). */
export function ConfirmDialog({ title, children, confirm, keep, danger, onConfirm, onCancel }: { title: string; children: ReactNode; confirm: string; keep: string; danger?: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      actions={
        <>
          <button type="button" className={`btn ${danger ? "danger" : "primary"}`} onClick={onConfirm}>
            {confirm}
          </button>
          <button type="button" className="btn ghost" onClick={onCancel} data-autofocus>
            {keep}
          </button>
        </>
      }
    >
      <p>{children}</p>
    </Dialog>
  );
}

/** One line of a reset: what it is called, what it is now, what it becomes. */
export interface ResetRow {
  label: string;
  from: string;
  to: string;
}

/** Asks before a reset fills a form with the recommended defaults, and lists exactly what would change. */
export function ResetDialog({ title, rows, onConfirm, onCancel }: { title: string; rows: ResetRow[]; onConfirm: () => void; onCancel: () => void }) {
  const t = useT();
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      actions={
        rows.length ? (
          <>
            <button type="button" className="btn primary" onClick={onConfirm}>
              {t.t("web.reset.confirm")}
            </button>
            <button type="button" className="btn ghost" onClick={onCancel} data-autofocus>
              {t.t("web.reset.cancel")}
            </button>
          </>
        ) : (
          <button type="button" className="btn ghost" onClick={onCancel} data-autofocus>
            {t.t("web.reset.close")}
          </button>
        )
      }
    >
      {rows.length ? (
        <>
          <p>{t.t("web.reset.intro")}</p>
          <ul className="reset-list">
            {rows.map((r, i) => (
              <li key={`${r.label}-${i}`}>{t.t("web.reset.change", { name: r.label, from: r.from, to: r.to })}</li>
            ))}
          </ul>
        </>
      ) : (
        <p>{t.t("web.reset.none")}</p>
      )}
    </Dialog>
  );
}

/** The button that starts a reset. `what` names the part being reset, for a screen reader. */
export function ResetButton({ onClick, what }: { onClick: () => void; what: string }) {
  const t = useT();
  return (
    <button type="button" className="btn ghost sm" onClick={onClick} aria-label={t.t("web.reset.what", { what })}>
      {t.t("web.reset.button")}
    </button>
  );
}
