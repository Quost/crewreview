import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { LENS_MAX_CHARS, lensTitle, parseLensFile, resolveLenses, type DiffFile, type LensFile, type LensFileError, type LensLayerEntry, type LensSource } from "@crewreview/core";
import type { AppDirs } from "./paths.ts";
import architecture from "../lenses/architecture.md" with { type: "text" };
import contracts from "../lenses/contracts.md" with { type: "text" };
import correctness from "../lenses/correctness.md" with { type: "text" };
import docs from "../lenses/docs.md" with { type: "text" };
import security from "../lenses/security.md" with { type: "text" };
import tests from "../lenses/tests.md" with { type: "text" };
import ui from "../lenses/ui.md" with { type: "text" };
import uxHeuristics from "../lenses/ux-heuristics.md" with { type: "text" };
import { listDir, showFile } from "./git.ts";

export interface Lens {
  id: string;
  title: string;
  rubric: string;
  /** Where the rubric came from: built in, the person's own (`<config>/lenses/`), or the repository's `.crewreview/lenses/`. */
  source: LensSource;
  /** The weaker layers whose text this one replaced. */
  overrides: LensSource[];
  applies(files: readonly DiffFile[]): boolean;
  /** Also answers the claims and project rules it checked, posted as a list. */
  checks?: boolean;
}

const DOC = /\.(md|mdx|markdown|rst|txt|adoc)$|(^|\/)(LICENSE|NOTICE|AUTHORS|CHANGELOG)[^/]*$/i;
const UI =
  /\.(tsx|jsx|vue|svelte|astro|html?|css|scss|sass|less|heex|leex|erb|haml|slim|swift|xib|storyboard|kt|dart|xaml)$|(^|\/)(components?|views?|screens?|pages?|ui|styles?|layouts?|templates?)\//i;

const onlyDocs = (files: readonly DiffFile[]) => files.length > 0 && files.every((f) => DOC.test(f.path));

const BUILTIN: Lens[] = [
  { id: "correctness", title: "Correctness", rubric: correctness, source: "builtin", overrides: [], applies: () => true },
  { id: "contracts", title: "Contracts", rubric: contracts, source: "builtin", overrides: [], applies: (f) => !onlyDocs(f) },
  { id: "security", title: "Security", rubric: security, source: "builtin", overrides: [], applies: (f) => !onlyDocs(f) },
  { id: "architecture", title: "Architecture", rubric: architecture, source: "builtin", overrides: [], applies: (f) => !onlyDocs(f) },
  { id: "tests", title: "Tests", rubric: tests, source: "builtin", overrides: [], applies: (f) => !onlyDocs(f) },
  { id: "ui", title: "Interface", rubric: ui, source: "builtin", overrides: [], applies: (f) => f.some((x) => UI.test(x.path)) },
  // A deeper design review, off unless asked for (review.lenses): it costs one more reading of the interface.
  { id: "ux-heuristics", title: "UX heuristics", rubric: uxHeuristics, source: "builtin", overrides: [], applies: (f) => f.some((x) => UI.test(x.path)) },
  // Claims in a description and docs left behind matter for any change, a docs-only one included.
  { id: "docs", title: "Docs and claims", rubric: docs, source: "builtin", overrides: [], applies: () => true, checks: true },
];

export const BUILTIN_LENS_IDS = BUILTIN.map((l) => l.id);

/** Which changes a built-in lens runs on: all of them, any but docs-only ones, or only those with interface files. */
export const BUILTIN_SCOPE: Record<string, "always" | "code" | "ui"> = {
  correctness: "always",
  contracts: "code",
  security: "code",
  architecture: "code",
  tests: "code",
  ui: "ui",
  "ux-heuristics": "ui",
  docs: "always",
};

/** The built-in lenses as plain data, for the skills catalog. */
export function builtinLenses(): { id: string; title: string; rubric: string }[] {
  return BUILTIN.map(({ id, title, rubric }) => ({ id, title, rubric }));
}

