import { SEVERITIES, type Severity } from "./model.ts";

/** Hidden marker on everything Crewreview posts, so later runs can tell its own comments apart. */
export interface Marker {
  kind: "review" | "finding" | "reply" | "summary" | "round";
  /** Finding id or item key. */
  ref?: string;
  /** Crewreview version that wrote it. */
  version: string;
  /** For a finding: its severity when posted, so a later review can list it without reading translated labels. */
  severity?: Severity;
}

const PREFIX = "<!-- crewreview:";

export function makeMarker(m: Marker): string {
  const parts = [`kind=${m.kind}`, `v=${m.version}`];
  if (m.ref) parts.push(`ref=${encodeURIComponent(m.ref)}`);
  if (m.severity) parts.push(`sev=${m.severity}`);
  return `${PREFIX}${parts.join(";")} -->`;
}

export function parseMarker(body: string): Marker | undefined {
  const i = body.indexOf(PREFIX);
  if (i === -1) return undefined;
  const end = body.indexOf("-->", i);
  if (end === -1) return undefined;
  const fields = new Map<string, string>();
  for (const kv of body.slice(i + PREFIX.length, end).trim().split(";")) {
    const eq = kv.indexOf("=");
    if (eq > 0) fields.set(kv.slice(0, eq), kv.slice(eq + 1));
  }
  const kind = fields.get("kind");
  if (kind !== "review" && kind !== "finding" && kind !== "reply" && kind !== "summary" && kind !== "round") return undefined;
  const raw = fields.get("ref");
  let ref: string | undefined;
  try {
    ref = raw === undefined ? undefined : decodeURIComponent(raw);
  } catch {
    // Anyone can write a comment that looks like a marker: a broken one is no marker at all.
    return undefined;
  }
  const sev = fields.get("sev");
  const severity = SEVERITIES.find((s) => s === sev);
  return { kind, version: fields.get("v") ?? "?", ref, ...(severity ? { severity } : {}) };
}

/**
 * The text of a Crewreview finding comment without its visible heading line prefix (icon, severity name, categories).
 * Those are settings people change, so a later review must not weigh them when it compares a comment to a finding: only
 * the title and the statement count. Anything else is returned as it is.
 */
export function findingText(body: string): string {
  if (parseMarker(body)?.kind !== "finding") return body;
  const nl = body.indexOf("\n");
  const first = nl === -1 ? body : body.slice(0, nl);
  const dash = first.indexOf(" — ");
  return dash === -1 ? body : body.slice(dash + 3) + (nl === -1 ? "" : body.slice(nl));
}
