import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Store } from "@crewreview/engine";
import { LOCALES } from "@crewreview/i18n";
import { writePrivateFile } from "../src/commands/report.ts";

const MAIN = resolve(import.meta.dir, "..", "src", "main.ts");
const GH = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const ENV_SECRET = "fake-env-secret-value-2";
const CONFIG_SECRET = "fake-config-secret-value-1";

let home: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-cli-report-"));
  await mkdir(join(home, "state"), { recursive: true });
  await writeFile(join(home, "config.toml"), `[[harness.acp]]\nid = "agent-x"\ncommand = ["agent-x", "--token", "${CONFIG_SECRET}"]\n`);
  const store = new Store(join(home, "state", "crewreview.db"));
  const id = store.start({ repo: "acme-shop", number: 1, title: "t", url: "u", headSha: "a" });
  store.update(id, { status: "failed", error: `crash: remote said ${GH}` });
  store.close();
  await writeFile(join(home, "state", "daemon.log"), `boot\npassword=${ENV_SECRET}\n`);
});
afterAll(() => rm(home, { recursive: true, force: true }));

async function cli(args: string[], lang = "en") {
  const p = Bun.spawn(["bun", MAIN, ...args], { cwd: home, env: { ...process.env, CREWREVIEW_HOME: home, CREWREVIEW_LANG: lang, CREWREVIEW_TEST_SECRET: ENV_SECRET, NO_COLOR: "1" }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

describe("crewreview report", () => {
  test("writes one private Markdown file with the sections and none of the secrets", async () => {
    const file = join(home, "out.md");
    const r = await cli(["report", "--days", "3", "--out", file]);
    expect(r.code).toBe(0);
    expect(r.out).toContain(file);
    expect(r.out).toContain("Nothing was sent anywhere");
    const md = await readFile(file, "utf8");
    expect(md).toContain("# Crewreview technical report");
    expect(md).toContain("last 3 day(s)");
    expect(md).toContain("Failures by kind");
    expect(md).toContain("| crash | 1 |");
    expect(md).toContain("boot");
    for (const s of [GH, ENV_SECRET, CONFIG_SECRET]) expect(md).not.toContain(s);
    expect(md).not.toContain(home);
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  test("by default the file lands in the current folder", async () => {
    const r = await cli(["report"]);
    expect(r.code).toBe(0);
    const name = /(crewreview-report-\d{8}-\d{4}\.md)/.exec(r.out)![1]!;
    expect((await stat(join(home, name))).isFile()).toBe(true);
  });

  test("a bad --days or an unknown --repo is refused, in the interface language", async () => {
    for (const days of ["0", "91", "abc", "-1", "1.5"]) {
      const r = await cli(["report", "--days", days]);
      expect(r.code).toBe(2);
      expect(r.err).toContain("--days");
    }
    const pt = await cli(["report", "--days", "0"], "pt-BR");
    expect(pt.err).toContain("número inteiro");
    const repo = await cli(["report", "--repo", "nope"]);
    expect(repo.code).toBe(2);
    expect(repo.err).toContain("nope");
  });

  test("help lists it in every language", async () => {
    for (const l of LOCALES) {
      const r = await cli(["help"], l);
      expect(r.out).toContain("report [--days <n>] [--repo <id>]");
      expect(r.out).toContain("--out <file>");
    }
  });
});

describe("writePrivateFile", () => {
  test("replaces a world-readable file with a private one, and leaves no temporary file", async () => {
    const dir = await mkdtemp(join(tmpdir(), "crewreview-private-"));
    try {
      const file = join(dir, "r.md");
      await writeFile(file, "old", { mode: 0o644 });
      await chmod(file, 0o644);
      await writePrivateFile(file, "new text");
      expect(await readFile(file, "utf8")).toBe("new text");
      if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
      expect(await readdir(dir)).toEqual(["r.md"]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test("a folder that can't be written leaves nothing behind and says so", async () => {
    await expect(writePrivateFile(join(tmpdir(), "no-such-folder-crewreview", "r.md"), "x")).rejects.toThrow();
  });
});
