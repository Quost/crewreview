import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { appDirs, Store } from "@crewreview/engine";

const MAIN = resolve(import.meta.dir, "..", "src", "main.ts");
let home: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-cli-stats-"));
  const store = new Store(join(appDirs({ CREWREVIEW_HOME: home }).state, "crewreview.db"));
  const pr = (repo: string, number: number) => ({ repo, number, title: "t", url: "u", headSha: "s" });
  const r1 = store.start(pr("web", 1));
  store.update(r1, { status: "posted", event: "request_changes", findings: 4 });
  const r2 = store.start(pr("api", 2));
  store.update(r2, { status: "posted", event: "approve", findings: 0 });
  const a = store.startAttend(pr("web", 1));
  store.updateAttend(a, {
    status: "done",
    commitSha: "abc",
    payload: JSON.stringify({ items: [{ key: "t", kind: "thread", fromCrew: false, createdAt: new Date(Date.now() - 3600_000).toISOString() }], decisions: [{ key: "t", action: "fixed", reply: "ok" }], replied: ["t"], resolved: ["t"], harness: "claude" }),
  });
  store.close();
});

afterAll(() => rm(home, { recursive: true, force: true }));

async function cli(args: string[], lang = "en") {
  const p = Bun.spawn(["bun", MAIN, "stats", ...args], { env: { ...process.env, CREWREVIEW_HOME: home, CREWREVIEW_LANG: lang, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

describe("crewreview stats", () => {
  test("prints the week: counts, the time-saved formula and the estimate label", async () => {
    const { out, code } = await cli([]);
    expect(code).toBe(0);
    expect(out).toContain("Statistics · Last 7 days");
    expect(out).toMatch(/Reviews posted\s+2/);
    expect(out).toMatch(/Findings posted\s+4/);
    expect(out).toMatch(/Pull requests attended\s+1/);
    expect(out).toMatch(/Replies posted\s+1/);
    expect(out).toMatch(/Threads resolved\s+1/);
    expect(out).toMatch(/Fixes committed\s+1/);
    expect(out).toMatch(/Median time from comment to answer\s+1 h 0 min/);
    expect(out).toContain("claude: 1 runs, 0 failed");
    // 2 reviews × 15 + 1 reply × 3 + 1 fix × 10 = 43
    expect(out).toContain("reviews posted: 2 × 15 min = 30 min");
    expect(out).toContain("replies posted: 1 × 3 min = 3 min");
    expect(out).toContain("About 43 min saved (estimate, 43 min)");
    expect(out).toContain("This is an estimate, not a measurement");
  });

  test("--repo narrows it, --days today and all work, --json prints the same numbers", async () => {
    expect((await cli(["--repo", "api"])).out).toMatch(/Reviews posted\s+1/);
    expect((await cli(["--days", "1"])).out).toContain("Statistics · Today");
    expect((await cli(["--days", "all"])).out).toContain("All time");
    const json = JSON.parse((await cli(["--json", "--repo", "web"])).out);
    expect(json).toMatchObject({ days: 7, repo: "web", reviews: { posted: 1, findingsPosted: 4 }, timeSaved: { minutes: 28 } });
  });

  test("speaks the user's language", async () => {
    const { out } = await cli([], "pt-BR");
    expect(out).toContain("Estatísticas · Últimos 7 dias");
    expect(out).toContain("estimativa");
  });

  test("refuses a period it can't read", async () => {
    for (const bad of ["0", "abc", "-2", "99999"]) {
      const { err, code } = await cli(["--days", bad]);
      expect(code).toBe(2);
      expect(err).toContain("--days");
    }
  });

  test("is listed in help", async () => {
    const p = Bun.spawn(["bun", MAIN, "help"], { env: { ...process.env, CREWREVIEW_HOME: home, CREWREVIEW_LANG: "en" }, stdout: "pipe" });
    expect(await new Response(p.stdout).text()).toContain("stats [--days <n>|all] [--repo <id>]");
  });
});
