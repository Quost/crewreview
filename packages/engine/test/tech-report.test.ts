import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Harness } from "@crewreview/harness";
import { createTranslator } from "@crewreview/i18n";
import { repoRef } from "@crewreview/hosts";
import { appDirs, ConformanceStore, CrewDaemon, createTechReport, failureMarkers, newRepoEntry, parseConfig, readTail, reportDays, startApi, Store, type LinkedRepo } from "../src/index.ts";

// Everything below that looks like a secret is fake, and must never reach the report.
const GH = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const CONFIG_SECRET = "fake-config-secret-value-1";
const ENV_SECRET = "fake-env-secret-value-2";
const LOG_SECRET = "fake-log-password-value-3";
const BEARER = "Bearer abcdefghijklmnopqrstuvwxyz012345";
const SECRETS = [GH, CONFIG_SECRET, ENV_SECRET, LOG_SECRET, "abcdefghijklmnopqrstuvwxyz012345"];

let home: string;
let dirs: ReturnType<typeof appDirs>;
const savedEnv = process.env.CREWREVIEW_TEST_SECRET;

beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-report-"));
  dirs = appDirs({ CREWREVIEW_HOME: home });
  process.env.CREWREVIEW_TEST_SECRET = ENV_SECRET;
});
afterEach(async () => {
  if (savedEnv === undefined) delete process.env.CREWREVIEW_TEST_SECRET;
  else process.env.CREWREVIEW_TEST_SECRET = savedEnv;
  await rm(home, { recursive: true, force: true });
});

const harness = {
  id: "fake",
  name: "Fake",
  kind: "cli",
  capabilities: { readOnly: "enforced", write: true, streaming: false, costReport: false, modelSelect: false },
  detect: async () => ({ installed: true, version: "9.9.9" }),
  signIn: async () => ({ state: "yes" }),
  run: async () => ({ ok: false }),
} as unknown as Harness;

function repoOf(slug: string, attend: object = {}): LinkedRepo {
  const ref = repoRef("github", "github.com", slug);
  return { ...newRepoEntry(ref, { attend: { mode: "inbox", ci: true, maxCiRounds: 2, ...attend } }), ref };
}

/** A store with a bit of everything, and a state folder with a daemon.log that holds secrets. */
async function seed() {
  const store = new Store(":memory:");
  const now = Date.now();

  const jobDir = join(home, "job1");
  await mkdir(jobDir, { recursive: true });
  await writeFile(
    join(jobDir, "report.json"),
    JSON.stringify({
      lenses: [
        { lens: "security", harness: "fake", status: "ok", findings: [{ title: "SECRET FINDING BODY" }], durationMs: 12_000 },
        { lens: "tests", harness: "fake", status: "failed", findings: [], durationMs: 3000, error: `crash: boom ${BEARER}` },
      ],
      verifier: { ran: true, harness: "fake", ok: true, durationMs: 4000, dropped: [], downgraded: 0 },
    }),
  );
  const ok = store.start({ repo: "acme-shop", number: 1, title: "Add things (title)", url: "u", headSha: "a1" }, now - 20_000);
  store.update(ok, { status: "posted", jobDir }, now);
  const bad = store.start({ repo: "acme-shop", number: 2, title: "t", url: "u", headSha: "b2" }, now - 5000);
  store.update(bad, { status: "failed", error: `stalled: no new output for 8 min\nlast: token=${LOG_SECRET}` }, now);
  const big = store.start({ repo: "acme-shop", number: 3, title: "t", url: "u", headSha: "c3" }, now - 5000);
  store.update(big, { status: "skipped", note: "too-large" }, now);
  const old = store.start({ repo: "acme-shop", number: 9, title: "t", url: "u", headSha: "d9" }, now - 30 * 86_400_000);
  store.update(old, { status: "failed", error: "crash: ancient" }, now - 30 * 86_400_000);

  const a = store.startAttend({ repo: "acme-shop", number: 4, title: "t", url: "u", headSha: "e4" }, now - 40_000);
  store.updateAttend(a, { status: "failed", error: `git push failed: remote rejected for ${GH}`, payload: JSON.stringify({ harness: "fake", items: [] }) }, now);
  // Two rounds that took on a red CI, no green since: the cap (2) is hit.
  for (const sha of ["f1", "f2"]) {
    const id = store.startAttend({ repo: "acme-shop", number: 5, title: "t", url: "u", headSha: sha }, now - 3000);
    store.updateAttend(id, { status: "done", commitSha: sha, payload: JSON.stringify({ harness: "fake", items: [{ kind: "ci", fromCrew: false }] }) }, now);
  }
  store.failItems("acme-shop", 4, ["thread-1"], 1, now, `the agent could not do it: password=${LOG_SECRET}\nsecond line`);
  store.markItems("acme-shop", 4, ["thread-2"], "needs-human", now);
  store.markItems("acme-shop", 4, ["thread-3"], "handled", now);
  store.setAutoMergeFailed("acme-shop", 6, "sha6");

  await mkdir(dirs.state, { recursive: true });
  await writeFile(join(dirs.state, "daemon.log"), [`started`, `host answered 502`, `Authorization: ${BEARER}`, `clone https://me:${CONFIG_SECRET}@github.com/acme/shop.git`, `env value seen ${ENV_SECRET}`.replace(ENV_SECRET, "password=" + ENV_SECRET), `gh token ${GH}`, `from ${home}`].join("\n") + "\n");
  return store;
}

