import { describe, expect, test } from "bun:test";
import {
  LabelOverridesSchema,
  cleanLabels,
  dedupeAgainstThreads,
  findingText,
  iconProblem,
  labelProblem,
  makeLabeler,
  makeMarker,
  mergeLabels,
  parseMarker,
  reReviewTargets,
  resolveReview,
  shouldRequestSelf,
  type Finding,
  type LabelOverrides,
  type SeverityStyle,
} from "../src/index.ts";

const names = { blocker: "bloqueante", major: "importante", minor: "menor", nit: "detalhe" } as const;
const cats: Record<string, string> = { security: "Segurança", tests: "Testes" };
const labeler = (style: SeverityStyle, overrides?: LabelOverrides) => makeLabeler({ style, overrides, severityName: (s) => names[s], categoryName: (id) => cats[id] });

describe("icon and label validation", () => {
  test("accepts short emoji and text", () => {
    expect(iconProblem("🛑")).toBeUndefined();
    expect(iconProblem("P0")).toBeUndefined();
    expect(iconProblem("12345678")).toBeUndefined();
    expect(labelProblem("Must fix")).toBeUndefined();
  });
  test("refuses more than 8 characters, newlines and markdown links", () => {
    expect(iconProblem("123456789")).toBe("too-long");
    expect(iconProblem("a\nb")).toBe("newline");
    expect(iconProblem("[x](http://e.com)")).toBe("markdown");
    expect(iconProblem("https://x.io")).toBe("markdown");
    expect(iconProblem("<b>")).toBe("markdown");
    expect(labelProblem("x".repeat(41))).toBe("too-long");
    expect(labelProblem("see [this](u)")).toBe("markdown");
  });
  test("counts a flag or an emoji as one character, not its code units", () => {
    expect(iconProblem("🇧🇷🇧🇷🇧🇷🇧🇷")).toBeUndefined();
  });
  test("the config schema applies the same rules", () => {
    expect(LabelOverridesSchema.safeParse({ severity: { blocker: { icon: "🛑", label: "Stop" } }, category: { security: { icon: "🔒" } } }).success).toBe(true);
    expect(LabelOverridesSchema.safeParse({ severity: { blocker: { icon: "[a](b)" } } }).success).toBe(false);
    expect(LabelOverridesSchema.safeParse({ severity: { urgent: { icon: "x" } } }).success).toBe(false);
    expect(LabelOverridesSchema.safeParse({ category: { "bad id": { icon: "x" } } }).success).toBe(false);
    expect(LabelOverridesSchema.safeParse({ category: { ui: { icon: "x", color: "red" } } }).success).toBe(false);
  });
});

describe("label resolution", () => {
  test("built-in styles keep their icons and use the translated names", () => {
    expect(labeler("crewreview").severity("blocker")).toEqual({ icon: "🔴", label: "bloqueante" });
    expect(labeler("signs").severity("nit")).toEqual({ icon: "💅", label: "detalhe" });
  });
  test("custom starts from crewreview's icons and applies per-severity overrides", () => {
    const l = labeler("custom", { severity: { blocker: { icon: "🛑", label: "Parar" }, nit: { label: "Capricho" } } });
    expect(l.severity("blocker")).toEqual({ icon: "🛑", label: "Parar" });
    expect(l.severity("nit")).toEqual({ icon: "⚪", label: "Capricho" });
    expect(l.severity("major")).toEqual({ icon: "🟠", label: "importante" });
  });
  test("severity overrides are ignored by the built-in styles", () => {
    expect(labeler("signs", { severity: { blocker: { icon: "🛑" } } }).severity("blocker").icon).toBe("⛔");
  });
  test("categories are translated by default and may carry a label and an icon, with any style", () => {
    const l = labeler("crewreview", { category: { security: { icon: "🔒" }, tests: { label: "QA" } } });
    expect(l.category("security")).toEqual({ icon: "🔒", label: "Segurança" });
    expect(l.category("tests")).toEqual({ label: "QA" });
    expect(l.category("my-lens")).toEqual({ label: "my-lens" });
    expect(l.categories(["security", "tests", "my-lens"])).toBe("🔒 Segurança, QA, my-lens");
  });
  test("a repository overrides the global labels field by field", () => {
    const merged = mergeLabels({ severity: { blocker: { icon: "🛑", label: "Parar" } }, category: { ui: { icon: "🎨" } } }, { severity: { blocker: { icon: "⛔" } }, category: { ui: { label: "Tela" } } });
    expect(merged.severity?.blocker).toEqual({ icon: "⛔", label: "Parar" });
    expect(merged.category?.ui).toEqual({ icon: "🎨", label: "Tela" });
  });
  test("empty entries mean the default", () => {
    expect(cleanLabels({ severity: { blocker: { icon: " ", label: "" } }, category: { ui: {} } })).toEqual({});
  });
  test("resolveReview carries the labels of the repository over the global ones", () => {
    const global = { profile: "standard" as const, lenses: [], verifierRaise: true, policy: {} as never, severityStyle: "custom" as const, labels: { severity: { nit: { icon: "·" } } }, maxNits: 5, maxMinors: 3, verifier: true, context: "full" as const, threads: {} };
    const r = resolveReview(global, { labels: { severity: { nit: { label: "tiny" } } }, severityStyle: "signs" });
    expect(r.severityStyle).toBe("signs");
    expect(r.labels.severity?.nit).toEqual({ icon: "·", label: "tiny" });
  });
});

