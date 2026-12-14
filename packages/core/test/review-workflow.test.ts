import { describe, expect, test } from "bun:test";
import {
  applyFindingEdits,
  blobUrl,
  cleanEditText,
  codeWindow,
  contextRadius,
  DEFAULT_POLICY,
  hasEdits,
  parseMarker,
  parseReviewEdits,
  reviseReview,
  summarizeFeedback,
  type Finding,
  type LensResult,
  type ReviseInput,
} from "../src/index.ts";

const f = (id: string, severity: Finding["severity"], p: Partial<Finding> = {}): Finding => ({ id, lens: "correctness", lenses: ["correctness"], path: "src/a.ts", line: 1, severity, title: id, body: "b", confidence: "high", ...p });
const lens: LensResult = { lens: "correctness", harness: "claude", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 1 };
const base = (findings: Finding[], repeated: Finding[] = []): ReviseInput => ({ findings, repeated, lenses: [lens], ci: "green", changedLines: 10, verifierRan: true, partial: false });
const approving = { ...DEFAULT_POLICY, allowApprove: true };

describe("edits before posting", () => {
  test("absent or empty edits are no edits; bad shapes are refused by field", () => {
    expect(parseReviewEdits(undefined)).toEqual({});
    expect(parseReviewEdits(null)).toEqual({});
    const empty = parseReviewEdits({});
    expect("edits" in empty && hasEdits(empty.edits)).toBe(false);
    expect(parseReviewEdits([])).toEqual({ error: "edits" });
    expect(parseReviewEdits({ drop: "F1" })).toEqual({ error: "edits.drop" });
    expect(parseReviewEdits({ drop: ["../F1"] })).toEqual({ error: "edits.drop" });
    expect(parseReviewEdits({ edit: [{ id: "F1", severity: "critical" }] })).toEqual({ error: "edits.edit.severity" });
    expect(parseReviewEdits({ edit: [{ id: "F1", title: "   " }] })).toEqual({ error: "edits.edit.title" });
    expect(parseReviewEdits({ edit: [{ id: "F1" }, { id: "F1" }] })).toEqual({ error: "edits.edit.id" });
    expect(parseReviewEdits({ edit: [{ id: "F1", body: 3 }] })).toEqual({ error: "edits.edit.body" });
  });

  test("edited text is plain text held to the model's limits: one-line title, redacted, no hidden marker", () => {
    const leak = `ghp_${"a1B2".repeat(9)}`;
    const r = parseReviewEdits({ drop: ["F2", "F2"], edit: [{ id: "F1", title: `  Uses\n${leak}  ${"x".repeat(300)}`, body: `Line one\r\nSee <!-- crewreview:kind=review;v=1 -->\u0007 ${leak}` }] });
    if (!("edits" in r) || !r.edits) throw new Error("expected edits");
    expect(r.edits.drop).toEqual(["F2"]);
    const e = r.edits.edit[0]!;
    expect(e.title!.startsWith("Uses [REDACTED] xxx")).toBe(true);
    expect(e.title!.length).toBeLessThanOrEqual(200);
    expect(e.body).toBe("Line one\nSee &lt;!-- crewreview:kind=review;v=1 --> [REDACTED]");
    expect(parseMarker(e.body!)).toBeUndefined();
    expect(cleanEditText("a".repeat(10_000), { max: 8000, singleLine: false })).toHaveLength(8000);
  });

  test("drop and edit by id across fresh and already-raised findings; unknown ids are an error", () => {
    const findings = [f("F1", "major", { capped: { from: "blocker", reason: "no-scenario" } }), f("F2", "nit"), f("F3", "minor", { verification: { action: "downgrade", from: "major", reason: "r" } })];
    const repeated = [f("F4", "major")];
    const r = applyFindingEdits(findings, repeated, { drop: ["F2", "F4"], edit: [{ id: "F3", severity: "blocker", title: "New title" }, { id: "F1", body: "New body" }] });
    if ("error" in r) throw new Error("unexpected");
    expect(r.findings.map((x) => [x.id, x.severity, x.title])).toEqual([["F3", "blocker", "New title"], ["F1", "major", "F1"]]);
    // A person's severity replaces the notes on how the model's came to be; an unchanged severity keeps them.
    expect(r.findings[0]!.verification).toBeUndefined();
    expect(r.findings[1]!.capped).toEqual({ from: "blocker", reason: "no-scenario" });
    expect(r.findings[1]!.body).toBe("New body");
    expect(r.repeated).toEqual([]);
    // The input is left alone.
    expect(findings[2]!.severity).toBe("minor");
    expect(applyFindingEdits(findings, repeated, { drop: ["F9"], edit: [{ id: "F8" }] })).toEqual({ error: "unknown-finding", ids: ["F9", "F8"] });
  });

  test("the verdict is decided again by the same rules, never taken from the request", () => {
    const blocker = f("F1", "blocker");
    const nit = f("F2", "nit");
    // Dropping the only blocker: the policy decides between comment and approve.
    const dropped = reviseReview(base([blocker, nit]), { drop: ["F1"], edit: [] }, approving);
    if ("error" in dropped) throw new Error("unexpected");
    expect(dropped.verdict.event).toBe("approve");
    expect([dropped.trust.level, dropped.trust.merge.level]).toEqual(["trusted", "ready"]);
    expect(dropped.verdict.counts).toEqual({ blocker: 0, major: 0, minor: 0, nit: 1 });
    const noApprove = reviseReview(base([blocker, nit]), { drop: ["F1"], edit: [] }, DEFAULT_POLICY);
    expect("verdict" in noApprove && noApprove.verdict).toMatchObject({ event: "comment", reasons: ["approve-disabled"] });
    // Raising a nit to blocker requests changes, and merge readiness says a blocker is open; the review's own
    // confidence doesn't move.
    const raised = reviseReview(base([nit]), { drop: [], edit: [{ id: "F2", severity: "blocker" }] }, DEFAULT_POLICY);
    expect("verdict" in raised && [raised.verdict.event, raised.trust.level, raised.trust.merge]).toEqual(["request_changes", "trusted", { level: "blocked", reasons: ["blocker-open"], failing: [] }]);
    // A red CI's failing checks reach merge readiness.
    const red = reviseReview({ ...base([nit]), ci: "red", ciFailing: ["unit tests"] }, { drop: ["F2"], edit: [] }, approving);
    expect("trust" in red && red.trust.merge).toEqual({ level: "blocked", reasons: ["ci-red"], failing: ["unit tests"] });
    // An already-raised blocker still blocks unless it's dropped too.
    const still = reviseReview(base([nit], [blocker]), { drop: ["F2"], edit: [] }, approving);
    expect("verdict" in still && still.verdict.event).toBe("request_changes");
    // Without the verifier a blocker only comments, as in the review itself.
    const unverified = reviseReview({ ...base([nit]), verifierRan: false }, { drop: [], edit: [{ id: "F2", severity: "blocker" }] }, DEFAULT_POLICY);
    expect("verdict" in unverified && unverified.verdict).toMatchObject({ event: "comment", reasons: ["unverified-blockers"] });
    expect(reviseReview(base([nit]), { drop: ["F7"], edit: [] }, DEFAULT_POLICY)).toEqual({ error: "unknown-finding", ids: ["F7"] });
  });
});

