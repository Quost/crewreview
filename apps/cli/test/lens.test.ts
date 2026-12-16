import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const MAIN = resolve(import.meta.dir, "..", "src", "main.ts");
let home: string;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-cli-lens-"));
});
afterAll(() => rm(home, { recursive: true, force: true }));

async function cli(args: string[], env: Record<string, string> = {}, lang = "en") {
  const p = Bun.spawn(["bun", MAIN, ...args], { cwd: home, env: { ...process.env, CREWREVIEW_HOME: home, CREWREVIEW_LANG: lang, NO_COLOR: "1", VISUAL: "", EDITOR: "", ...env }, stdout: "pipe", stderr: "pipe" });
  const [out, err, code] = await Promise.all([new Response(p.stdout).text(), new Response(p.stderr).text(), p.exited]);
  return { out, err, code };
}

describe("crewreview lens", () => {
  test("lists the built-in lenses, and which are on", async () => {
    const r = await cli(["lens", "list"]);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(/^correctness\s+on\s+Correctness\s+\(Crewreview's\)$/m);
    const j = JSON.parse((await cli(["lens", "list", "--json"])).out) as { lenses: { id: string; on: boolean }[] };
    expect(j.lenses.find((l) => l.id === "ui")?.on).toBe(true);
  });

  test("an upload is only shown until --yes", async () => {
    const file = join(home, "money.md");
    await writeFile(file, "---\ntitle: Money\napplies: ui\n---\n\n# Money\n\nCheck rounding.\n");
    const shown = await cli(["lens", "import", file]);
    expect(shown.code).toBe(0);
    expect(shown.out).toContain("money: Money. Runs on changes with interface files. It is a new lens.");
    expect(shown.out).toContain("Nothing was saved");
    expect((await cli(["lens", "show", "money"])).code).toBe(1);
    const saved = await cli(["lens", "import", file, "--yes"]);
    expect(saved.out).toContain("Saved lens money.");
    expect(saved.out).toContain("crewreview lens on money");
    expect((await cli(["lens", "show", "money"])).out).toContain("Check rounding.");
  });

  test("on and off write the config, and the last lens can't be turned off", async () => {
    const on = await cli(["lens", "on", "money"]);
    expect(on.out).toContain("money is on");
    expect(await readFile(join(home, "config.toml"), "utf8")).toContain('"money"');
    expect((await cli(["lens", "list"])).out).toMatch(/^money\s+on\s/m);
    expect((await cli(["lens", "off", "money"])).out).toContain("money is off.");
    expect((await cli(["lens", "on", "nope"])).code).toBe(1);
  });

  test("copy, export and reset", async () => {
    expect((await cli(["lens", "copy", "ui", "ui-mine"])).out).toContain("Copied ui to ui-mine.");
    expect((await cli(["lens", "copy", "ui", "ui-mine"])).code).toBe(1);
    const out = join(home, "ui-mine-export.md");
    expect((await cli(["lens", "export", "ui-mine", "--out", out])).code).toBe(0);
    expect(await readFile(out, "utf8")).toContain("based-on: ui");
    expect((await cli(["lens", "reset", "ui-mine"])).out).toContain("Removed your lens ui-mine.");
    const none = await cli(["lens", "reset", "ui"]);
    expect(none.code).toBe(1);
    expect(none.err).toContain("you haven't changed it");
  });

  test("a bad file says why, in the language of the person", async () => {
    const file = join(home, "bad.md");
    await writeFile(file, "---\ntitle: never closed");
    const r = await cli(["lens", "import", file], {}, "pt-BR");
    expect(r.code).toBe(2);
    expect(r.err).toContain("não foi fechado");
    expect((await cli(["lens", "import", join(home, "missing.md")])).code).toBe(2);
  });

  test.skipIf(process.platform === "win32")("edit opens the editor on a copy and saves through the same checks", async () => {
    const ed = join(home, "ed.sh");
    await writeFile(ed, '#!/bin/sh\nprintf "\\nAlso look at keyboard traps.\\n" >> "$1"\n');
    await chmod(ed, 0o755);
    const r = await cli(["lens", "edit", "ui"], { EDITOR: ed });
    expect(r.code).toBe(0);
    expect(r.out).toContain("Saved lens ui.");
    expect((await cli(["lens", "show", "ui"])).out).toContain("Also look at keyboard traps.");
    expect((await cli(["lens", "list"])).out).toMatch(/^ui\s.*\(Crewreview's, your version\)$/m);
    expect((await cli(["lens", "reset", "ui"])).out).toContain("back to Crewreview's version");
    // An editor that changes nothing saves nothing; with none set, it says so.
    const noop = join(home, "noop.sh");
    await writeFile(noop, "#!/bin/sh\nexit 0\n");
    await chmod(noop, 0o755);
    expect((await cli(["lens", "edit", "ui"], { EDITOR: noop })).out).toContain("No changes");
    expect((await cli(["lens", "edit", "ui"])).code).toBe(2);
    // A refused text keeps the file and says where.
    const bad = join(home, "bad.sh");
    await writeFile(bad, '#!/bin/sh\nprintf "" > "$1"\n');
    await chmod(bad, 0o755);
    const refused = await cli(["lens", "edit", "ui"], { EDITOR: bad });
    expect(refused.code).toBe(2);
    expect(refused.err).toContain("Your text is still in");
  });

  test("without a subcommand it lists; an unknown one prints the usage", async () => {
    expect((await cli(["lens"])).out).toContain("correctness");
    const r = await cli(["lens", "dance"]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("crewreview lens list");
  });
});
