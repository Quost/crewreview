import { describe, expect, test } from "bun:test";
import { LENS_MAX_CHARS, lensTitle, parseLensFile, resolveLenses, serializeLensFile, suggestLensId } from "../src/index.ts";

describe("parseLensFile", () => {
  test("a bare rubric: the title comes from its heading and it applies always", () => {
    expect(parseLensFile("# Money\n\nCheck rounding.\n", "money")).toEqual({ id: "money", title: "Money", applies: "always", rubric: "# Money\n\nCheck rounding." });
  });

  test("a frontmatter sets title, applies and where it was copied from", () => {
    const f = parseLensFile("---\nname: ux\ntitle: \"Deep UX\"\napplies: ui\nbased-on: ui\n---\n\nLook at states.", "ux");
    expect(f).toEqual({ id: "ux", title: "Deep UX", applies: "ui", basedOn: "ui", rubric: "Look at states." });
  });

  test("CRLF and a byte order mark", () => {
    expect(parseLensFile("\uFEFF# A\r\n\r\nbody\r\n", "a")).toMatchObject({ rubric: "# A\n\nbody" });
  });

  test.each([
    ["Bad", "# x\n\ny", "bad-id"],
    ["x", "  \n\n ", "empty"],
    ["x", "---\ntitle: t\n---\n\n   ", "empty"],
    ["x", "a".repeat(LENS_MAX_CHARS + 1), "too-long"],
    ["x", "a\u0000b", "bad-char"],
    ["x", "---\ntitle: t\nbody never closed", "bad-frontmatter"],
    ["x", "---\nname: y\n---\nbody", "name-mismatch"],
    ["x", "---\napplies: sometimes\n---\nbody", "bad-applies"],
    ["x", "---\nbased-on: ../etc\n---\nbody", "bad-based-on"],
    ["../x", "body", "bad-id"],
  ])("%s refused: %s", (id, text, error) => {
    expect(parseLensFile(text, id)).toEqual({ error } as never);
  });

  test("exactly the limit is accepted, nothing is cut", () => {
    const r = parseLensFile("a".repeat(LENS_MAX_CHARS), "x");
    expect("error" in r ? 0 : r.rubric.length).toBe(LENS_MAX_CHARS);
  });

  test("a long title is shortened, never the rubric", () => {
    const r = parseLensFile(`---\ntitle: ${"t".repeat(300)}\n---\nbody`, "x");
    expect("error" in r ? 0 : r.title.length).toBe(120);
  });
});

describe("serializeLensFile", () => {
  test("reading it back gives the same lens", () => {
    const f = { id: "ux", title: "Deep UX", applies: "ui" as const, basedOn: "ui", rubric: "# Deep UX\n\nLook at states." };
    expect(parseLensFile(serializeLensFile(f), "ux")).toEqual(f);
  });

  test("a title with a line break stays one line", () => {
    const out = serializeLensFile({ id: "x", title: "a\nb", applies: "always", rubric: "r" });
    expect(parseLensFile(out, "x")).toMatchObject({ title: "a b" });
  });
});

describe("suggestLensId", () => {
  test("the name in the frontmatter wins, then the file name, then the title", () => {
    expect(suggestLensId("---\nname: my-lens\n---\n# Other", "file.md")).toBe("my-lens");
    expect(suggestLensId("# Other title", "Meu Lens (v2).md")).toBe("meu-lens-v2");
    expect(suggestLensId("# Interface Média\n\nx")).toBe("interface-media");
  });

  test("nothing usable gives undefined", () => {
    expect(suggestLensId("body only", "???.md")).toBeUndefined();
  });

  test("a name: line in the body is not a name", () => {
    expect(suggestLensId("# T\n\nname: sneaky", "f.md")).toBe("f");
  });
});

describe("lensTitle", () => {
  test("first heading or the id", () => {
    expect(lensTitle("x\n# Title here\n", "id")).toBe("Title here");
    expect(lensTitle("no heading", "id")).toBe("id");
  });
});

describe("resolveLenses", () => {
  const e = (id: string, rubric: string) => ({ id, title: id, rubric });
  const builtin = [e("a", "ba"), e("b", "bb")];

  test("the repository beats the person, who beats the built-in; the place is kept", () => {
    const out = resolveLenses(builtin, [e("b", "ub"), e("c", "uc")], [e("b", "rb"), e("d", "rd")]);
    expect(out.map((l) => [l.id, l.source, l.rubric])).toEqual([
      ["a", "builtin", "ba"],
      ["b", "repo", "rb"],
      ["c", "user", "uc"],
      ["d", "repo", "rd"],
    ]);
    expect(out[1]!.overrides).toEqual(["builtin", "user"]);
    expect(out[2]!.overrides).toEqual([]);
  });

  test("with no other layer the built-ins come through untouched", () => {
    expect(resolveLenses(builtin, [], []).map((l) => l.source)).toEqual(["builtin", "builtin"]);
  });

  test("a repository lens replaces one the person added, and says so", () => {
    const [l] = resolveLenses([], [e("c", "uc")], [e("c", "rc")]);
    expect(l).toMatchObject({ source: "repo", rubric: "rc", overrides: ["user"] });
  });
});
