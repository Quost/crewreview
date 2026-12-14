import { describe, expect, test } from "bun:test";
import {
  attributeLens,
  capSections,
  groupLenses,
  fitGuidelines,
  guidelineFocus,
  guidelinesNote,
  guidelinesToMention,
  splitSections,
  parseLensOutput,
  planVerifier,
  rankGuidelines,
  resolveReview,
  splitByLens,
  REVIEW_PROFILES,
} from "../src/index.ts";

const ALL = ["correctness", "contracts", "security", "architecture", "tests", "ui", "docs"];

describe("groupLenses", () => {
  test("standard, fast and gate run one agent per lens", () => {
    for (const p of ["standard", "fast", "gate"] as const) expect(groupLenses(ALL, p).map((g) => g.id)).toEqual(ALL);
  });
  test("lean makes two groups, code and design", () => {
    expect(groupLenses(ALL, "lean")).toEqual([
      { id: "code", lenses: ["correctness", "contracts", "security", "tests"] },
      { id: "design", lenses: ["architecture", "ui", "docs"] },
    ]);
  });
  test("lean drops members that don't apply and groups left empty", () => {
    expect(groupLenses(["correctness", "security", "architecture", "tests", "docs"], "lean")).toEqual([
      { id: "code", lenses: ["correctness", "security", "tests"] },
      { id: "design", lenses: ["architecture", "docs"] },
    ]);
    // A docs-only change: correctness and docs apply, one lens in each group, so each is a plain lens run.
    expect(groupLenses(["correctness", "docs"], "lean")).toEqual([
      { id: "correctness", lenses: ["correctness"] },
      { id: "docs", lenses: ["docs"] },
    ]);
    expect(groupLenses(["docs"], "lean")).toEqual([{ id: "docs", lenses: ["docs"] }]);
  });
  test("a lens no group names joins the last group", () => {
    expect(groupLenses([...ALL, "i18n"], "lean")[1]!.lenses).toEqual(["architecture", "ui", "docs", "i18n"]);
    expect(groupLenses(["i18n"], "lean")).toEqual([{ id: "i18n", lenses: ["i18n"] }]);
  });
  test("solo puts every lens in one group", () => {
    expect(groupLenses(ALL, "solo")).toEqual([{ id: "solo", lenses: ALL }]);
    expect(groupLenses(["correctness"], "solo")).toEqual([{ id: "correctness", lenses: ["correctness"] }]);
    expect(groupLenses([], "solo")).toEqual([]);
  });
  test("the same lens listed twice runs once", () => {
    expect(groupLenses(["tests", "tests"], "standard")).toHaveLength(1);
  });
});

describe("attributing findings to lenses", () => {
  const members = ["correctness", "security", "tests"];
  test("by the tag, case and spacing aside; untagged or unknown goes to the first", () => {
    expect(attributeLens("Security ", members)).toBe("security");
    expect(attributeLens(undefined, members)).toBe("correctness");
    expect(attributeLens("ui", members)).toBe("correctness");
  });
  test("the parser keeps the tag and splitByLens fills every member", () => {
    const out = parseLensOutput({
      findings: [
        { path: "a.ts", line: 1, severity: "major", title: "x", lens: "tests" },
        { path: "b.ts", line: 2, severity: "minor", title: "y" },
      ],
    })!;
    const by = splitByLens(out.findings, members);
    expect([...by.keys()]).toEqual(members);
    expect(by.get("tests")).toHaveLength(1);
    expect(by.get("correctness")).toHaveLength(1);
    expect(by.get("security")).toHaveLength(0);
  });
});