async function build(store: Store, opts: Parameters<typeof createTechReport>[1] = {}) {
  const config = parseConfig({ harness: { acp: [{ id: "agent-x", command: ["agent-x", "--token", CONFIG_SECRET, "--model", "m"], authEnv: ["AGENT_X_API_KEY"] }] } });
  return createTechReport({ dirs, config, version: "1.2.3", store, conformance: ConformanceStore.in(dirs.state), registry: new Map([["fake", harness]]), repos: [repoOf("acme/shop", { maxCiRounds: 2 }), repoOf("acme/other")] }, opts);
}

describe("createTechReport", () => {
  test("has every section, built from the store and the state folder", async () => {
    const { markdown: md, report, fileName } = await build(await seed());
    expect(fileName).toMatch(/^crewreview-report-\d{8}-\d{4}\.md$/);
    for (const title of ["Environment", "Harnesses", "Configuration", "Linked repositories", "Activity", "Failures by kind", "Run durations", "Most frequent error lines", "Left to the human", "Skips", "End of daemon.log", "JSON appendix"]) expect(md).toContain(title);
    expect(md).toContain("1.2.3");
    expect(md).toContain("9.9.9");
    expect(md).toContain("acme-shop");
    expect(md).toContain("AGENT_X_API_KEY"); // the name of a variable is shown, never its value
    expect(report.activity.reviews).toEqual({ failed: 1, posted: 1, skipped: 1 });
    expect(report.failures.byKind.map((k) => k.kind).sort()).toEqual(["crash", "git", "stalled"]);
    expect(report.durations.find((d) => d.role === "lens")).toMatchObject({ harness: "fake", n: 2 });
    expect(report.durations.find((d) => d.role === "verifier")!.p50Ms).toBe(4000);
    expect(report.skips).toContainEqual({ reason: "review: too-large", count: 1 });
    expect(report.human.counts).toEqual({ "gave-up": 1, "needs-human": 1 });
    expect(report.ciCaps).toEqual([{ repo: "acme-shop", number: 5, rounds: 2, max: 2 }]);
    expect(report.autoMergeRefused).toEqual([{ repo: "acme-shop", number: 6 }]);
    expect(report.log.lines.at(0)).toBe("started");
    expect(md).toContain("End to end times");
    expect(report.endToEnd?.review.count).toBeGreaterThanOrEqual(0);
    expect(report.endToEnd?.review.min?.url ?? null).toBeNull(); // links stay out of the report
  });

  test("never contains a secret, an env value, finding text, a title or the home folder", async () => {
    const { markdown: md } = await build(await seed());
    for (const s of SECRETS) expect(md).not.toContain(s);
    expect(md).not.toContain("SECRET FINDING BODY");
    expect(md).not.toContain("Add things (title)");
    expect(md).not.toContain(home);
    expect(md).toContain("[REDACTED]");
  });

  test("the window and the repository filter apply", async () => {
    const store = await seed();
    const week = (await build(store)).report;
    expect(JSON.stringify(week)).not.toContain("ancient");
    const month = (await build(store, { days: 60 })).report;
    expect(month.activity.reviews.failed).toBe(2);
    expect(month.window.days).toBe(60);
    const other = (await build(store, { repo: "acme-other" })).report;
    expect(other.activity.reviews).toEqual({});
    expect(other.human.items).toEqual([]);
    expect(other.window.repo).toBe("acme-other");
  });

  test("secrets in the log and in commands, in the shapes that once got through, are gone", async () => {
    const store = await seed();
    const planted = ["plant-a1b2c3", "plant-d4e5f6", "plant-g7h8i9", "plant-j0k1l2", "plant-m3n4o5", "MIIEplantedkeybodylineplantedkeybodyline12345"];
    await writeFile(
      join(dirs.state, "daemon.log"),
      [`GH_TOKEN=${planted[0]}`, `{"access_token":"${planted[1]}"}`, `curl -H 'Authorization: token ${planted[2]}' https://x`, `Cookie: sid=${planted[3]}`, `https://${planted[4]}@github.com/a/b`, "-----BEGIN PRIVATE KEY-----", planted[5], "-----END PRIVATE KEY-----", "done"].join("\n"),
    );
    const config = parseConfig({ harness: { acp: [{ id: "agent-x", command: ["agent-x", "--auth", planted[0], "-p", planted[1], `DB_PASS=${planted[2]}`] }] } });
    const { markdown } = await createTechReport({ dirs, config, version: "1", store, conformance: ConformanceStore.in(dirs.state), registry: new Map([["fake", harness]]), repos: [] });
    for (const p of planted) expect(markdown).not.toContain(p);
    expect(markdown).toContain("done");
  });

  test("a corrupt payload or report file doesn't fail the report", async () => {
    const store = await seed();
    const now = Date.now();
    const a = store.startAttend({ repo: "acme-shop", number: 40, title: "t", url: "u", headSha: "z1" }, now - 1000);
    store.updateAttend(a, { status: "done", payload: "{not json" }, now);
    const b = store.startAttend({ repo: "acme-shop", number: 41, title: "t", url: "u", headSha: "z2" }, now - 1000);
    store.updateAttend(b, { status: "done", payload: JSON.stringify({ harness: { nested: true } }) }, now);
    const jobDir = join(home, "job-corrupt");
    await mkdir(jobDir, { recursive: true });
    await writeFile(join(jobDir, "report.json"), JSON.stringify({ lenses: [null, { lens: 7, harness: 5, status: "failed", durationMs: "x", error: 9 }, "x"], verifier: { ran: true, durationMs: {} } }));
    const row = store.start({ repo: "acme-shop", number: 42, title: "t", url: "u", headSha: "z3" }, now - 1000);
    store.update(row, { status: "posted", jobDir }, now);
    const { report } = await build(store);
    expect(report.activity.attends.done).toBeGreaterThanOrEqual(2);
    expect(report.activity.reviews.posted).toBe(2);
  });

  test("works with an empty store and no log", async () => {
    const { markdown } = await build(new Store(":memory:"));
    expect(markdown).toContain("No failures in the window.");
    expect(markdown).toContain("No log found.");
  });

  test("reportDays clamps; readTail keeps whole lines from the end", async () => {
    expect([reportDays(undefined), reportDays(0), reportDays(Number.NaN), reportDays(3.7), reportDays(5000)]).toEqual([7, 7, 7, 3, 90]);
    const file = join(home, "big.log");
    await writeFile(file, Array.from({ length: 100 }, (_, i) => `line-${i}`).join("\n"));
    const tail = await readTail(file, 50);
    expect(tail.endsWith("line-99")).toBe(true);
    expect(tail.startsWith("line-")).toBe(true);
    expect(await readTail(join(home, "missing.log"))).toBe("");
  });

  test("stalls and timeouts written in any interface language are recognised", () => {
    const { stalled, timeout } = failureMarkers();
    const t = (l: "pt-BR" | "de" | "zh-CN") => createTranslator(l);
    expect(stalled!.some((re) => re.test(t("pt-BR").t("run.stalled", { span: "8 min" })))).toBe(true);
    expect(stalled!.some((re) => re.test(t("zh-CN").t("run.stalled", { span: "8 分钟" })))).toBe(true);
    expect(timeout!.some((re) => re.test(t("de").t("run.timedOut", { span: "20 Min." })))).toBe(true);
    expect(timeout!.some((re) => re.test("something else"))).toBe(false);
  });
});

