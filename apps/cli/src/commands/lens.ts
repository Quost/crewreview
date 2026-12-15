import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { configFile, duplicateLens, editConfig, exportLens, importLens, listLenses, previewImport, removeLens, userLensDir, type LensInfo, type LensStoreError } from "@crewreview/engine";
import type { Ctx } from "../ctx.ts";

export interface LensArgs {
  id?: string;
  out?: string;
  json: boolean;
  yes: boolean;
}

const problem = (c: Ctx, code: LensStoreError) => c.t.t(`lens.error.${code}` as never);

/** `crewreview lens ...`: the lenses the review reads, yours and Crewreview's. They are files, so no daemon is needed. */
export async function lens(c: Ctx, sub: string | undefined, rest: string[], a: LensArgs): Promise<number> {
  const { t } = c;
  const dir = userLensDir(c.dirs);
  const usage = () => (c.err(t.t("error.usage", { usage: t.t("lens.usage") })), 2);
  const fail = (code: LensStoreError) => (c.err(problem(c, code)), code === "not-found" || code === "builtin-unchanged" || code === "exists" ? 1 : 2);
  const need = rest[0];
  switch (sub ?? "list") {
    case "list": {
      const { lenses, skipped } = await listLenses(dir);
      const on = new Set(c.config.review.lenses);
      if (a.json) {
        c.out(JSON.stringify({ lenses: lenses.map((l) => ({ id: l.id, title: l.title, source: l.source, modified: l.modified, applies: l.applies, on: on.has(l.id) })), skipped }, null, 2));
        return 0;
      }
      const width = Math.max(...lenses.map((l) => l.id.length));
      for (const l of lenses) c.out(`${l.id.padEnd(width)}  ${t.t(on.has(l.id) ? "lens.state.on" : "lens.state.off").padEnd(8)} ${l.title}  (${sourceLabel(c, l)})`);
      for (const s of skipped) c.err(t.t("lens.list.skipped", { id: s.id, reason: problem(c, s.error) }));
      return 0;
    }
    case "show": {
      if (!need) return usage();
      const l = (await listLenses(dir)).lenses.find((x) => x.id === need);
      if (!l) return fail("not-found");
      c.out(l.rubric);
      return 0;
    }
    case "on":
    case "off": {
      if (!need) return usage();
      const l = (await listLenses(dir)).lenses.find((x) => x.id === need);
      if (!l) return fail("not-found");
      const now = c.config.review.lenses;
      const next = sub === "on" ? [...new Set([...now, need])] : now.filter((x) => x !== need);
      if (next.length === 0) return (c.err(t.t("lens.off.last")), 1);
      const r = await editConfig(configFile(c.dirs), { "review.lenses": next });
      if ("error" in r) return (c.err(t.t("error.config", { path: configFile(c.dirs), message: r.error })), 2);
      c.out(t.t(sub === "on" ? "lens.on.done" : "lens.off.done", { id: need }));
      return 0;
    }
    case "import": {
      if (!need) return usage();
      const text = await readFile(need, "utf8").catch(() => undefined);
      if (text === undefined) return (c.err(t.t("lens.file.unreadable", { file: need })), 2);
      const opts = { fileName: basename(need), ...(a.id ? { id: a.id } : {}) };
      const p = await previewImport(dir, text, opts);
      if ("error" in p) return fail(p.error);
      const replaces = p.replaces === "builtin" ? t.t("lens.import.replacesBuiltin") : p.replaces === "yours" ? t.t("lens.import.replacesYours") : t.t("lens.import.new");
      c.out(t.t("lens.import.preview", { id: p.id, title: p.lens.title, applies: t.t(`lens.applies.${p.lens.applies}` as never), replaces }));
      if (!a.yes) return (c.out(t.t("lens.import.notSaved")), 0);
      const r = await importLens(dir, text, opts);
      if ("error" in r) return fail(r.error);
      c.out(t.t("lens.saved", { id: p.id }));
      if (!c.config.review.lenses.includes(p.id)) c.out(t.t("lens.savedOff", { id: p.id }));
      return 0;
    }
    case "export": {
      if (!need) return usage();
      const r = await exportLens(dir, need);
      if ("error" in r) return fail(r.error);
      if (!a.out) return (process.stdout.write(r.text), 0);
      await writeFile(a.out, r.text);
      c.out(t.t("lens.export.done", { file: a.out }));
      return 0;
    }
    case "copy": {
      const to = rest[1];
      if (!need || !to) return usage();
      const r = await duplicateLens(dir, need, to);
      if ("error" in r) return fail(r.error);
      c.out(t.t("lens.copy.done", { from: need, to }));
      return 0;
    }
    case "reset":
    case "remove": {
      if (!need) return usage();
      const r = await removeLens(dir, need);
      if ("error" in r) return fail(r.error);
      c.out(t.t(r.builtin ? "lens.reset.done" : "lens.remove.done", { id: need }));
      return 0;
    }
    case "edit": {
      if (!need) return usage();
      return edit(c, dir, need);
    }
    default:
      return usage();
  }
}

function sourceLabel(c: Ctx, l: LensInfo): string {
  return c.t.t(l.modified ? "lens.source.modified" : l.source === "user" ? "lens.source.user" : "lens.source.builtin");
}

/** Opens the lens in $VISUAL or $EDITOR on a temporary copy, and keeps it through the same checks as any other save. */
async function edit(c: Ctx, dir: string, id: string): Promise<number> {
  const { t } = c;
  const editor = (process.env.VISUAL || process.env.EDITOR || "").trim();
  if (!editor) return (c.err(t.t("lens.edit.noEditor")), 2);
  const current = await exportLens(dir, id);
  if ("error" in current) return (c.err(problem(c, current.error)), current.error === "not-found" ? 1 : 2);
  const tmp = await mkdtemp(join(tmpdir(), "crewreview-lens-"));
  const file = join(tmp, current.fileName);
  await writeFile(file, current.text, { mode: 0o600 });
  const proc = Bun.spawn([...editor.split(/\s+/), file], { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
  if ((await proc.exited) !== 0) return (c.err(t.t("lens.edit.failed", { file })), 1);
  const text = await readFile(file, "utf8");
  if (text === current.text) {
    await rm(tmp, { recursive: true, force: true });
    c.out(t.t("lens.edit.unchanged"));
    return 0;
  }
  const r = await importLens(dir, text, { id });
  if ("error" in r) return (c.err(t.t("lens.edit.refused", { reason: problem(c, r.error), file })), 2);
  await rm(tmp, { recursive: true, force: true });
  c.out(t.t("lens.saved", { id }));
  return 0;
}