describe("planVerifier", () => {
  const f = (severity: "blocker" | "major" | "minor" | "nit") => ({ severity });
  test("off is off", () => expect(planVerifier({ enabled: false, profile: "lean", findings: [f("blocker")] })).toEqual({ run: false, verified: false }));
  test("no findings: nothing to verify, counts as verified, in every profile", () => {
    for (const profile of REVIEW_PROFILES) expect(planVerifier({ enabled: true, profile, findings: [] })).toEqual({ run: false, verified: true });
  });
  test("lean and solo check what will be posted, minors included, and skip only nits past the cap", () => {
    for (const profile of ["lean", "solo"] as const) {
      expect(planVerifier({ enabled: true, profile, findings: [f("minor"), f("nit")] })).toEqual({ run: true, verified: false });
      expect(planVerifier({ enabled: true, profile, maxNits: 0, findings: [f("nit"), f("nit")] })).toEqual({ run: false, verified: false });
      expect(planVerifier({ enabled: true, profile, findings: [f("nit"), f("major")] }).run).toBe(true);
      expect(planVerifier({ enabled: true, profile, findings: [f("blocker")] }).run).toBe(true);
    }
  });
  test("the other profiles verify any finding", () => {
    for (const profile of ["fast", "standard", "gate"] as const) expect(planVerifier({ enabled: true, profile, findings: [f("nit")] }).run).toBe(true);
  });
});

describe("profiles", () => {
  const global = { profile: "standard" as const, lenses: ALL, verifierRaise: true, policy: { allowApprove: true } as never, severityStyle: "crewreview" as const, labels: {}, maxNits: 5, maxMinors: 3, verifier: true, context: "full" as const, threads: {} };
  test("lean and solo are profiles and keep every lens and the verifier's settings", () => {
    for (const profile of ["lean", "solo"] as const) {
      const k = resolveReview(global, { profile });
      expect(k.profile).toBe(profile);
      expect(k.lenses).toEqual(ALL);
      expect(k.verifierRaise).toBe(true);
    }
  });
});

describe("guidelines for the context", () => {
  const d = (path: string) => ({ path, text: path });
  test("rules near the changed files come first, deepest first, then the root, then the untouched folders", () => {
    const docs = [d("AGENTS.md"), d("apps/web/AGENTS.md"), d("packages/core/AGENTS.md"), d(".kiro/steering/a.md"), d("packages/core/src/AGENTS.md"), d("CONTRIBUTING.md")];
    const ranked = rankGuidelines(docs, ["packages/core/src/x.ts"]).map((x) => x.path);
    expect(ranked).toEqual(["packages/core/src/AGENTS.md", "packages/core/AGENTS.md", "AGENTS.md", ".kiro/steering/a.md", "CONTRIBUTING.md", "apps/web/AGENTS.md"]);
  });
  test("the note names what was cut and where to read it, and is empty when nothing was", () => {
    expect(guidelinesNote([])).toBe("");
    expect(guidelinesNote(["AGENTS.md", "docs/a.md"])).toContain("AGENTS.md, docs/a.md");
    expect(guidelinesNote(["AGENTS.md"])).toContain("./head/");
  });
});

describe("capSections", () => {
  const section = (n: number, size: number) => `## S${n}\n${"x".repeat(size)}\n`;
  test("short text is untouched", () => expect(capSections("# T\n## a\nb\n", 1000, "look")).toEqual({ text: "# T\n## a\nb\n", left: 0 }));
  test("keeps whole sections in order and names how many were left out", () => {
    const text = `# Title\n\n${[1, 2, 3, 4].map((n) => section(n, 400)).join("")}`;
    const r = capSections(text, 1000, "Search ./head/.");
    expect(r.left).toBe(2);
    expect(r.text).toContain("## S1");
    expect(r.text).toContain("## S2");
    expect(r.text).not.toContain("## S3");
    expect(r.text).toContain("2 more sections left out");
    expect(r.text).toContain("Search ./head/.");
    expect(r.text.length).toBeLessThan(1300);
  });
  test("a first section bigger than the room is cut at a line break", () => {
    const text = `## Big\n${Array.from({ length: 200 }, (_, i) => `line ${i}`).join("\n")}\n`;
    const r = capSections(text, 800, "look");
    expect(r.text.length).toBeLessThan(1000);
    expect(r.text.startsWith("## Big\nline 0")).toBe(true);
    expect(r.text).toContain("Cut here");
  });
});

