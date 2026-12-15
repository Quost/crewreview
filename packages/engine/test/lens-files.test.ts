import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinLenses, duplicateLens, exportLens, importLens, listLenses, MAX_USER_LENSES, previewImport, readLensText, removeLens, saveLens } from "../src/index.ts";

let root: string;
let dir: string;
let n = 0;

beforeEach(async () => {
  root ??= await mkdtemp(join(tmpdir(), "crewreview-lens-files-"));
  dir = join(root, `c${n++}`, "lenses");
});
afterAll(() => rm(root, { recursive: true, force: true }));

const ui = () => builtinLenses().find((l) => l.id === "ui")!;

describe("listing", () => {
  test("every built-in lens, untouched, with the rule for which changes it runs on", async () => {
    const { lenses } = await listLenses(dir);
    expect(lenses.map((l) => l.id)).toEqual(builtinLenses().map((l) => l.id));
    expect(lenses.every((l) => l.source === "builtin" && l.builtin && !l.modified)).toBe(true);
    expect(lenses.find((l) => l.id === "ui")!.applies).toBe("ui");
    expect(lenses.find((l) => l.id === "security")!.applies).toBe("code");
  });

  test("a changed built-in lens shows the person's text and keeps the factory text", async () => {
    await saveLens(dir, { id: "ui", rubric: "# Mine\n\nOnly contrast." });
    const l = (await listLenses(dir)).lenses.find((x) => x.id === "ui")!;
    expect(l).toMatchObject({ source: "user", modified: true, title: "Mine", rubric: "# Mine\n\nOnly contrast." });
    expect(l.factory?.rubric).toBe(ui().rubric);
  });
});

describe("saving", () => {
  test("a new lens is written as a file and reads back", async () => {
    const r = await saveLens(dir, { id: "money", rubric: "Check rounding.", title: "Money", applies: "ui" });
    expect(r).toMatchObject({ lens: { id: "money", title: "Money", applies: "ui" }, reverted: false });
    expect(await readLensText(dir, "money")).toContain("applies: ui");
    expect((await listLenses(dir)).lenses.at(-1)).toMatchObject({ id: "money", source: "user", builtin: false, applies: "ui" });
  });

  test("no temporary file is left behind", async () => {
    await saveLens(dir, { id: "a", rubric: "x" });
    expect(await readdir(dir)).toEqual(["a.md"]);
  });

  test("saving a built-in lens with its own text removes the person's version", async () => {
    await saveLens(dir, { id: "ui", rubric: "Mine." });
    const r = await saveLens(dir, { id: "ui", rubric: ui().rubric });
    expect(r).toMatchObject({ reverted: true });
    expect(await readLensText(dir, "ui")).toBeUndefined();
  });

  test.each([
    [{ id: "Bad Id", rubric: "x" }, "bad-id"],
    [{ id: "../x", rubric: "x" }, "bad-id"],
    [{ id: "a", rubric: "   " }, "empty"],
    [{ id: "a", rubric: "x".repeat(20_001) }, "too-long"],
    [{ id: "a", rubric: "x", applies: "never" }, "bad-applies"],
    [{ id: "a", rubric: "x", basedOn: "../etc" }, "bad-based-on"],
  ])("refuses %j", async (input, error) => {
    expect(await saveLens(dir, input)).toEqual({ error } as never);
    expect(await readLensText(dir, input.id)).toBeUndefined();
  });

  test("the number of lenses is capped, but changing one of them is not", async () => {
    for (let i = 0; i < MAX_USER_LENSES; i++) await saveLens(dir, { id: `l${i}`, rubric: "x" });
    expect(await saveLens(dir, { id: "one-more", rubric: "x" })).toEqual({ error: "too-many" });
    expect(await saveLens(dir, { id: "l0", rubric: "changed" })).toMatchObject({ reverted: false });
  }, 30_000);
});

describe("importing", () => {
  const upload = "---\nname: my-ux\ntitle: My UX\napplies: ui\n---\n\n# My UX\n\nStates, labels.";

  test("previewing writes nothing and says what it would replace", async () => {
    const p = await previewImport(dir, upload, { fileName: "whatever.md" });
    expect(p).toMatchObject({ id: "my-ux", replaces: null, lens: { title: "My UX", applies: "ui" } });
    expect(await readLensText(dir, "my-ux")).toBeUndefined();
    expect(await previewImport(dir, "# UI\n\nmine", { fileName: "ui.md" })).toMatchObject({ id: "ui", replaces: "builtin" });
  });

  test("confirming saves it, and a second upload says it replaces the first", async () => {
    expect(await importLens(dir, upload)).toMatchObject({ lens: { id: "my-ux" }, replaces: null });
    expect(await previewImport(dir, upload)).toMatchObject({ replaces: "yours" });
  });

  test("an id chosen by the person wins over the name in the file", async () => {
    expect(await importLens(dir, upload, { id: "chosen" })).toMatchObject({ lens: { id: "chosen" } });
    expect(await readLensText(dir, "chosen")).toContain("name: chosen");
  });

  test("a file with nothing usable, or too long, is refused with the reason", async () => {
    expect(await previewImport(dir, "body", { fileName: "???.md" })).toEqual({ error: "no-id" });
    expect(await previewImport(dir, `# T\n\n${"x".repeat(20_001)}`, { fileName: "t.md" })).toEqual({ error: "too-long" });
    expect(await previewImport(dir, "---\ntitle: broken", { fileName: "t.md" })).toEqual({ error: "bad-frontmatter" });
  });
});

describe("removing, exporting, duplicating", () => {
  test("removing a built-in lens that was never changed is refused", async () => {
    expect(await removeLens(dir, "ui")).toEqual({ error: "builtin-unchanged" });
    expect(await removeLens(dir, "nope")).toEqual({ error: "not-found" });
    expect(await removeLens(dir, "../x")).toEqual({ error: "bad-id" });
  });

  test("removing the person's version puts the built-in text back", async () => {
    await saveLens(dir, { id: "ui", rubric: "Mine." });
    expect(await removeLens(dir, "ui")).toEqual({ removed: true, builtin: true });
    expect((await listLenses(dir)).lenses.find((l) => l.id === "ui")).toMatchObject({ source: "builtin", rubric: ui().rubric });
  });

  test("an export reads back as the same lens", async () => {
    await saveLens(dir, { id: "money", rubric: "# Money\n\nRounding.", applies: "ui" });
    const x = await exportLens(dir, "money");
    expect("error" in x).toBe(false);
    if ("error" in x) return;
    expect(x.fileName).toBe("money.md");
    expect(await previewImport(join(root, "other"), x.text)).toMatchObject({ id: "money", lens: { rubric: "# Money\n\nRounding.", applies: "ui" } });
    expect(await exportLens(dir, "ui")).toMatchObject({ fileName: "ui.md" });
    expect(await exportLens(dir, "nope")).toEqual({ error: "not-found" });
  });

  test("a copy keeps the text, says where it came from, and never overwrites", async () => {
    const r = await duplicateLens(dir, "ui", "ui-copy");
    expect(r).toMatchObject({ lens: { id: "ui-copy", basedOn: "ui", title: "Interface (copy)", rubric: ui().rubric.trim() } });
    expect(await duplicateLens(dir, "ui", "ui-copy")).toEqual({ error: "exists" });
    expect(await duplicateLens(dir, "ui", "security")).toEqual({ error: "exists" });
    expect(await duplicateLens(dir, "nope", "x")).toEqual({ error: "not-found" });
  });
});
