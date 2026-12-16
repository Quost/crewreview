#!/usr/bin/env bun
// Reviews the planted-defect fixtures in eval/fixtures/ with the local review, as many times as asked, and scores each
// run with the same scoring as `crewreview eval`. Agents run for real, so this spends quota; nothing is posted.
//
//   bun scripts/eval-fixtures.ts [--fixture ui-list,ui-form] [--runs 3] [--lens ui] [--json out.json]
//
// The settings come from your config as usual; point XDG_CONFIG_HOME (or CREWREVIEW_HOME) at a copy to compare a
// profile or a preset without touching your own. The agents run with a home of their own and no MCP servers (see
// isolate()); CREWREVIEW_EVAL_KEEP_HOME=1 keeps yours.
import { cp, mkdir, mkdtemp, readdir, readFile, rename, rm, symlink } from "node:fs/promises";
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

// The agents start with the person's own harness settings unless told otherwise, MCP servers included, and every run
// would connect to them. The reviews here need none, so each run gets a home of its own: an empty MCP list, no
// steering, skills, hooks or agents, and only the files the harnesses sign in with linked from the real home.
const realHome = process.env.HOME ?? "";
const isolated = await mkdtemp(join(tmpdir(), "crewreview-eval-home-"));
async function isolate(): Promise<Record<string, string | undefined>> {
  const kiro = join(isolated, ".kiro");
  await mkdir(join(kiro, "settings"), { recursive: true });
  await mkdir(join(kiro, "agents"), { recursive: true });
  await Bun.write(join(kiro, "settings", "mcp.json"), '{ "mcpServers": {} }\n');
  const link = async (from: string, to: string) => {
    if (await Bun.file(from).exists().catch(() => false) || (await readdir(from).then(() => true, () => false))) await symlink(from, to).catch(() => {});
  };
  await link(join(realHome, "Library"), join(isolated, "Library"));
  for (const f of [".gitconfig", ".config", ".claude.json", ".claude", ".codex"]) await link(join(realHome, f), join(isolated, f));
  for (const f of ["identities", "secrets.json", "cache", "enterprise-management", "logs", "sessions", "session-index"]) await link(join(realHome, ".kiro", f), join(kiro, f));
  const cli = join(realHome, ".kiro", "settings", "cli.json");
  if (await Bun.file(cli).exists()) await cp(cli, join(kiro, "settings", "cli.json"));
  // KIRO_HOME wins over HOME, so both move.
  return { ...process.env, HOME: isolated, KIRO_HOME: kiro };
}
const agentEnv = process.env.CREWREVIEW_EVAL_KEEP_HOME === "1" ? process.env : await isolate();
process.on("exit", () => void rm(isolated, { recursive: true, force: true }));

async function sh(cmd: string[], cwd: string): Promise<{ code: number; out: string; err: string }> {
  const p = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe", env: agentEnv });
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