describe("rules fitted by section", () => {
  const sec = (h: string, body: string) => `## ${h}\n${body}\n`;
  const doc = (parts: string[]) => ({ path: "AGENTS.md", text: `# Rules\nIntro line.\n\n${parts.join("\n")}` });
  const filler = "x".repeat(300);

  test("the focus is words and extensions from the paths, without generic ones", () => {
    const f = guidelineFocus(["src/billing/InvoiceTotals.ts", "docs/readme.md"]);
    expect(f.words).toEqual(["billing", "invoice", "totals"]);
    expect(f.extensions).toEqual([".ts", ".md"]);
  });

  test("sections that mention the changed paths and words are kept first, the rest in order while room lasts", () => {
    const d = doc([sec("Naming", filler), sec("Billing", `Invoice totals use cents. ${filler}`), sec("Git", filler), sec("Release", filler)]);
    const r = fitGuidelines([d], { perFile: 900, total: 900 }, ["src/billing/totals.ts"]);
    const text = r.included[0]!.text;
    expect(r.cut).toEqual(["AGENTS.md"]);
    expect(text).toContain("## Billing");
    expect(text).toContain("## Naming");
    expect(text).toContain("Intro line.");
    // Document order is kept, and the two that did not fit are named.
    expect(text.indexOf("## Naming")).toBeLessThan(text.indexOf("## Billing"));
    expect(text).toContain("left out to fit (read them in ./head/AGENTS.md): ## Git | ## Release");
    expect(text.length).toBeLessThanOrEqual(900);
  });

  test("only whole sections are cut: every section is complete or absent", () => {
    const d = doc([sec("One", `${filler} END1`), sec("Two", `${filler} END2`), sec("Three", `${filler} END3`)]);
    const text = fitGuidelines([d], { perFile: 800, total: 800 }, []).included[0]!.text;
    const names = ["One", "Two", "Three"];
    names.forEach((name, i) => expect(text.includes(`## ${name}\n`)).toBe(text.includes(`END${i + 1}`)));
    expect(text).toContain("## Three");
  });

  test("a section is chosen by a changed path named in it", () => {
    const d = doc([sec("Web", filler), sec("Other", `See packages/api/handler.ts. ${filler}`)]);
    const text = fitGuidelines([d], { perFile: 700, total: 700 }, ["packages/api/handler.ts"]).included[0]!.text;
    expect(text).toContain("## Other");
    expect(text).toContain("## Web");
  });

  test("headings inside code fences do not split", () => {
    expect(splitSections("# T\n```\n## no\n## no2\n```\n## A\na\n## B\nb").map((s) => s.heading)).toEqual(["", "## A", "## B"]);
  });

  test("a file without headings is cut at the room, as before", () => {
    const r = fitGuidelines([{ path: "a.md", text: "a".repeat(50) }], { perFile: 10, total: 100 }, ["a.ts"]);
    expect(r.included[0]!.text).toContain("cut at 10 of 50");
    expect(r.cut).toEqual(["a.md"]);
  });

  test("a file that fits is untouched and not listed as cut", () => {
    const d = doc([sec("A", "a"), sec("B", "b")]);
    const r = fitGuidelines([d], { perFile: 1000, total: 1000 }, ["x.ts"]);
    expect(r.included[0]!.text).toBe(d.text.trim());
    expect(r.cut).toEqual([]);
  });

  test("the post names a cut rules file only when something cites it, and the review guide whenever it was cut", () => {
    const cut = ["AGENTS.md", "docs/style.md", "REVIEW.md"];
    expect(guidelinesToMention(cut, "REVIEW.md", ["nothing relevant"])).toEqual(["REVIEW.md"]);
    expect(guidelinesToMention(cut, "REVIEW.md", ["Breaks the rule in docs/style.md (section Names)"])).toEqual(["docs/style.md", "REVIEW.md"]);
    expect(guidelinesToMention(["AGENTS.md"], undefined, [])).toEqual([]);
    expect(guidelinesToMention([], "REVIEW.md", ["AGENTS.md"])).toEqual([]);
  });
});