describe("what a comment looks like never decides what it is", () => {
  const finding = (title: string): Finding => ({ id: "f1", path: "a.ts", line: 10, severity: "major", confidence: "high", lenses: ["security"], title, body: "The query is built from user input without escaping.", suggestion: undefined }) as unknown as Finding;
  const comment = (head: string) => `${head} — **Unescaped query in search**\n\nThe query is built from user input without escaping.\n\n${makeMarker({ kind: "finding", ref: "f1@abc", version: "1" })}`;

  test("the marker carries kind, ref and version only", () => {
    const m = makeMarker({ kind: "finding", ref: "f1@abc", version: "1.2.3" });
    expect(m).toBe("<!-- crewreview:kind=finding;v=1.2.3;ref=f1%40abc -->");
    expect(parseMarker(comment("🛑 **Parar** · 🔒 Segurança"))).toEqual({ kind: "finding", ref: "f1@abc", version: "1" });
    expect(parseMarker(comment("⚪ **nit** · Security"))).toEqual({ kind: "finding", ref: "f1@abc", version: "1" });
  });

  test("a finding comment is read the same whatever icon, label or category it was posted with", () => {
    const a = findingText(comment("🔴 **blocker** · Security"));
    const b = findingText(comment("🛑 **Parar agora** · 🔒 Segurança"));
    expect(a).toBe(b);
  });

  test("dedupe against a thread gives the same answer after the icons and labels changed", () => {
    const f = finding("Unescaped query in search");
    const thread = (head: string) => [{ path: "a.ts", line: 10, body: comment(head), resolved: false }];
    for (const head of ["🔴 **blocker** · Security", "🛑 **Parar agora** · 🔒 Segurança", "x **y** · z"]) {
      const r = dedupeAgainstThreads([f], thread(head));
      expect(r.covered).toHaveLength(1);
    }
    const other = finding("Missing timeout on the client");
    for (const head of ["🔴 **blocker** · Security", "🛑 **Parar agora** · 🔒 Segurança"]) expect(dedupeAgainstThreads([{ ...other, body: "no timeout" }], thread(head)).fresh).toHaveLength(1);
  });

  test("a body that is not a Crewreview finding is left alone", () => {
    const text = "Someone — wrote this\nand more";
    expect(findingText(text)).toBe(text);
  });
});

describe("asking for itself as a reviewer", () => {
  const base = { setting: "on-start" as const, moment: "start" as const, me: "crew-bot", author: "ana", requestedReviewers: [] as string[], askedForHead: false };
  test("off never asks", () => {
    expect(shouldRequestSelf({ ...base, setting: "off" })).toBe(false);
    expect(shouldRequestSelf({ ...base, setting: "off", moment: "queue" })).toBe(false);
  });
  test("on-start asks when it starts, not at the queue", () => {
    expect(shouldRequestSelf(base)).toBe(true);
    expect(shouldRequestSelf({ ...base, moment: "queue" })).toBe(false);
  });
  test("on-queue asks at the queue and at the start when it hasn't yet", () => {
    expect(shouldRequestSelf({ ...base, setting: "on-queue", moment: "queue" })).toBe(true);
    expect(shouldRequestSelf({ ...base, setting: "on-queue" })).toBe(true);
    expect(shouldRequestSelf({ ...base, setting: "on-queue", askedForHead: true })).toBe(false);
  });
  test("once per head, not on its own pull request, not when already asked", () => {
    expect(shouldRequestSelf({ ...base, askedForHead: true })).toBe(false);
    expect(shouldRequestSelf({ ...base, author: "Crew-Bot" })).toBe(false);
    expect(shouldRequestSelf({ ...base, requestedReviewers: ["CREW-bot"] })).toBe(false);
  });
});

describe("who the attendant asks to look again", () => {
  const reviews = [
    { author: "bia", state: "changes_requested" as const },
    { author: "caio", state: "approved" as const },
    { author: "dani", state: "commented" as const },
    { author: "copilot", state: "commented" as const, authorIsBot: true },
    { author: "crew-bot", state: "commented" as const },
    { author: "edu", state: "pending" as const },
  ];
  test("commented: reviewers who asked for changes, and whoever wrote the answered items", () => {
    expect(reReviewTargets({ who: "commented", reviews, askers: ["dani", "Bia"], me: "crew-bot" })).toEqual(["bia", "dani"]);
  });
  test("all: everyone who reviewed, without bots, you or drafts", () => {
    expect(reReviewTargets({ who: "all", reviews, askers: ["fe"], me: "crew-bot" })).toEqual(["bia", "caio", "dani", "fe"]);
  });
});
