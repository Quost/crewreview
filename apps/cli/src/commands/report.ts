import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { createTechReport, loadRepos, MAX_REPORT_DAYS, registryFor, reposFile } from "@crewreview/engine";
import { conformanceStore, openStore, type Ctx } from "../ctx.ts";

/**
 * Write the file so that it is never readable by others, not even for a moment and even when a world-readable file of
 * that name exists: the text goes to a new file made with mode 600, which then replaces the old one.
 */
export async function writePrivateFile(path: string, text: string): Promise<void> {
  const tmp = join(dirname(path), `.${basename(path)}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
  const fh = await open(tmp, "wx", 0o600);
  try {
    try {
      await fh.writeFile(text);
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** `crewreview report`: one local file to paste into an AI. Reads the store, the state folder and the config; sends nothing. */
export async function report(c: Ctx, o: { days?: string; repo?: string; out?: string }): Promise<number> {
  const { t } = c;
  let days: number | undefined;
  if (o.days !== undefined) {
    days = /^\d+$/.test(o.days) ? Number(o.days) : Number.NaN;
    if (!(days >= 1 && days <= MAX_REPORT_DAYS)) {
      c.err(t.t("report.badDays", { max: MAX_REPORT_DAYS }));
      return 2;
    }
  }
  const repos = await loadRepos(reposFile(c.dirs));
  if (o.repo !== undefined && !repos.some((r) => r.id === o.repo)) {
    c.err(t.t("error.unknownRepo", { id: o.repo }));
    return 2;
  }
  const store = openStore(c);
  try {
    const r = await createTechReport({ dirs: c.dirs, config: c.config, version: c.version, store, conformance: conformanceStore(c), registry: registryFor(c.config), repos }, { days, repo: o.repo });
    const path = resolve(o.out ?? r.fileName);
    try {
      // It describes this machine's setup and failures: readable by its owner only, like the rest of the state.
      await writePrivateFile(path, r.markdown);
    } catch (e) {
      c.err(t.t("report.writeFailed", { path, message: e instanceof Error ? e.message : String(e) }));
      return 1;
    }
    c.out(t.t("report.written", { path, kb: Math.max(1, Math.round(Buffer.byteLength(r.markdown) / 1024)), days: r.report.window.days }));
    c.out(c.style.dim(t.t("report.notSent")));
    return 0;
  } finally {
    store.close();
  }
}