describe("GET /api/report", () => {
  let server: Awaited<ReturnType<typeof startApi>>;
  let crew: CrewDaemon;

  beforeAll(async () => {
    const h = await mkdtemp(join(tmpdir(), "crewreview-report-api-"));
    const d = appDirs({ CREWREVIEW_HOME: h });
    crew = new CrewDaemon({ dirs: d, config: parseConfig({}), version: "test", ui: createTranslator("en"), store: await seed2(d), conformance: ConformanceStore.in(d.state), registry: new Map([["fake", harness]]) });
    server = await startApi({ crew, page: new Response("<html></html>", { headers: { "content-type": "text/html" } }), stateDir: d.state });
  });
  afterAll(() => server.stop());

  async function seed2(d: ReturnType<typeof appDirs>) {
    const s = new Store(":memory:");
    const id = s.start({ repo: "r", number: 1, title: "t", url: "u", headSha: "x" });
    s.update(id, { status: "failed", error: `crash: ${GH}` });
    await mkdir(d.state, { recursive: true });
    await writeFile(join(d.state, "daemon.log"), `token=${LOG_SECRET}\n`);
    return s;
  }

  const get = (path: string, headers: Record<string, string> = {}) => fetch(`${server.url}${path}`, { headers });

  test("needs the token", async () => {
    expect((await get("api/report")).status).toBe(401);
    expect((await get("api/report", { authorization: "Bearer nope" })).status).toBe(401);
    expect((await get("api/report", { authorization: `Bearer ${server.token}`, host: "evil.example:80" })).status).toBe(403);
  });

  test("answers a Markdown attachment with no secret in it", async () => {
    const res = await get("api/report?days=3", { authorization: `Bearer ${server.token}` });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/markdown");
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="crewreview-report-\d{8}-\d{4}\.md"$/);
    const md = await res.text();
    expect(md).toContain("# Crewreview technical report");
    expect(md).toContain("last 3 day(s)");
    expect(md).not.toContain(GH);
    expect(md).not.toContain(LOG_SECRET);
  });

  test("refuses a repository id that isn't one", async () => {
    expect((await get("api/report?repo=../etc", { authorization: `Bearer ${server.token}` })).status).toBe(400);
  });
});

