import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { LENS_ID, lensTitle, parseLensFile, serializeLensFile, suggestLensId, type LensApplies, type LensFile, type LensFileError } from "@crewreview/core";
import { builtinLenses, BUILTIN_SCOPE, readUserLenses } from "./lenses.ts";

/** What the dashboard and the CLI show and change: the lenses a person can see, and the ones they keep. */
export const MAX_USER_LENSES = 100;

export type LensStoreError = LensFileError | "no-id" | "too-many" | "not-found" | "builtin-unchanged" | "exists";

export interface LensInfo {
  id: string;
  title: string;
  rubric: string;
  /** Whose text is in use: Crewreview's own, or the person's. */
  source: "builtin" | "user";
  /** There is a built-in lens with this id. */
  builtin: boolean;
  /** A built-in lens that the person replaced. */
  modified: boolean;
  /** The built-in text under a replaced lens, to compare with and to go back to. */
  factory?: { title: string; rubric: string };
  /** Which changes it runs on. */
  applies: "always" | "code" | "ui";
  basedOn?: string;
}

const file = (dir: string, id: string) => join(dir, `${id}.md`);

/** Every built-in lens, with the person's version where they made one, then the lenses they added. */
export async function listLenses(dir: string): Promise<{ lenses: LensInfo[]; skipped: { id: string; error: LensFileError }[] }> {
  const { lenses: own, skipped } = await readUserLenses(dir);
  const mine = new Map(own.map((l) => [l.id, l]));
  const builtin = builtinLenses();
  const out: LensInfo[] = builtin.map((b) => {
    const u = mine.get(b.id);
    const scope = BUILTIN_SCOPE[b.id] ?? "always";
    return u
      ? { id: b.id, title: u.title, rubric: u.rubric, source: "user", builtin: true, modified: true, factory: { title: b.title, rubric: b.rubric }, applies: scope, ...(u.basedOn ? { basedOn: u.basedOn } : {}) }
      : { id: b.id, title: b.title, rubric: b.rubric, source: "builtin", builtin: true, modified: false, applies: scope };
  });
  for (const u of own) if (!builtin.some((b) => b.id === u.id)) out.push({ id: u.id, title: u.title, rubric: u.rubric, source: "user", builtin: false, modified: false, applies: u.applies, ...(u.basedOn ? { basedOn: u.basedOn } : {}) });
  return { lenses: out, skipped };
}

