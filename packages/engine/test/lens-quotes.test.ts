import { describe, expect, test } from "bun:test";
import { ALL_LENSES } from "@crewreview/core";
import { builtinLenses, builtinSkills, parseConfig } from "../src/index.ts";

// A quotation in a built-in rubric has to be one a person checked against its source, and it carries its attribution:
// a blockquote line ending with "— Author, Work". In a lens that cites authors, a long span in double quotes outside a
// blockquote is refused too, so an author's sentence can't slip in as if it were ours.
const CITES_AUTHORS = new Set(["ux-heuristics"]);
const QUOTED = /[“"]([^“”"\n]+)[”"]/g;
const words = (s: string) => s.trim().split(/\s+/).length;

describe("quotations in the built-in lenses", () => {
  for (const l of builtinLenses()) {
    test(`${l.id}: every quotation is attributed`, () => {
      for (const line of l.rubric.split("\n")) {
        if (line.startsWith(">")) expect(line).toMatch(/—\s+[^,]+,\s+\S.*$/);
        else if (CITES_AUTHORS.has(l.id)) for (const m of line.matchAll(QUOTED)) expect(words(m[1]!)).toBeLessThan(5);
      }
    });
  }

  test("a long quotation outside a blockquote is what the test catches", () => {
    const bad = 'He said "this is a long invented quote" once.';
    const hits = [...bad.matchAll(QUOTED)].filter((m) => words(m[1]!) >= 5);
    expect(hits).toHaveLength(1);
  });

  test("the sources are named, with author and work", () => {
    const ux = builtinLenses().find((l) => l.id === "ux-heuristics")!.rubric;
    for (const s of ["Don Norman", "The Design of Everyday Things", "Jakob Nielsen", "Steve Krug", "WCAG"]) expect(ux).toContain(s);
    for (const name of ["Visibility of System Status", "Match Between the System and the Real World", "User Control and Freedom", "Consistency and Standards", "Error Prevention", "Recognition Rather than Recall", "Flexibility and Efficiency of Use", "Aesthetic and Minimalist Design", "Help Users Recognize, Diagnose, and Recover from Errors", "Help and Documentation"]) expect(ux).toContain(name);
  });
});

describe("the deep design lens", () => {
  test("is a built-in lens, but not one the review runs unless asked", () => {
    expect(builtinLenses().some((l) => l.id === "ux-heuristics")).toBe(true);
    expect(ALL_LENSES as readonly string[]).not.toContain("ux-heuristics");
    expect(parseConfig({}).review.lenses).not.toContain("ux-heuristics");
  });

  test("appears in the skills catalog next to the others", () => {
    expect(builtinSkills().find((s) => s.id === "lens-ux-heuristics")).toMatchObject({ kind: "lens", title: "UX heuristics" });
  });
});
