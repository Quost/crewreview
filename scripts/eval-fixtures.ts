#!/usr/bin/env bun
// Reviews the planted-defect fixtures in eval/fixtures/ with the local review, as many times as asked, and scores each
// run with the same scoring as `crewreview eval`. Agents run for real, so this spends quota; nothing is posted.
//
//   bun scripts/eval-fixtures.ts [--fixture ui-list,ui-form] [--runs 3] [--lens ui] [--json out.json]
//
// The settings come from your config as usual; point XDG_CONFIG_HOME (or CREWREVIEW_HOME) at a copy to compare a
// profile or a preset without touching your own.
import { cp, mkdtemp, readdir, readFile, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { parseEvalCase, scoreEval, summarizeEval, type EvalScore } from "../packages/core/src/index.ts";

const root = join(import.meta.dir, "..");
const { values: v } = parseArgs({
  options: { fixture: { type: "string" }, runs: { type: "string", default: "1" }, lens: { type: "string" }, json: { type: "string" } },
});
const all = (await readdir(join(root, "eval", "fixtures"))).sort();
const picked = v.fixture ? v.fixture.split(",") : all;
const runs = Math.max(1, Number.parseInt(v.runs ?? "1", 10) || 1);

async function sh(cmd: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: process.env });
  const [out, err] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text()]);
  return { code: await p.exited, out, err };
}

/** Files are stored with a `.fixture` suffix where their real name would be picked up here (a `*.test.ts`). */
async function unsuffix(dir: string): Promise<void> {
  for (const e of await readdir(dir, { recursive: true })) if (e.endsWith(".fixture")) await rename(join(dir, e), join(dir, e.slice(0, -".fixture".length)));
}

async function repoFor(id: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), `crewreview-fixture-${id}-`));
  const git = (...a: string[]) => sh(["git", "-c", "user.email=fixture@crewreview", "-c", "user.name=fixture", ...a], dir);
  await git("init", "-q");
  await cp(join(root, "eval", "fixtures", id, "base"), dir, { recursive: true });
  await unsuffix(dir);
  await git("add", "-A");
  await git("commit", "-qm", "base");
  await cp(join(root, "eval", "fixtures", id, "head"), dir, { recursive: true });
  await unsuffix(dir);
  await git("add", "-A");
  await git("commit", "-qm", "change");
  return dir;
}

const results: { fixture: string; run: number; lens?: string; agents: number; seconds: number; score: EvalScore }[] = [];
for (const id of picked) {
  const parsed = parseEvalCase({ repo: "fixture", number: 1, head: "0000000", base: "0000000", ...JSON.parse(await readFile(join(root, "eval", "fixtures", id, "case.json"), "utf8")) });
  if (!parsed.ok) throw new Error(`${id}: ${parsed.error}`);
  const lens = v.lens ?? parsed.case.lenses?.join(",");
  for (let run = 1; run <= runs; run++) {
    const dir = await repoFor(id);
    const started = Date.now();
    const r = await sh(["bun", join(root, "apps", "cli", "src", "main.ts"), "local", "--base", "HEAD~1", "--json", ...(lens ? ["--lens", lens] : [])], dir);
    const seconds = Math.round((Date.now() - started) / 1000);
    await rm(dir, { recursive: true, force: true });
    if (r.code !== 0) {
      console.error(`${id} run ${run}: review failed (${r.code}): ${r.err.trim().split("\n").at(-1)}`);
      continue;
    }
    const json = JSON.parse(r.out);
    const report = json.report ?? json;
    const score = scoreEval(parsed.case, report.findings);
    // Lenses that shared an agent carry that agent's one duration, so distinct durations count the agents.
    const agents = new Set((report.lenses as { durationMs: number }[]).map((l) => l.durationMs)).size;
    results.push({ fixture: id, run, ...(lens ? { lens } : {}), agents, seconds, score });
    console.log(`${id} #${run}${lens ? ` [${lens}]` : ""}: ${score.found.length}/${parsed.case.must.length} found, ${score.underrated.length} underrated, ${score.findings} findings, ${agents} agents, ${seconds}s`);
    if (score.missed.length) console.log(`  missed: ${score.missed.join(", ")}`);
    if (score.underrated.length) console.log(`  underrated: ${score.underrated.join(", ")}`);
  }
}
const s = summarizeEval(results.map((r) => r.score));
console.log(`\n${results.length} runs · recall ${Math.round(s.recall * 100)}% · underrated ${s.underrated} · ${s.findingsPerReview} findings per review, ${s.smallPerReview} minor or nit`);
if (v.json) await Bun.write(v.json, JSON.stringify({ summary: s, results }, null, 2));