async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(join(path, ".."), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    await writeFile(tmp, text, { mode: 0o600 });
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

export interface LensInput {
  id: string;
  rubric: string;
  title?: string;
  applies?: string;
  basedOn?: string;
}

/**
 * Keeps a lens. The text is checked exactly as when it is read back, so what is saved is what loads. Saving a built-in
 * lens with its own text removes the person's version instead of keeping a copy of it.
 */
export async function saveLens(dir: string, input: LensInput): Promise<{ lens: LensFile; reverted: boolean } | { error: LensStoreError }> {
  if (!LENS_ID.test(input.id)) return { error: "bad-id" };
  const draft = { id: input.id, title: (input.title ?? lensTitle(input.rubric, input.id)) || input.id, applies: (input.applies ?? "always") as LensApplies, ...(input.basedOn ? { basedOn: input.basedOn } : {}), rubric: input.rubric };
  const parsed = parseLensFile(serializeLensFile(draft), input.id);
  if ("error" in parsed) return parsed;
  const base = builtinLenses().find((b) => b.id === input.id);
  if (base && parsed.rubric === base.rubric.trim()) {
    await rm(file(dir, input.id), { force: true });
    return { lens: parsed, reverted: true };
  }
  const { lenses } = await readUserLenses(dir);
  if (!lenses.some((l) => l.id === input.id) && lenses.length >= MAX_USER_LENSES) return { error: "too-many" };
  await writeAtomic(file(dir, input.id), serializeLensFile(parsed));
  return { lens: parsed, reverted: false };
}

export interface ImportPreview {
  id: string;
  lens: LensFile;
  /** What saving it would replace: a built-in lens, one of the person's, or nothing. */
  replaces: "builtin" | "yours" | null;
}

const withoutName = (text: string) => text.replace(/^(---\r?\n(?:[^\n]*\n)*?)name[ \t]*:[^\n]*\n/i, "$1");

/** What an uploaded file would become, with nothing written. The id comes from the caller, else from the file. */
export async function previewImport(dir: string, text: string, opts: { fileName?: string; id?: string } = {}): Promise<ImportPreview | { error: LensStoreError }> {
  const id = opts.id ?? suggestLensId(text, opts.fileName);
  if (!id) return { error: "no-id" };
  const lens = parseLensFile(opts.id ? withoutName(text) : text, id);
  if ("error" in lens) return lens;
  const { lenses } = await readUserLenses(dir);
  const replaces = lenses.some((l) => l.id === id) ? "yours" : builtinLenses().some((b) => b.id === id) ? "builtin" : null;
  return { id, lens, replaces };
}

/** Saves what `previewImport` showed. */
export async function importLens(dir: string, text: string, opts: { fileName?: string; id?: string } = {}): Promise<{ lens: LensFile; replaces: ImportPreview["replaces"] } | { error: LensStoreError }> {
  const p = await previewImport(dir, text, opts);
  if ("error" in p) return p;
  const saved = await saveLens(dir, { id: p.id, rubric: p.lens.rubric, title: p.lens.title, applies: p.lens.applies, ...(p.lens.basedOn ? { basedOn: p.lens.basedOn } : {}) });
  return "error" in saved ? saved : { lens: saved.lens, replaces: p.replaces };
}

/** Removes the person's lens, or their version of a built-in one. A built-in lens with no version of theirs stays. */
export async function removeLens(dir: string, id: string): Promise<{ removed: true; builtin: boolean } | { error: LensStoreError }> {
  if (!LENS_ID.test(id)) return { error: "bad-id" };
  const { lenses } = await readUserLenses(dir);
  if (!lenses.some((l) => l.id === id)) return { error: builtinLenses().some((b) => b.id === id) ? "builtin-unchanged" : "not-found" };
  await rm(file(dir, id), { force: true });
  return { removed: true, builtin: builtinLenses().some((b) => b.id === id) };
}

/** The lens in use, as a file to hand to someone: `<id>.md`. */
export async function exportLens(dir: string, id: string): Promise<{ fileName: string; text: string } | { error: LensStoreError }> {
  const { lenses } = await listLenses(dir);
  const l = lenses.find((x) => x.id === id);
  if (!l) return { error: LENS_ID.test(id) ? "not-found" : "bad-id" };
  const applies: LensApplies = l.applies === "ui" ? "ui" : "always";
  return { fileName: `${id}.md`, text: serializeLensFile({ id, title: l.title, applies, ...(l.basedOn ? { basedOn: l.basedOn } : {}), rubric: l.rubric }) };
}

/** A new lens of the person's from any lens in use, with the text as it is now. */
export async function duplicateLens(dir: string, from: string, to: string, title?: string): Promise<{ lens: LensFile } | { error: LensStoreError }> {
  if (!LENS_ID.test(to)) return { error: "bad-id" };
  const { lenses } = await listLenses(dir);
  const src = lenses.find((x) => x.id === from);
  if (!src) return { error: "not-found" };
  if (lenses.some((x) => x.id === to)) return { error: "exists" };
  const r = await saveLens(dir, { id: to, rubric: src.rubric, title: title?.trim() || `${src.title} (copy)`, applies: src.applies === "ui" ? "ui" : "always", basedOn: from });
  return "error" in r ? r : { lens: r.lens };
}

/** The text on disk of a lens of the person's, for tests and the CLI's editor. */
export const readLensText = (dir: string, id: string) => readFile(file(dir, id), "utf8").catch(() => undefined);
