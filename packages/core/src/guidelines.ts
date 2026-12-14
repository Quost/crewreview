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

/** Words too common in paths to say anything about what a change is about. */
const GENERIC_WORDS = new Set(["src", "lib", "libs", "test", "tests", "spec", "specs", "index", "main", "mod", "app", "apps", "packages", "package", "dist", "build", "docs", "doc", "internal", "utils", "util", "common", "shared", "core", "file", "files", "type", "types", "readme", "json", "yaml", "yml", "lock"]);

/**
 * What a change is about, from its paths: the folders and file names (split at dashes, dots, underscores and
 * camelCase, short and generic words dropped) as words, and the extensions as ".ext". Lowercase, no repeats, in the
 * order first seen. Pure, so the same diff always ranks the same sections first.
 */
export function guidelineFocus(changedPaths: readonly string[]): { paths: string[]; words: string[]; extensions: string[] } {
  const paths = [...new Set(changedPaths.map((p) => p.toLowerCase()))];
  const words = new Set<string>();
  const extensions = new Set<string>();
  for (const p of changedPaths) {
    const base = p.slice(p.lastIndexOf("/") + 1);
    const dot = base.lastIndexOf(".");
    if (dot > 0 && dot < base.length - 1) extensions.add(base.slice(dot).toLowerCase());
    for (const seg of p.split("/")) {
      const stem = seg.includes(".") && seg === base ? seg.slice(0, seg.lastIndexOf(".")) : seg;
      for (const w of stem.replace(/([a-z0-9])([A-Z])/g, "$1 $2").split(/[^A-Za-z0-9]+/)) {
        const lw = w.toLowerCase();
        if (lw.length >= 4 && !GENERIC_WORDS.has(lw) && !/^\d+$/.test(lw)) words.add(lw);
      }
    }
  }
  return { paths, words: [...words], extensions: [...extensions] };
}

/**
 * How much a section of rules is about the change: a named path counts most, then a domain word, then an extension.
 * Each distinct hit counts once, so a long section doesn't win by repeating itself.
 */
export function scoreSection(text: string, focus: ReturnType<typeof guidelineFocus>): number {
  const t = text.toLowerCase();
  let score = 0;
  for (const p of focus.paths) if (t.includes(p)) score += 5;
  for (const w of focus.words) if (new RegExp(`(^|[^a-z0-9])${w}`).test(t)) score += 2;
  for (const e of focus.extensions) if (new RegExp(`(^|[^a-z0-9])${e.replace(".", "\\.")}([^a-z0-9]|$)`).test(t)) score += 1;
  return score;
}

export interface GuidelineSection {
  /** The heading line, "" for what comes before the first one. */
  heading: string;
  text: string;
}

/**
 * Split a markdown file into sections at its headings (never inside a code fence). The level is the shallowest one
 * with at least two headings, so a file with one title and several `##` parts splits at `##`. What comes before the
 * first heading of that level is the first section, with an empty heading. No such level: one section, the whole text.
 */
export function splitSections(text: string): GuidelineSection[] {
  const lines = text.split("\n");
  let fence = "";
  const heads: { i: number; level: number }[] = [];
  lines.forEach((line, i) => {
    const f = /^\s*(```+|~~~+)/.exec(line);
    if (f) {
      if (!fence) fence = f[1]![0]!;
      else if (f[1]![0] === fence) fence = "";
      return;
    }
    if (fence) return;
    const m = /^(#{1,6})\s+\S/.exec(line);
    if (m) heads.push({ i, level: m[1]!.length });
  });
  let level = 0;
  for (let l = 1; l <= 6 && !level; l++) if (heads.filter((h) => h.level === l).length >= 2) level = l;
  if (!level) return [{ heading: "", text }];
  const at = heads.filter((h) => h.level === level).map((h) => h.i);
  const out: GuidelineSection[] = [];
  if (at[0]! > 0) out.push({ heading: "", text: lines.slice(0, at[0]).join("\n") });
  at.forEach((from, k) => out.push({ heading: lines[from]!.trim(), text: lines.slice(from, at[k + 1] ?? lines.length).join("\n") }));
  return out;
}

/** One file in `room` characters: whole sections, those about the change first, the left-out headings named. Null when it can't be done by section. */
function fitBySection(text: string, room: number, focus: ReturnType<typeof guidelineFocus>, path: string): string | null {
  const sections = splitSections(text);
  if (sections.length < 2) return null;
  const named = sections.filter((s) => s.heading);
  // Room for the closing note, however many headings it ends up naming.
  const reserve = 160 + path.length + named.reduce((n, s) => n + s.heading.length + 4, 0);
  const budget = room - reserve;
  const kept = new Set<number>();
  let used = 0;
  // What comes before the first heading (the title, the gist) always goes first.
  sections.forEach((s, i) => {
    if (!s.heading && s.text.trim() && s.text.length <= budget) {
      kept.add(i);
      used += s.text.length + 1;
    }
  });
  const order = sections
    .map((s, i) => ({ i, score: s.heading ? scoreSection(s.text, focus) : -1 }))
    .filter((x) => x.score >= 0)
    .sort((a, b) => b.score - a.score || a.i - b.i);
  for (const { i } of order) {
    const len = sections[i]!.text.length + 1;
    if (used + len <= budget) {
      kept.add(i);
      used += len;
    }
  }
  if (![...kept].some((i) => sections[i]!.heading)) return null;
  const left = sections.filter((s, i) => s.heading && !kept.has(i)).map((s) => s.heading);
  const body = sections.filter((_, i) => kept.has(i)).map((s) => s.text.trimEnd()).join("\n\n");
  return `${body}\n\n[… sections left out to fit (read them in ./head/${path}): ${left.join(" | ")}]`;
}

/**
 * Which rules fit, in the order given (the ones a project names first matter most). A file over its room keeps whole
 * sections, those that mention the changed paths, extensions or words first and the rest in order while room lasts,
 * and names the headings it left out; a file without headings is cut at the room and the cut is marked. Once the
 * total is used up, the rest of the files are left out. Every cut file is named in `cut`.
 */
export function fitGuidelines(docs: readonly GuidelineDoc[], room: GuidelineRoom = GUIDELINE_ROOM, changedPaths: readonly string[] = []): { included: GuidelineDoc[]; cut: string[] } {
  const included: GuidelineDoc[] = [];
  const cut: string[] = [];
  const focus = guidelineFocus(changedPaths);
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
      const bySection = fitBySection(text, fits, focus, d.path);
      const out = bySection ?? `${text.slice(0, fits)}\n\n[… cut at ${fits} of ${text.length} characters]`;
      included.push({ path: d.path, text: out });
      cut.push(d.path);
      left -= Math.min(fits, out.length);
    } else {
      included.push({ path: d.path, text });
      left -= text.length;
    }
  }
  return { included, cut };
}

/**
 * Which cut rules the post should mention: the review guide when it was cut (it steers every lens), and a cut rules
 * file only when a finding or a rule check cites it by path. A cut that nothing depended on stays in the local log.
 */
export function guidelinesToMention(cut: readonly string[], reviewGuide: string | undefined, cited: readonly string[]): string[] {
  const text = cited.join("\n");
  return cut.filter((f) => f === reviewGuide || text.includes(f));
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