const LENS_DIR = ".crewreview/lenses";

/** Where a person's own lenses live. */
export const userLensDir = (dirs: Pick<AppDirs, "config">): string => join(dirs.config, "lenses");

const ID_FILE = /^([a-z0-9][a-z0-9-]*)\.md$/;

/** A person's own lenses, one `<id>.md` each. A file that doesn't parse is skipped and reported, never half-used. */
export async function readUserLenses(dir: string): Promise<{ lenses: LensFile[]; skipped: { id: string; error: LensFileError }[] }> {
  const names = (await readdir(dir).catch(() => [] as string[])).sort();
  const lenses: LensFile[] = [];
  const skipped: { id: string; error: LensFileError }[] = [];
  for (const name of names) {
    const m = ID_FILE.exec(name);
    if (!m) continue;
    const text = await readFile(join(dir, name), "utf8").catch(() => undefined);
    if (text === undefined) continue;
    const f = parseLensFile(text, m[1]!);
    if ("error" in f) skipped.push({ id: m[1]!, error: f.error });
    else lenses.push(f);
  }
  return { lenses, skipped };
}

async function readRepoLenses(root: string, rulesRef: string | "worktree"): Promise<LensLayerEntry[]> {
  let names: string[];
  if (rulesRef === "worktree") {
    names = await readdir(join(root, LENS_DIR)).catch(() => []);
  } else {
    names = await listDir(root, rulesRef, LENS_DIR);
  }
  const out: LensLayerEntry[] = [];
  for (const name of names) {
    const m = ID_FILE.exec(name);
    if (!m) continue;
    const text =
      rulesRef === "worktree"
        ? await readFile(join(root, LENS_DIR, name), "utf8").catch(() => undefined)
        : await showFile(root, rulesRef, `${LENS_DIR}/${name}`);
    if (text && text.trim()) {
      const rubric = text.slice(0, LENS_MAX_CHARS);
      out.push({ id: m[1]!, title: lensTitle(rubric, m[1]!), rubric, applies: "always" });
    }
  }
  return out;
}

const uiOnly = (files: readonly DiffFile[]) => files.some((x) => UI.test(x.path));

/** The three layers merged: what the repository says beats what the person kept, which beats the built-in. */
export function mergeLenses(user: readonly LensFile[], repo: readonly LensLayerEntry[]): Lens[] {
  const builtin = BUILTIN.map(({ id, title, rubric }): LensLayerEntry => ({ id, title, rubric }));
  const own = user.map((u): LensLayerEntry => ({ id: u.id, title: u.title, rubric: u.rubric, applies: u.applies }));
  return resolveLenses(builtin, own, repo).map((r) => {
    const base = BUILTIN.find((b) => b.id === r.id);
    // A built-in lens keeps its own rule for which changes it runs on; a lens added by a person or a repository has its own.
    const applies = base ? base.applies : r.applies === "ui" ? uiOnly : () => true;
    return { id: r.id, title: r.title, rubric: r.rubric, source: r.source, overrides: r.overrides, applies, ...(base?.checks ? { checks: true } : {}) };
  });
}

/**
 * Built-in lenses, with the person's own and the repository's taking over: `<config>/lenses/security.md` and
 * `.crewreview/lenses/security.md` replace the built-in rubric (the repository's wins), and any other `<id>.md` adds a
 * lens. Repository rules are read from `rulesRef` (the base branch for pull requests, so a change can't rewrite the rules
 * it is judged by), or from the work tree. `userDir` is optional: without it only the built-ins and the repository count.
 */
export async function loadLenses(root: string, rulesRef: string | "worktree", userDir?: string): Promise<Lens[]> {
  const user = userDir ? (await readUserLenses(userDir)).lenses : [];
  return mergeLenses(user, await readRepoLenses(root, rulesRef));
}
