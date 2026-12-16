/**
 * The lens files a person keeps: parsing and checking one, writing it back, and deciding which text wins when the same
 * lens exists in more than one place. Pure; reading and writing the files is the engine's job.
 *
 * Precedence, strongest first: the repository (read from the base branch), then the person's own, then the built-in.
 */

/** The most characters a rubric may hold, here and in a repository's `.crewreview/lenses/`. */
export const LENS_MAX_CHARS = 20_000;

/** A lens id is a file name: lowercase letters, digits and dashes, starting with a letter or digit. */
export const LENS_ID = /^[a-z0-9][a-z0-9-]{0,63}$/;

export type LensApplies = "always" | "ui";
export type LensSource = "builtin" | "user" | "repo";

export const LENS_APPLIES: readonly LensApplies[] = ["always", "ui"];

/** One lens as kept on disk: a Markdown rubric with an optional frontmatter. */
export interface LensFile {
  id: string;
  title: string;
  /** Which changes the lens runs on. A built-in lens replaced by this one keeps its own rule. */
  applies: LensApplies;
  /** The id of the lens this was copied from, when it was. */
  basedOn?: string;
  rubric: string;
}

export type LensFileError = "bad-id" | "empty" | "too-long" | "bad-char" | "bad-frontmatter" | "name-mismatch" | "bad-applies" | "bad-based-on";

const clean = (text: string) => text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");

/** The title a rubric gives itself: its first `# heading`, else the id. */
export function lensTitle(rubric: string, id: string): string {
  // Line by line: one regular expression over the whole text could be slowed down by a crafted upload.
  for (const line of rubric.split("\n")) {
    if (line.startsWith("#") && /\s/.test(line[1] ?? "")) {
      const title = line.slice(1).trim();
      if (title) return title;
    }
  }
  return id;
}

/** Takes the dashes off both ends, without a regular expression that a long run of dashes would slow down. */
function trimDashes(s: string): string {
  let a = 0;
  let b = s.length;
  while (a < b && s[a] === "-") a++;
  while (b > a && s[b - 1] === "-") b--;
  return s.slice(a, b);
}

/**
 * Reads a lens file. The frontmatter is optional: between a first `---` line and the next one, `key: value` per line,
 * with `name` (must equal the id), `title`, `applies` (always or ui) and `based-on`. Everything after it is the rubric.
 * Nothing is cut: a rubric over the limit is refused, so an upload never loses its end without saying so.
 */
export function parseLensFile(text: string, id: string): LensFile | { error: LensFileError } {
  if (!LENS_ID.test(id)) return { error: "bad-id" };
  const lines = clean(text).split("\n");
  const meta = new Map<string, string>();
  let body = lines;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end < 0) return { error: "bad-frontmatter" };
    for (const line of lines.slice(1, end)) {
      const m = /^([A-Za-z][A-Za-z0-9_-]*)\s*:\s*(.*)$/.exec(line);
      if (m) meta.set(m[1]!.toLowerCase(), m[2]!.trim().replace(/^["'](.*)["']$/, "$1"));
    }
    body = lines.slice(end + 1);
  }
  const rubric = body.join("\n").trim();
  if (!rubric) return { error: "empty" };
  if (rubric.includes("\u0000") || meta.get("title")?.includes("\u0000")) return { error: "bad-char" };
  if (rubric.length > LENS_MAX_CHARS) return { error: "too-long" };
  const name = meta.get("name");
  if (name && name !== id) return { error: "name-mismatch" };
  const applies = meta.get("applies") ?? "always";
  if (!(LENS_APPLIES as readonly string[]).includes(applies)) return { error: "bad-applies" };
  const basedOn = meta.get("based-on");
  if (basedOn && !LENS_ID.test(basedOn)) return { error: "bad-based-on" };
  const title = (meta.get("title") || lensTitle(rubric, id)).replace(/\s+/g, " ").slice(0, 120);
  return { id, title, applies: applies as LensApplies, ...(basedOn ? { basedOn } : {}), rubric };
}

/** The file for a lens: a frontmatter, a blank line, the rubric. Reading it back gives the same lens. */
export function serializeLensFile(f: LensFile): string {
  const head = ["---", `name: ${f.id}`, `title: ${f.title.replace(/[\r\n]+/g, " ")}`, `applies: ${f.applies}`];
  if (f.basedOn) head.push(`based-on: ${f.basedOn}`);
  head.push("---");
  return `${head.join("\n")}\n\n${f.rubric.trim()}\n`;
}

/**
 * A lens id for an upload: the `name` in its frontmatter, else the file name, else its title. Lowercased, with runs of
 * anything else turned into one dash. Undefined when nothing usable is left.
 */
export function suggestLensId(text: string, fileName?: string): string | undefined {
  const slug = (s: string) => trimDashes(trimDashes(s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-")).slice(0, 64));
  const lines = clean(text).split("\n");
  let name = "";
  let body = lines;
  if (lines[0]?.trim() === "---") {
    const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
    if (end > 0) {
      name = lines.slice(1, end).map((l) => /^name\s*:\s*(.+)$/i.exec(l)?.[1] ?? "").find(Boolean) ?? "";
      body = lines.slice(end + 1);
    }
  }
  const fromFile = fileName ? slug(fileName.replace(/\.(md|markdown|txt)$/i, "")) : "";
  const fromTitle = slug(lensTitle(body.join("\n"), ""));
  for (const c of [slug(name), fromFile, fromTitle]) if (c && LENS_ID.test(c)) return c;
  return undefined;
}

/** What each layer knows about a lens. `applies` only matters for a lens no built-in has. */
export interface LensLayerEntry {
  id: string;
  title: string;
  rubric: string;
  applies?: LensApplies;
}

export interface ResolvedLens extends LensLayerEntry {
  /** The layer whose text is used. */
  source: LensSource;
  /** The weaker layers this one replaced, weakest first. */
  overrides: LensSource[];
}

/**
 * Merges the three layers. A lens keeps the place it first appeared in (the built-ins in their order, then the person's
 * own, then the repository's), and the strongest layer that has it supplies the text.
 */
export function resolveLenses(builtin: readonly LensLayerEntry[], user: readonly LensLayerEntry[], repo: readonly LensLayerEntry[]): ResolvedLens[] {
  const out = new Map<string, ResolvedLens>();
  const add = (list: readonly LensLayerEntry[], source: LensSource) => {
    for (const e of list) {
      const prev = out.get(e.id);
      out.set(e.id, { ...e, source, overrides: prev ? [...prev.overrides, prev.source] : [] });
    }
  };
  add(builtin, "builtin");
  add(user, "user");
  add(repo, "repo");
  return [...out.values()];
}
