import { describe, expect, test } from "bun:test";
import { changed, copyId, diffLines, parseInline, parseMarkdown, toggled } from "../src/lens-view.ts";

describe("parseInline", () => {
  test("bold, italic, code and plain text", () => {
    expect(parseInline("a **b** and *c* and `d` end")).toEqual([
      { kind: "text", text: "a " },
      { kind: "strong", text: "b" },
      { kind: "text", text: " and " },
      { kind: "em", text: "c" },
      { kind: "text", text: " and " },
      { kind: "code", text: "d" },
      { kind: "text", text: " end" },
    ]);
  });

  test("a link keeps its words and its address as text, so nothing can run", () => {
    // Whatever the address looks like, the result is plain text: there is no link node to click.
    expect(parseInline("see [docs](javascript:alert(1))").every((x) => x.kind === "text")).toBe(true);
    expect(parseInline("see [docs](https://x.test/a)")).toEqual([{ kind: "text", text: "see docs (https://x.test/a)" }]);
  });

  test("HTML stays text", () => {
    expect(parseInline("<img src=x onerror=alert(1)>")).toEqual([{ kind: "text", text: "<img src=x onerror=alert(1)>" }]);
  });

  test("snake_case words are not italic", () => {
    expect(parseInline("use my_var_name here")).toEqual([{ kind: "text", text: "use my_var_name here" }]);
  });
});

describe("parseMarkdown", () => {
  const md = "# Title\n\nFirst line\nsecond line.\n\n- one\n- two\n  wrapped\n\n1. a\n2. b\n\n> quoted\n> more — Author, Work\n\n```\ncode **not bold**\n```\n\n---\n\n## Next";

  test("headings, wrapped paragraphs, lists, quotes, code and rules", () => {
    const b = parseMarkdown(md);
    expect(b.map((x) => x.kind)).toEqual(["heading", "paragraph", "list", "list", "quote", "code", "rule", "heading"]);
    expect(b[0]).toMatchObject({ kind: "heading", level: 1 });
    expect(b[1]).toMatchObject({ kind: "paragraph", inline: [{ kind: "text", text: "First line second line." }] });
    expect(b[2]).toMatchObject({ kind: "list", ordered: false });
    expect((b[2] as { items: unknown[] }).items).toHaveLength(2);
    expect(b[3]).toMatchObject({ kind: "list", ordered: true });
    expect(b[5]).toEqual({ kind: "code", text: "code **not bold**" });
  });

  test("an unclosed fence takes the rest as code and does not hang", () => {
    expect(parseMarkdown("```\na\nb")).toEqual([{ kind: "code", text: "a\nb" }]);
  });

  test("empty text is no blocks", () => {
    expect(parseMarkdown("")).toEqual([]);
  });
});

describe("diffLines", () => {
  test("same, added and removed lines in order", () => {
    expect(diffLines("a\nb\nc", "a\nx\nc\nd")).toEqual([
      { kind: "same", text: "a" },
      { kind: "del", text: "b" },
      { kind: "add", text: "x" },
      { kind: "same", text: "c" },
      { kind: "add", text: "d" },
    ]);
  });

  test("equal texts have no change, and line endings don't count", () => {
    expect(changed(diffLines("a\r\nb\n", "a\nb"))).toBe(false);
    expect(changed(diffLines("a", "b"))).toBe(true);
  });

  test("a very long text still answers", () => {
    const big = Array.from({ length: 3000 }, (_, i) => `line ${i}`).join("\n");
    const d = diffLines(big, `${big}\nmore`);
    expect(d.length).toBeGreaterThan(3000);
  });
});

describe("toggled", () => {
  const all = ["a", "b", "c"];
  test("turning one on or off keeps the order", () => {
    expect(toggled(all, ["a", "c"], "b", true)).toEqual(["a", "b", "c"]);
    expect(toggled(all, ["a", "b", "c"], "a", false)).toEqual(["b", "c"]);
  });
  test("the last lens can't be turned off", () => {
    expect(toggled(all, ["a"], "a", false)).toBeUndefined();
  });
  test("a lens that is on but unknown is kept", () => {
    expect(toggled(all, ["a", "mine"], "a", false)).toEqual(["mine"]);
  });
});

describe("copyId", () => {
  test("the first free name", () => {
    expect(copyId("ui", ["ui"])).toBe("ui-copy");
    expect(copyId("ui", ["ui", "ui-copy"])).toBe("ui-copy-2");
    expect(copyId("ui", ["ui", "ui-copy", "ui-copy-2"])).toBe("ui-copy-3");
  });
});