describe("POST /api/report/save", () => {
  let server: Awaited<ReturnType<typeof startApi>>;
  let home: string;
  const saved = { HOME: process.env.HOME, XDG: process.env.XDG_CONFIG_HOME };

  beforeAll(async () => {
    home = await mkdtemp(join(tmpdir(), "crewreview-report-save-"));
    process.env.HOME = home;
    process.env.XDG_CONFIG_HOME = join(home, ".config");
    await mkdir(join(home, ".config"), { recursive: true });
    await writeFile(join(home, ".config", "user-dirs.dirs"), 'XDG_DOWNLOAD_DIR="$HOME/Baixados"\n');
    const d = appDirs({ CREWREVIEW_HOME: join(home, "app") });
    const crew = new CrewDaemon({ dirs: d, config: parseConfig({}), version: "test", ui: createTranslator("en"), store: new Store(":memory:"), conformance: ConformanceStore.in(d.state), registry: new Map([["fake", harness]]) });
    server = await startApi({ crew, page: new Response("<html></html>", { headers: { "content-type": "text/html" } }), stateDir: d.state });
  });
  afterAll(async () => {
    server.stop();
    if (saved.HOME === undefined) delete process.env.HOME;
    else process.env.HOME = saved.HOME;
    if (saved.XDG === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = saved.XDG;
    await rm(home, { recursive: true, force: true });
  });

  const post = (path: string, headers: Record<string, string> = {}) => fetch(`${server.url}${path}`, { method: "POST", headers: { "x-crewreview": "1", ...headers } });

  test("needs the token", async () => {
    expect((await post("api/report/save")).status).toBe(401);
  });

  test("refuses a repository id that isn't one", async () => {
    expect((await post("api/report/save?repo=../etc", { authorization: `Bearer ${server.token}` })).status).toBe(400);
  });

  test("writes into Downloads and never overwrites", async () => {
    const auth = { authorization: `Bearer ${server.token}` };
    const a = (await (await post("api/report/save?days=2", auth)).json()) as { path: string };
    const b = (await (await post("api/report/save?days=2", auth)).json()) as { path: string };
    // XDG's folder is a Linux thing: elsewhere the report goes to ~/Downloads.
    const dir = join(home, process.platform === "linux" ? "Baixados" : "Downloads");
    expect(a.path.startsWith(dir)).toBe(true);
    expect(await readFile(a.path, "utf8")).toContain("# Crewreview technical report");
    expect(b.path).not.toBe(a.path);
    expect(await readdir(dir)).toHaveLength(2);
  });
});
