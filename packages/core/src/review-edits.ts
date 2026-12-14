import { decideVerdict, type Verdict, type VerdictPolicy } from "./verdict.ts";
import { SEVERITIES, severityRank, type CiState, type Finding, type LensResult, type Severity } from "./model.ts";
import { trustLevel, type Trust } from "./trust.ts";
import { redactSecrets } from "./untrusted.ts";

/** A person's change to one finding before it's posted. Absent fields stay as the review wrote them. */
export interface FindingEdit {
  id: string;
  title?: string;
  body?: string;
  severity?: Severity;
}

/** What a person changed in a review before approving it: findings to leave out, and findings to reword or re-rate. */
export interface ReviewEdits {
  drop: string[];
  edit: FindingEdit[];
}

/** The same limit a lens title gets. */
export const EDIT_TITLE_MAX = 200;
/** Room for a long statement, not for pasting a file. */
export const EDIT_BODY_MAX = 8000;
const MAX_IDS = 500;
const ID = /^[A-Za-z0-9_.-]{1,40}$/;

/**
 * Edited text is plain text, held to the same rules as what a model writes: secrets we recognize are redacted, control
 * characters go, and it can't open an HTML comment, so it can't forge the hidden marker a later run reads.
 */
export function cleanEditText(raw: string, o: { max: number; singleLine: boolean }): string {
  let s = raw.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "");
  if (o.singleLine) s = s.replace(/\s+/g, " ");
  s = redactSecrets(s.trim()).replace(/<!--/g, "&lt;!--");
  return s.slice(0, o.max).trim();
}

/** Whether there is anything to change. */
export function hasEdits(e: ReviewEdits | undefined): e is ReviewEdits {
  return Boolean(e && (e.drop.length || e.edit.length));
}

/**
 * The edits from a request, checked: ids that look like finding ids, a severity from the list, text within its
 * limit. Absent or null: no edits. An empty title is refused; an empty body is allowed (the title says it all).
 */
export function parseReviewEdits(v: unknown): { edits?: ReviewEdits } | { error: string } {
  if (v === undefined || v === null) return {};
  if (typeof v !== "object" || Array.isArray(v)) return { error: "edits" };
  const o = v as Record<string, unknown>;
  const drop = o.drop ?? [];
  const edit = o.edit ?? [];
  if (!Array.isArray(drop) || drop.length > MAX_IDS || !drop.every((x) => typeof x === "string" && ID.test(x))) return { error: "edits.drop" };
  if (!Array.isArray(edit) || edit.length > MAX_IDS) return { error: "edits.edit" };
  const out: FindingEdit[] = [];
  const seen = new Set<string>();
  for (const raw of edit) {
    if (!raw || typeof raw !== "object") return { error: "edits.edit" };
    const e = raw as Record<string, unknown>;
    if (typeof e.id !== "string" || !ID.test(e.id) || seen.has(e.id)) return { error: "edits.edit.id" };
    seen.add(e.id);
    const one: FindingEdit = { id: e.id };
    if (e.severity !== undefined) {
      if (!(SEVERITIES as readonly unknown[]).includes(e.severity)) return { error: "edits.edit.severity" };
      one.severity = e.severity as Severity;
    }
    if (e.title !== undefined) {
      if (typeof e.title !== "string") return { error: "edits.edit.title" };
      const title = cleanEditText(e.title, { max: EDIT_TITLE_MAX, singleLine: true });
      if (!title) return { error: "edits.edit.title" };
      one.title = title;
    }
    if (e.body !== undefined) {
      if (typeof e.body !== "string" || e.body.length > EDIT_BODY_MAX * 2) return { error: "edits.edit.body" };
      one.body = cleanEditText(e.body, { max: EDIT_BODY_MAX, singleLine: false });
    }
    out.push(one);
  }
  return { edits: { drop: [...new Set(drop as string[])], edit: out } };
}

function sortFindings(list: readonly Finding[]): Finding[] {
  return [...list].sort((a, b) => severityRank(a.severity) - severityRank(b.severity) || a.path.localeCompare(b.path) || a.line - b.line);
}

function editOne(f: Finding, e: FindingEdit | undefined): Finding {
  if (!e) return f;
  const out: Finding = { ...f };
  if (e.title !== undefined) out.title = e.title;
  if (e.body !== undefined) out.body = e.body;
  if (e.severity !== undefined && e.severity !== f.severity) {
    out.severity = e.severity;
    // Notes on how the severity came to be (capped by Crewreview, moved by the verifier) don't describe a person's
    // choice: they go, so the post doesn't say "downgraded from major" on a finding someone set to blocker.
    delete out.capped;
    if (out.verification && (out.verification.action === "downgrade" || out.verification.action === "upgrade")) delete out.verification;
  }
  return out;
}

/**
 * Apply edits to a review's findings: the fresh ones and the ones the discussion already raised (which still count in
 * the verdict). An id that is in neither is an error, so a stale page can't silently post something else.
 */
export function applyFindingEdits(
  findings: readonly Finding[],
  repeated: readonly Finding[],
  edits: ReviewEdits,
): { findings: Finding[]; repeated: Finding[] } | { error: "unknown-finding"; ids: string[] } {
  const known = new Set([...findings, ...repeated].map((f) => f.id));
  const unknown = [...edits.drop, ...edits.edit.map((e) => e.id)].filter((id) => !known.has(id));
  if (unknown.length) return { error: "unknown-finding", ids: [...new Set(unknown)] };
  const drop = new Set(edits.drop);
  const byId = new Map(edits.edit.map((e) => [e.id, e]));
  const apply = (list: readonly Finding[]) => sortFindings(list.filter((f) => !drop.has(f.id)).map((f) => editOne(f, byId.get(f.id))));
  return { findings: apply(findings), repeated: apply(repeated) };
}

/** What the verdict of a finished review rests on, besides its findings. */
export interface ReviseInput {
  findings: readonly Finding[];
  repeated: readonly Finding[];
  lenses: readonly LensResult[];
  ci: CiState;
  /** Names of the checks that failed, when CI is red (they decide merge readiness). */
  ciFailing?: readonly string[];
  changedLines: number;
  verifierRan: boolean;
  partial: boolean;
}

export interface Revised {
  findings: Finding[];
  repeated: Finding[];
  trust: Trust;
  verdict: Verdict;
}

/**
 * A review after a person's edits, with its trust and verdict decided again by the same rules as the review itself.
 * The verdict never comes from the request: dropping the only blocker can turn a change request into a comment or an
 * approval (if the policy allows one), and raising a finding to blocker can request changes.
 */
export function reviseReview(i: ReviseInput, edits: ReviewEdits, policy: VerdictPolicy): Revised | { error: "unknown-finding"; ids: string[] } {
  const applied = applyFindingEdits(i.findings, i.repeated, edits);
  if ("error" in applied) return applied;
  const all = [...applied.findings, ...applied.repeated];
  const trust = trustLevel({ findings: all, lenses: i.lenses, ci: i.ci, ...(i.ciFailing ? { ciFailing: i.ciFailing } : {}), changedLines: i.changedLines, maxChangedLines: policy.approveMaxChangedLines, verifierRan: i.verifierRan, partial: i.partial });
  const verdict = decideVerdict({ findings: all, lenses: i.lenses, ci: i.ci, changedLines: i.changedLines, verifierRan: i.verifierRan, partial: i.partial, trust }, policy);
  return { ...applied, trust, verdict };
}
