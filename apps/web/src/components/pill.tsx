import type { ReactNode } from "react";

export type Tone = "neutral" | "ok" | "warn" | "bad" | "accent" | "live";

export function Pill({ tone = "neutral", title, children }: { tone?: Tone; title?: string; children: ReactNode }) {
  return (
    <span className={`pill pill-${tone}`} title={title}>
      {children}
    </span>
  );
}

/** A light badge: a small label with an optional tone. */
export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: Tone }) {
  return <span className={`badge-soft ${tone === "neutral" ? "" : tone}`}>{children}</span>;
}

const SEV_TONE = { blocker: "bad", major: "warn", minor: "accent", nit: "neutral" } as const;
export function SeverityPill({ severity, label }: { severity: keyof typeof SEV_TONE; label: string }) {
  return <Pill tone={SEV_TONE[severity]}>{label}</Pill>;
}
