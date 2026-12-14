import { describe, expect, test } from "bun:test";
import { classifyEarlier, earlierFindings, makeMarker, sortEarlier, parseMarker, type EarlierFinding, type ExistingComment } from "../src/index.ts";

const comment = (severity: "blocker" | "major" | "minor" | "nit", p: Partial<ExistingComment> = {}): ExistingComment => ({
  path: "a.ts",
  line: 4,
  resolved: false,
  body: `🟠 **Major** · correctness — **Title of ${severity}**\n\nbody\n${makeMarker({ kind: "finding", ref: "F1@abc", version: "1", severity })}`,
  ...p,
});
const e = (p: Partial<EarlierFinding> = {}): EarlierFinding => ({ severity: "major", path: "a.ts", line: 1, title: "t", resolved: false, refound: false, ...p });
const ctx = { deltaFirst: false, gonePaths: new Set<string>() };

describe("earlier findings", () => {
  test("the marker carries the severity and ignores a made-up one", () => {
    expect(parseMarker(makeMarker({ kind: "finding", version: "1", severity: "minor" }))?.severity).toBe("minor");
    expect(parseMarker("<!-- crewreview:kind=finding;v=1;sev=huge -->")?.severity).toBeUndefined();
  });

  test("lists Crewreview's blockers, majors and minors with their title; not nits, other comments or older ones", () => {
    const list = earlierFindings([
      comment("blocker"),
      comment("minor", { resolved: true }),
      comment("nit"),
      { path: "a.ts", line: 1, resolved: false, body: "a person wrote this" },
      { path: "a.ts", line: 1, resolved: false, body: `old\n${makeMarker({ kind: "finding", version: "0" })}` },
    ]);
    expect(list.map((x) => [x.severity, x.title, x.resolved])).toEqual([
      ["blocker", "Title of blocker", false],
      ["minor", "Title of minor", true],
    ]);
  });

  test("marks the threads this review raised again", () => {
    const again = comment("major");
    const list = earlierFindings([again, comment("minor")], new Set([again]));
    expect(list.map((x) => x.refound)).toEqual([true, false]);
  });

  test("a closed thread is fixed, whatever else", () => {
    expect(classifyEarlier([e({ resolved: true, refound: true })], ctx)[0]!.status).toBe("fixed");
  });

  test("raised again means still open, even if the delta touched the file", () => {
    expect(classifyEarlier([e({ refound: true })], { ...ctx, deltaPaths: new Set(["a.ts"]) })[0]!.status).toBe("still-open");
  });

  test("a file that left the change no longer applies", () => {
    expect(classifyEarlier([e()], { ...ctx, gonePaths: new Set(["a.ts"]) })[0]!.status).toBe("no-longer-applies");
  });

  test("code the delta touched and nobody raised again was addressed", () => {
    expect(classifyEarlier([e()], { ...ctx, deltaPaths: new Set(["a.ts"]) })[0]!.status).toBe("fixed");
  });

  test("untouched code: open after a delta-first read, moot after a full read that didn't raise it", () => {
    expect(classifyEarlier([e()], { ...ctx, deltaFirst: true, deltaPaths: new Set(["b.ts"]) })[0]!.status).toBe("still-open");
    expect(classifyEarlier([e()], { ...ctx, deltaPaths: new Set(["b.ts"]) })[0]!.status).toBe("no-longer-applies");
  });

  test("sorts still open first, then by severity", () => {
    const out = sortEarlier([
      { ...e({ severity: "minor" }), status: "fixed" },
      { ...e({ severity: "minor", path: "z.ts" }), status: "still-open" },
      { ...e({ severity: "blocker" }), status: "fixed" },
    ]);
    expect(out.map((x) => [x.status, x.severity])).toEqual([["still-open", "minor"], ["fixed", "blocker"], ["fixed", "minor"]]);
  });
});
