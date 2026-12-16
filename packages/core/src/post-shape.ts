// The shape of what a person reads on the pull request, decided in code: which reasons are worth saying twice, how
// much of a finding shows before the fold, which findings are one comment, and when a fix can be applied in one click.
// Pure functions, so the post renders the same from the same report.
import type { Finding, Severity } from "./model.ts";

/** A verdict reason, and the trust or merge reasons that already say the same thing in the line above it. */
const SAID_ABOVE: Readonly<Record<string, readonly string[]>> = {
  "ci-not-green": ["ci-red", "ci-red-unrelated", "ci-pending"],
  "lens-failed": ["lens-failed", "files-unread"],
  "partial-review": ["some-lenses"],
  "verifier-missing": ["verifier-missing"],
  "verifier-skipped": ["verifier-skipped"],
  "blocking-findings": ["blocker-open"],
  "unverified-blockers": ["blocker-open"],
  "findings-block-approval": ["blocker-open", "major-open"],
  "diff-too-large": ["too-large"],
};

/** The verdict reasons that the trust and merge lines did not already give, in their order. */
export function newReasons<R extends string>(verdict: readonly R[], above: readonly string[]): R[] {
  return verdict.filter((r) => !(SAID_ABOVE[r] ?? []).some((a) => above.includes(a)));
}

export const MAX_TITLE_CHARS = 72;
export const MAX_VISIBLE_WORDS = 60;
export const MAX_VISIBLE_SENTENCES = 3;

export interface ShapedFinding {
  /** At most MAX_TITLE_CHARS, cut at a word and marked with an ellipsis when the original was longer. */
  title: string;
  /** What shows: what is wrong, who it hurts and the fix. */
  visible: string;
  /** The rest, word for word, folded under it. Empty when everything fit. Nothing is ever dropped. */
  folded: string;
}

const words = (s: string) => s.split(/\s+/).filter(Boolean).length;

/** Sentence ends: a period, question or exclamation mark followed by space, not inside a code span. */
function sentences(text: string): string[] {
  const out: string[] = [];
  let start = 0;
  let inCode = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === "`") inCode = !inCode;
    if (inCode || !".!?".includes(ch)) continue;
    const next = text[i + 1];
    if (next === undefined || /\s/.test(next)) {
      out.push(text.slice(start, i + 1));
      start = i + 1;
    }
  }
  if (start < text.length) out.push(text.slice(start));
  return out.map((s) => s.trim()).filter(Boolean);
}

/**
 * Splits a finding for the post: a short title, the first sentences that fit the budget, and the rest folded. A body
 * that is already short comes back whole. Code blocks and lists are left whole: they fold as one piece after the prose.
 */
export function shapeFinding(f: Pick<Finding, "title" | "body">): ShapedFinding {
  const rawTitle = f.title.trim().replace(/\s+/g, " ");
  let title = rawTitle;
  let longTitle = "";
  if ([...rawTitle].length > MAX_TITLE_CHARS) {
    const cut = rawTitle.slice(0, MAX_TITLE_CHARS - 1);
    const at = cut.lastIndexOf(" ");
    title = `${(at > 30 ? cut.slice(0, at) : cut).replace(/[\s,;:.-]+$/, "")}…`;
    longTitle = rawTitle;
  }
  const body = f.body.trim();
  // The first paragraph is prose; anything after a blank line, a fence or a list starts the fold as it is. Read line
  // by line rather than with one regular expression, so a long run of blank lines can't make it slow.
  const all = body.split("\n");
  let cut = all.length;
  for (let i = 1; i < all.length; i++) {
    const l = all[i]!.trimStart();
    if (l === "" || l.startsWith("```") || l.startsWith("- ") || l.startsWith("* ")) {
      cut = i;
      break;
    }
  }
  const lead = all.slice(0, cut).map((l) => l.trim()).filter(Boolean).join(" ");
  const tail = all.slice(cut).join("\n").trim();
  const parts = sentences(lead);
  const shown: string[] = [];
  for (const s of parts) {
    if (shown.length >= MAX_VISIBLE_SENTENCES) break;
    if (shown.length > 0 && words([...shown, s].join(" ")) > MAX_VISIBLE_WORDS) break;
    shown.push(s);
  }
  const rest = parts.slice(shown.length).join(" ");
  const folded = [longTitle, rest, tail].filter(Boolean).join("\n\n");
  return { title, visible: shown.join(" ") || lead, folded };
}

const RANK: Record<Severity, number> = { blocker: 0, major: 1, minor: 2, nit: 3 };

/** A place a merged finding also points at. */
export interface AlsoAt {
  path: string;
  line: number;
}

/**
 * One comment per cause: findings the model tagged with the same `cause`, in the same file and from the same lens, are
 * one finding on the first place, with the other places listed. A finding without a cause is never merged, and neither
 * are two with different causes, files or lenses. The merged one keeps the highest severity of the group.
 */
export function mergeByCause<F extends Finding>(findings: readonly F[]): (F & { alsoAt?: AlsoAt[] })[] {
  const out: (F & { alsoAt?: AlsoAt[] })[] = [];
  const groups = new Map<string, number>();
  for (const f of findings) {
    const cause = f.cause?.trim().toLowerCase();
    const key = cause ? `${f.path}\u0000${f.lens}\u0000${cause}` : undefined;
    const at = key === undefined ? undefined : groups.get(key);
    if (at === undefined) {
      if (key !== undefined) groups.set(key, out.length);
      out.push({ ...f });
      continue;
    }
    const kept = out[at]!;
    const severity = RANK[f.severity] < RANK[kept.severity] ? f.severity : kept.severity;
    out[at] = { ...kept, severity, alsoAt: [...(kept.alsoAt ?? []), { path: f.path, line: f.line }] };
  }
  return out;
}

/**
 * The text for a one-click suggested change, or undefined when it can't be offered safely. The comment sits on one
 * line, so the suggestion must replace exactly that line: the finding names one line (no `endLine`, or the same one),
 * the line is on the right side of the diff, and the text is code rather than a fenced description. When the model
 * gave no `endLine`, only a one-line replacement is taken, since a longer one may have meant more lines. Otherwise the
 * post keeps the folded snippet.
 */
export function suggestionFor(f: Pick<Finding, "line" | "endLine" | "suggestion">, rightLines: ReadonlySet<number> | undefined): string | undefined {
  const text = f.suggestion?.replace(/^\n+/, "").trimEnd();
  if (!text || !rightLines?.has(f.line)) return undefined;
  if (/^\s*```/m.test(text)) return undefined;
  if (f.endLine !== undefined && f.endLine !== f.line) return undefined;
  if (f.endLine === undefined && text.includes("\n")) return undefined;
  return text;
}