describe("code around a finding", () => {
  const text = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join("\n") + "\n";

  test("a window around the line, cut at the file's edges", () => {
    expect(codeWindow(text, 10, 2)).toEqual({ start: 8, line: 10, lines: ["line 8", "line 9", "line 10", "line 11", "line 12"], total: 30 });
    expect(codeWindow(text, 1, 3)!.lines).toEqual(["line 1", "line 2", "line 3", "line 4"]);
    expect(codeWindow(text, 99, 1)).toMatchObject({ start: 29, line: 30, lines: ["line 29", "line 30"] });
    expect(codeWindow(text, 10, 500)!.lines).toHaveLength(30);
    expect(codeWindow("a\r\nb\r\n", 1, 1)!.lines).toEqual(["a", "b"]);
    expect(codeWindow(`${"x".repeat(1000)}\n`, 1, 0)!.lines[0]).toHaveLength(401);
  });

  test("nothing for a binary file or a line that isn't a line", () => {
    expect(codeWindow("a\u0000b", 1, 1)).toBeNull();
    expect(codeWindow(text, 0, 1)).toBeNull();
    expect(codeWindow(text, 1.5, 1)).toBeNull();
  });

  test("the radius is a whole number within limits", () => {
    expect([contextRadius(undefined), contextRadius("3"), contextRadius("999"), contextRadius("-2"), contextRadius("x")]).toEqual([6, 3, 20, 6, 6]);
  });

  test("a link to the line on GitHub and GitLab, never with a path that leaves the repository", () => {
    const sha = "1234567890abcdef1234567890abcdef12345678";
    expect(blobUrl("github", "https://github.com/acme/shop", sha, "src/a b.ts", 12)).toBe(`https://github.com/acme/shop/blob/${sha}/src/a%20b.ts#L12`);
    expect(blobUrl("gitlab", "https://gitlab.example.com/g/sub/app", sha, "./lib/x.rb")).toBe(`https://gitlab.example.com/g/sub/app/-/blob/${sha}/lib/x.rb`);
    expect(blobUrl("github", "https://github.com/acme/shop", sha, "../../etc/passwd", 1)).toBeNull();
    expect(blobUrl("github", "https://github.com/acme/shop", sha, "/etc/passwd", 1)).toBeNull();
    expect(blobUrl("github", "https://github.com/acme/shop", "main", "src/a.ts", 1)).toBeNull();
    expect(blobUrl("github", "javascript:alert(1)//x", sha, "src/a.ts", 1)).toBeNull();
    // Trailing slashes are trimmed without a regular expression, however many there are.
    expect(blobUrl("github", `https://github.com/acme/shop${"/".repeat(50_000)}`, sha, "src/a.ts", 1)).toBe(`https://github.com/acme/shop/blob/${sha}/src/a.ts#L1`);
  });
});

describe("feedback on findings", () => {
  test("counted per lens and per harness within the window, most feedback first", () => {
    const rows = [
      { lens: "tests", harness: "claude", value: "noise" as const, at: 100 },
      { lens: "tests", harness: "codex", value: "noise" as const, at: 200 },
      { lens: "security", harness: "claude", value: "useful" as const, at: 300 },
      { lens: "tests", harness: "claude", value: "useful" as const, at: 400 },
      { lens: "docs", harness: "claude", value: "useful" as const, at: 50 },
    ];
    const s = summarizeFeedback(rows, 100);
    expect([s.useful, s.noise]).toEqual([2, 2]);
    expect(s.byLens).toEqual([
      { key: "tests", useful: 1, noise: 2 },
      { key: "security", useful: 1, noise: 0 },
    ]);
    expect(s.byHarness).toEqual([
      { key: "claude", useful: 2, noise: 1 },
      { key: "codex", useful: 0, noise: 1 },
    ]);
    expect(summarizeFeedback(rows, null).useful).toBe(3);
    expect(summarizeFeedback([], null)).toEqual({ since: null, useful: 0, noise: 0, byLens: [], byHarness: [] });
  });
});
