import type { ReactNode } from "react";

export function Card({ title, actions, children, className = "", id }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section className={`card ${className}`} id={id}>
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
