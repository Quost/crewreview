/** The project's written rules, as the reviewers get them. */
export interface GuidelineDoc {
  path: string;
  text: string;
}

export interface GuidelineRoom {
  /** Most characters of one file. */
  perFile: number;
  /** Most characters of all of them together. */
  total: number;
}

/** Room for a long AGENTS.md and a few more files, still a small part of what a lens reads. */
export const GUIDELINE_ROOM: GuidelineRoom = { perFile: 60_000, total: 120_000 };

/**
 * Which rules fit, in the order given (the ones a project names first matter most). A file over its room is cut and
 * the cut is marked; once the total is used up, the rest is left out. Both are named in `cut`, so the review can
 * say it didn't read every rule.
 */
export function fitGuidelines(docs: readonly GuidelineDoc[], room: GuidelineRoom = GUIDELINE_ROOM): { included: GuidelineDoc[]; cut: string[] } {
  const included: GuidelineDoc[] = [];
  const cut: string[] = [];
  let left = room.total;
  for (const d of docs) {
    const text = d.text.trim();
    if (!text) continue;
    const fits = Math.min(room.perFile, left);
    if (fits <= 0) {
      cut.push(d.path);
      continue;
    }
    if (text.length > fits) {
      included.push({ path: d.path, text: `${text.slice(0, fits)}\n\n[… cut at ${fits} of ${text.length} characters]` });
      cut.push(d.path);
      left -= fits;
    } else {
      included.push({ path: d.path, text });
      left -= text.length;
    }
  }
  return { included, cut };
}

/**
 * Where a team keeps its review guidance (what counts as serious here, what not to report, what to always check), in
 * the order that wins: Crewreview's own folder first, then the root file other review tools read too.
 */
export const REVIEW_GUIDE_FILES = [".crewreview/REVIEW.md", "REVIEW.md"] as const;

/** Most characters of the review guidance: it goes whole into every lens's and the verifier's prompt. */
export const REVIEW_GUIDE_ROOM = 32_000;

export interface ReviewGuide {
  path: string;
  text: string;
  /** Read only in part: longer than the room. */
  cut: boolean;
}

/**
 * The review guidance to follow, from what was found at each of `REVIEW_GUIDE_FILES` (null where there is none). The
 * first file with any text wins; the other is not read. Past `room` characters it is cut and the cut is marked.
 */
export function pickReviewGuide(found: readonly { path: string; text?: string | null }[], room: number = REVIEW_GUIDE_ROOM): ReviewGuide | null {
  for (const f of found) {
    const text = f.text?.trim();
    if (!text) continue;
    if (text.length <= room) return { path: f.path, text, cut: false };
    return { path: f.path, text: `${text.slice(0, room)}\n\n[… cut at ${room} of ${text.length} characters]`, cut: true };
  }
  return null;
}

/**
 * Room for the rules in ./ctx/guidelines.md. The files are also in ./head/, so a rule left out is read there on demand
 * instead of being re-sent with every turn of every agent.
 */
export const GUIDELINE_CTX_ROOM: GuidelineRoom = { perFile: 16_000, total: 24_000 };

/** How close a rules file is to the change: the depth of its folder when that folder holds a changed file, else -1. Root files are 0. */
function guidelineCloseness(path: string, changed: readonly string[]): number {
  const dir = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  // Rules kept in a dot folder (.github, .kiro) apply to the whole repository, like the root ones.
  if (dir === "" || dir.startsWith(".")) return 0;
  return changed.some((c) => c.startsWith(`${dir}/`)) ? dir.split("/").length : -1;
}

/**
 * The rules in the order they should claim room: those in folders that hold changed files first, deepest first, then the
 * root ones, then the folders the change doesn't touch. Within the same closeness the given order stays.
 */
export function rankGuidelines(docs: readonly GuidelineDoc[], changedPaths: readonly string[]): GuidelineDoc[] {
  return docs
    .map((d, i) => ({ d, i, c: guidelineCloseness(d.path, changedPaths) }))
    .sort((a, b) => {
      const ra = a.c > 0 ? 0 : a.c === 0 ? 1 : 2;
      const rb = b.c > 0 ? 0 : b.c === 0 ? 1 : 2;
      return ra - rb || (ra === 0 ? b.c - a.c : 0) || a.i - b.i;
    })
    .map((x) => x.d);
}

/** The line that opens guidelines.md when something was cut or left out, empty when nothing was. */
export function guidelinesNote(cut: readonly string[]): string {
  if (cut.length === 0) return "";
  return `(Not shown in full, to keep this file small: ${cut.join(", ")}. Read the rest in ./head/ at the same paths when a rule might matter for this change.)\n`;
}

/**
 * Keep a markdown file of `## ` sections under `max` characters. What comes before the first section is kept; sections
 * are kept whole, in order, until the next one doesn't fit; the rest is named in a closing note, so the reader knows
 * where to look. A section bigger than the room is cut at a line break.
 */
export function capSections(text: string, max: number, whereToLook: string): { text: string; left: number } {
  if (text.length <= max) return { text, left: 0 };
  const parts = text.split(/^(?=## )/m);
  let out = "";
  let i = 0;
  for (; i < parts.length; i++) {
    const p = parts[i]!;
    if (out.length + p.length <= max) {
      out += p;
      continue;
    }
    // The section that doesn't fit: cut it at a line break, if there is room for something useful.
    const room = max - out.length;
    if (room >= 500) {
      const piece = p.slice(0, room);
      out += piece.slice(0, Math.max(piece.lastIndexOf("\n"), 0) || room);
      i++;
    }
    break;
  }
  const left = parts.length - i;
  const note = `\n(Cut here to keep this file small${left > 0 ? `: ${left} more section${left === 1 ? "" : "s"} left out` : ""}. ${whereToLook})\n`;
  return { text: out.trimEnd() + "\n" + note, left };
}
