import { expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_POLICY, parseMarker, type Finding } from "@crewreview/core";
import { createTranslator } from "@crewreview/i18n";
import { previewLabels, renderHostReview, reviewedHeadsOnHost, type PostStyle, type ReviewReport } from "../src/index.ts";

const f = (id: string, severity: Finding["severity"], line: number): Finding => ({ id, lens: "tests", lenses: ["tests"], path: "src/a.ts", line, severity, title: `title ${id}`, body: "body", confidence: "high" });

test("the post opens with the trust seal and what it rests on, in the chosen style, and lists extra nits once", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "crewreview-post-"));
  try {
    await mkdir(join(jobDir, "ctx"));
    const hunk = Array.from({ length: 6 }, (_, i) => `+line ${i + 1}`).join("\n");
    await writeFile(join(jobDir, "ctx", "diff.patch"), `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1,6 @@\n${hunk}\n`);
    const findings = [{ ...f("F1", "major", 1), scenario: "A retry after a 5xx sends the command twice." }, f("F2", "nit", 2), f("F3", "nit", 3), f("F4", "nit", 4), { ...f("F5", "minor", 5), confidence: "low" as const, capped: { from: "major" as const, reason: "no-scenario" as const } }];
    const report = {
      version: "test",
      promptVersion: "6",
      target: { branch: "b", base: "main", baseSha: "a".repeat(40), headSha: "1234567890abcdef1234567890abcdef12345678", rulesRef: "x", ci: "green", mergeBaseSha: "a".repeat(40) },
      lenses: [{ lens: "tests", harness: "kiro", status: "ok", findings, coverage: "full", uncovered: [], durationMs: 1 }],
      findings,
      verifier: { ran: true, ok: true, dropped: [], downgraded: 0 },
      verdict: { event: "comment", reasons: ["approve-disabled"], counts: { blocker: 0, major: 1, minor: 0, nit: 3 } },
      trust: { level: "partial", reasons: ["files-unread"], merge: { level: "attention", reasons: ["major-open"], failing: [] } },
      reviewGuide: ".crewreview/REVIEW.md",
      checks: [
        { kind: "claim", text: "Idempotent by deal_id", source: "docs/integration.md", status: "holds", evidence: "scripts/b.mjs:10" },
        { kind: "rule", text: "New settings go to DEPLOY.md", status: "fails", evidence: "docs/DEPLOY.md:3" },
        { kind: "claim", text: "Only the worker writes <ids>", source: "pr", status: "unverified", unproven: true },
      ],
      jobDir,
    } as unknown as ReviewReport;
    const t = createTranslator("en");
    const r = await renderHostReview(report, t, "test", { severityStyle: "signs", maxNits: 1, askUnconfirmed: true });
    const lines = r.body.split("\n");
    // One block: merge readiness and why, then the head and how far to trust it, then the counts.
    expect(lines[2]).toBe("**🟡 Merge readiness: check first**");
    expect(lines[3]).toBe("Because: a major finding is still open.");
    expect(lines[4]).toBe("**🟡 Review confidence: partial** · Reviewed up to `1234567`.");
    expect(lines[5]).toBe("Because: some changed files weren't read.");
    expect(r.body).toContain("⚠️ major: 1");
    // One nit inline, the other two listed once in the summary.
    expect(r.comments.map((c) => c.line)).toEqual([1, 2]);
    expect(r.comments[1]!.body.startsWith("💅")).toBe(true);
    expect(r.body).toContain("<summary>2 more nits, listed here</summary>");
    expect(r.body).toContain("- 💅 `src/a.ts:3` title F3");
    expect(r.comments[0]!.body).toContain("**Scenario:** A retry after a 5xx sends the command twice.");
    // Low confidence: a question in the summary, not a comment on a line.
    expect(r.comments.some((c) => c.line === 5)).toBe(false);
    expect(r.body).toContain("#### Not confirmed: questions, not findings");
    expect(r.body).toContain("`src/a.ts:5` **title F5**");
    // What was checked, counted by code, failures first.
    expect(r.body).toContain("<summary>Claims and rules checked against the code: ✅ 1 · ❌ 1 · ❔ 1</summary>");
    const checks = lines.filter((l) => /^- (✅|❌|❔)/.test(l));
    expect(checks).toEqual([
      "- ❌ New settings go to DEPLOY.md (rule) · `docs/DEPLOY.md:3`",
      "- ❔ Only the worker writes ids (claim, pr) · no place in the code was given",
      "- ✅ Idempotent by deal_id (claim, docs/integration.md) · `scripts/b.mjs:10`",
    ]);
    // Which review guidance the crew followed.
    expect(lines).toContain("- Followed the team's review guidance in `.crewreview/REVIEW.md`");
    expect(DEFAULT_POLICY.requestChangesAt).toBe("blocker");
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
});

async function render(findings: Finding[], extra: Partial<ReviewReport> = {}, maxNits = Number.POSITIVE_INFINITY, style: Partial<PostStyle> = {}, locale: "en" | "pt-BR" | "es" | "de" | "zh-CN" = "en") {
  const jobDir = await mkdtemp(join(tmpdir(), "crewreview-post-"));
  try {
    await mkdir(join(jobDir, "ctx"));
    const hunk = Array.from({ length: 6 }, (_, i) => `+line ${i + 1}`).join("\n");
    await writeFile(join(jobDir, "ctx", "diff.patch"), `diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -0,0 +1,6 @@\n${hunk}\n`);
    const report = {
      version: "test",
      promptVersion: "6",
      target: { branch: "b", base: "main", baseSha: "a".repeat(40), headSha: "1234567890abcdef1234567890abcdef12345678", rulesRef: "x", ci: "green", mergeBaseSha: "a".repeat(40) },
      lenses: [{ lens: "tests", harness: "kiro", status: "ok", findings, coverage: "full", uncovered: [], durationMs: 1 }],
      findings,
      repeated: [],
      coveredByThreads: 0,
      droppedByEvidence: 0,
      verifier: { ran: true, ok: true, dropped: [], downgraded: 0 },
      verdict: { event: "comment", reasons: ["approve-disabled"], counts: { blocker: 0, major: 0, minor: 0, nit: 0 } },
      jobDir,
      ...extra,
    } as unknown as ReviewReport;
    return await renderHostReview(report, createTranslator(locale), "test", { severityStyle: "crewreview", maxNits, ...style });
  } finally {
    await rm(jobDir, { recursive: true, force: true });
  }
}

test("minors past the cap are listed once, and an unconfirmed guess is counted instead of asked", async () => {
  const guess: Finding = { ...f("F4", "minor", 4), confidence: "low" };
  const r = await render([f("F1", "major", 1), f("F2", "minor", 2), f("F3", "minor", 3), guess], {}, Number.POSITIVE_INFINITY, { maxMinors: 1 });
  expect(r.comments.map((c) => c.line)).toEqual([1, 2]);
  expect(r.body).toContain("<summary>1 more minor, listed here</summary>");
  expect(r.body).toContain("1 minor past the limit of 1 per review is listed below instead of on its line.");
  expect(r.body).toContain("1 finding was left out: low confidence, and the verifier did not confirm it.");
  expect(r.body).not.toContain("questions, not findings");
  const asked = await render([guess], {}, Number.POSITIVE_INFINITY, { askUnconfirmed: true });
  expect(asked.body).toContain("#### Not confirmed: questions, not findings");
});

test("nothing posted carries a secret we recognize, and the markers still parse", async () => {
  const leak = `ghp_${"a1B2".repeat(9)}`;
  const inline: Finding = { ...f("F1", "major", 2), body: `The test logs in with ${leak}.`, evidence: `const token = "${leak}";` };
  const outside: Finding = { ...f("F2", "minor", 99), title: `The fixture holds ${leak}` };
  const r = await render([inline, outside]);
  for (const text of [r.body, ...r.comments.map((c) => c.body)]) expect(text).not.toContain(leak);
  expect(r.comments[0]!.body).toContain("[REDACTED]");
  expect(r.body).toContain("[REDACTED]");
  expect(parseMarker(r.comments[0]!.body)?.kind).toBe("finding");
  expect(parseMarker(r.body)?.kind).toBe("review");
});

test("an inline comment keeps the statement on top and folds why it was flagged below", async () => {
  const finding: Finding = {
    ...f("F1", "major", 2),
    title: "Retry sends the charge twice",
    body: "The retry loop calls `charge()` again after a timeout.",
    scenario: "The gateway answers after 31 s: the <retry> fires and the card is charged twice.",
    evidence: "await charge(order) // ```",
    verification: { action: "upgrade", from: "minor", evidence: "src/a.ts:4", reason: "Nothing makes charge idempotent." },
  };
  const r = await render([finding]);
  expect(r.comments[0]!.body).toBe(
    [
      "🟠 **major** · Tests — **Retry sends the charge twice**",
      "",
      "The retry loop calls `charge()` again after a timeout.",
      "",
      "<details><summary>Why this was flagged</summary>",
      "",
      "**Scenario:** The gateway answers after 31 s: the &lt;retry&gt; fires and the card is charged twice.",
      "",
      "**Evidence:**",
      "",
      "````",
      "await charge(order) // ```",
      "````",
      "",
      "The verifier raised it from minor, see `src/a.ts:4`: Nothing makes charge idempotent.",
      "",
      "</details>",
      "",
      "<sub>[Crewreview](https://crewreview.pururucos.com.br/?ref=github) · high confidence · raised from minor by the verifier, see src/a.ts:4</sub>",
      "<!-- crewreview:kind=finding;v=test;ref=F1%401234567890ab;sev=major -->",
    ].join("\n"),
  );
  // The markers a later run reads still parse from the new bodies.
  expect(parseMarker(r.comments[0]!.body)).toEqual({ kind: "finding", version: "test", ref: "F1@1234567890ab", severity: "major" });
  expect(parseMarker(r.body)).toEqual({ kind: "review", version: "test", ref: "1234567890abcdef1234567890abcdef12345678" });
});

test("a finding with nothing to explain stays a short comment, without an empty fold", async () => {
  const r = await render([{ ...f("F1", "minor", 1), verification: { action: "confirm", reason: "  " } }]);
  expect(r.comments[0]!.body).not.toContain("<details>");
  expect(r.comments[0]!.body).toContain("high confidence · verified");
});

test("the verifier's confirmation and downgrade are explained in the fold", async () => {
  const r = await render([
    { ...f("F1", "minor", 1), verification: { action: "confirm", reason: "The guard is missing on this path." } },
    { ...f("F2", "minor", 2), verification: { action: "downgrade", from: "major", reason: "Only the admin job reaches it." } },
  ]);
  expect(r.comments[0]!.body).toContain("The verifier checked the code and confirmed it: The guard is missing on this path.");
  expect(r.comments[1]!.body).toContain("The verifier lowered it from major: Only the admin job reaches it.");
});

test("summary entries outside the diff fold their reasoning inside the list item", async () => {
  const r = await render([{ ...f("F1", "major", 40), body: "Line one.\nLine two.", scenario: "Two workers pick the same job." }]);
  expect(r.comments).toEqual([]);
  const at = r.body.indexOf("- 🟠 `src/a.ts:40` **title F1**");
  expect(at).toBeGreaterThan(-1);
  expect(r.body.slice(at).split("\n").slice(0, 10)).toEqual([
    "- 🟠 `src/a.ts:40` **title F1**",
    "",
    "  Line one.",
    "  Line two.",
    "",
    "  <details><summary>Why this was flagged</summary>",
    "",
    "  **Scenario:** Two workers pick the same job.",
    "",
    "  </details>",
  ]);
});

test("a re-review says, one line per reason, what it left out and why", async () => {
  const repeated = [f("R1", "minor", 1), f("R2", "minor", 2), { ...f("R3", "major", 3), title: "Still racy" }, f("R4", "nit", 4)];
  const extra = {
    repeated,
    coveredByThreads: repeated.length,
    droppedByEvidence: 1,
    droppedUnread: 2,
    delta: "abcdef1234567",
    verifier: { ran: true, ok: true, dropped: [f("D1", "minor", 1)], downgraded: 0 },
  } as Partial<ReviewReport>;
  const r = await render([f("F1", "nit", 1), f("F2", "nit", 2), f("F3", "nit", 3)], extra, 1);
  const notes = r.body.split("\n").filter((l) => l.startsWith("- ") && !l.includes("`src/"));
  expect(notes).toEqual([
    "- 4 findings already raised earlier are not repeated (1 major, 2 minor, 1 nit).",
    "- 2 nits past the limit of 1 per review are listed below instead of on their lines.",
    "- 1 finding was dropped for citing a file or line that doesn't exist.",
    "- 2 findings were dropped because their lens said it couldn't read those files.",
    "- The verifier discarded 1 finding after checking the code.",
  ]);
  expect(r.body).toContain("Focused on what changed since abcdef1, the last commit reviewed.");
  expect(r.body).toContain("#### Still open from the discussion\n\n- 🟡 `src/a.ts:1` title R1\n- 🟡 `src/a.ts:2` title R2\n- 🟠 `src/a.ts:3` Still racy");
  expect(r.comments.map((c) => c.line)).toEqual([1]);
});

test("a limit on inline threads leaves the rest in one line of the summary, and blockers always get their thread", async () => {
  const findings = [f("F1", "blocker", 1), f("F2", "minor", 2), f("F3", "minor", 3), f("F4", "minor", 4)];
  const all = await render(findings);
  expect(all.comments).toHaveLength(4);
  expect(all.body).not.toContain("inline comments");
  const r = await render(findings, {}, Number.POSITIVE_INFINITY, { threads: { minor: 1 } });
  expect(r.comments.map((c) => c.line)).toEqual([1, 2]);
  expect(r.body).toContain("2 findings past the limit of inline comments (2 minor) have no comment on their lines.");
  const total = await render(findings, {}, Number.POSITIVE_INFINITY, { threads: { total: 0 } });
  expect(total.comments.map((c) => c.line)).toEqual([1]);
  expect(total.body).toContain("3 findings past the limit of inline comments (3 minor)");
});

const markers = (r: { body: string; comments: { body: string }[] }) => [r.body, ...r.comments.map((c) => c.body)].map((b) => parseMarker(b));

test("custom icons and names show in the summary and the comments, in the comment language", async () => {
  const labels = { severity: { major: { icon: "🛑", label: "Corrigir" } }, category: { tests: { icon: "🧪" }, security: { label: "Segurança!" } } };
  const finding: Finding = { ...f("F1", "major", 2), lenses: ["tests", "security", "docs"] };
  const r = await render([finding], { verdict: { event: "comment", reasons: ["approve-disabled"], counts: { blocker: 0, major: 1, minor: 0, nit: 0 } } } as never, undefined, { severityStyle: "custom", labels }, "pt-BR");
  expect(r.comments[0]!.body.split("\n")[0]).toBe("🛑 **Corrigir** · 🧪 Testes, Segurança!, Documentação e afirmações — **title F1**");
  expect(r.body).toContain("🛑 Corrigir: 1");
  // Without the custom style, severities keep their style and translated names; categories still follow the labels.
  const plain = await render([finding], {}, undefined, { severityStyle: "crewreview", labels }, "pt-BR");
  expect(plain.comments[0]!.body.split("\n")[0]).toBe("🟠 **importante** · 🧪 Testes, Segurança!, Documentação e afirmações — **title F1**");
});

test("the hidden markers are the same whatever the icons and names are", async () => {
  const findings = [f("F1", "major", 2), { ...f("F2", "blocker", 3), lenses: ["security"] }];
  const base = await render(findings);
  const signs = await render(findings, {}, undefined, { severityStyle: "signs" });
  const custom = await render(findings, {}, undefined, { severityStyle: "custom", labels: { severity: { major: { icon: "X1", label: "Fix it" }, blocker: { icon: "💥" } }, category: { security: { icon: "🔒", label: "Sec" }, tests: { label: "QA" } } } }, "pt-BR");
  expect(base.comments[0]!.body).not.toBe(custom.comments[0]!.body);
  expect(markers(signs)).toEqual(markers(base));
  expect(markers(custom)).toEqual(markers(base));
  expect(markers(base).every((m) => m !== undefined)).toBe(true);
  // Re-review and thread resolution read only the marker: the same head and the same finding refs.
  expect(reviewedHeadsOnHost([], [custom.body])).toEqual(reviewedHeadsOnHost([], [base.body]));
  expect(reviewedHeadsOnHost([], [custom.body]).size).toBe(1);
});

test("the dashboard preview uses the same text as the posted comment", () => {
  const t = createTranslator("pt-BR");
  const p = previewLabels(t, { severityStyle: "custom", labels: { severity: { nit: { icon: "·", label: "capricho" } } }, maxNits: 1 });
  expect(p.findings.map((x) => x.severity)).toEqual(["blocker", "major", "minor", "nit"]);
  expect(p.findings[3]!.heading).toBe("· **capricho** · Documentação e afirmações — **A consulta é montada com entrada do usuário sem escape**");
  expect(p.summary).toBe("🔴 bloqueador: 1 · 🟠 importante: 1 · 🟡 menor: 1 · · capricho: 1");
});

test("red CI is its own line, naming the failed checks, and a probably unrelated one is no headline", async () => {
  const jobDir = await mkdtemp(join(tmpdir(), "crewreview-post-"));
  await mkdir(join(jobDir, "ctx"));
  await writeFile(join(jobDir, "ctx", "diff.patch"), "");
  const mk = (merge: object, ci: string) => ({
    version: "test",
    promptVersion: "6",
    target: { branch: "b", base: "main", baseSha: "a".repeat(40), headSha: "1234567890abcdef1234567890abcdef12345678", rulesRef: "x", ci },
    lenses: [{ lens: "tests", harness: "kiro", status: "ok", findings: [], coverage: "full", uncovered: [], durationMs: 1 }],
    findings: [],
    verifier: { ran: true, ok: true, dropped: [], downgraded: 0 },
    verdict: { event: "comment", reasons: ["ci-not-green"], counts: { blocker: 0, major: 0, minor: 0, nit: 0 } },
    trust: { level: "trusted", reasons: [], merge },
    jobDir,
  }) as unknown as ReviewReport;
  const t = createTranslator("en");
  const unrelated = await renderHostReview(mk({ level: "attention", reasons: ["ci-red-unrelated"], failing: ["audit"] }, "red"), t, "test", { severityStyle: "signs", maxNits: 1 });
  // Full confidence is not said in bold: only the head reviewed.
  expect(unrelated.body).toContain("Reviewed up to `1234567`.");
  expect(unrelated.body).not.toContain("Review confidence");
  expect(unrelated.body).toContain("ℹ️ CI is red, probably unrelated to this change: `audit`.");
  expect(unrelated.body).not.toContain("⛔");
  const related = await renderHostReview(mk({ level: "blocked", reasons: ["ci-red"], failing: ["test", "audit"] }, "red"), t, "test", { severityStyle: "signs", maxNits: 1 });
  expect(related.body).toContain("**⛔ Merge readiness: not ready**");
  expect(related.body).toContain("Because: CI is red (`test`, `audit`).");
  // The red CI is said once: the verdict line doesn't repeat it.
  expect(related.body).not.toContain("CI isn't green");
  const ok = await renderHostReview(mk({ level: "ready", reasons: [], failing: [] }, "green"), t, "test", { severityStyle: "signs", maxNits: 1 });
  expect(ok.body).not.toContain("Merge readiness");
  await rm(jobDir, { recursive: true, force: true });
});

test("a re-review lists each earlier finding as fixed, still open or no longer applies", async () => {
  const e = (status: "fixed" | "still-open" | "no-longer-applies", severity: "blocker" | "major" | "minor", line: number) => ({ status, severity, path: "src/a.ts", line, title: `earlier ${line}`, resolved: false, refound: false });
  const r = await render([], { delta: "abcdef1234567", earlier: [e("fixed", "minor", 5), e("still-open", "major", 3), e("no-longer-applies", "blocker", 9)] } as Partial<ReviewReport>);
  const section = r.body.slice(r.body.indexOf("#### Earlier findings"));
  expect(section.split("\n").slice(0, 6)).toEqual([
    "#### Earlier findings",
    "",
    "- still open: 🟠 `src/a.ts:3` earlier 3",
    "- fixed: 🟡 `src/a.ts:5` earlier 5",
    "- no longer applies: 🔴 `src/a.ts:9` earlier 9",
    "",
  ]);
});

test("how the review was made folds away, and what changes trust stays visible", async () => {
  const r = await render([f("F1", "major", 1)], { reviewGuide: ".crewreview/REVIEW.md", lenses: [{ lens: "tests", harness: "kiro", status: "failed", findings: [], coverage: "full", uncovered: [], durationMs: 1 }] as never });
  const lines = r.body.split("\n");
  const open = lines.findIndex((l) => l.startsWith("<details><summary>How this was reviewed"));
  expect(open).toBeGreaterThan(-1);
  const close = lines.indexOf("</details>", open);
  const guide = lines.findIndex((l) => l.includes("review guidance"));
  expect(guide).toBeGreaterThan(open);
  expect(guide).toBeLessThan(close);
  const failed = lines.findIndex((l) => l.includes("didn't finish"));
  expect(failed).toBeGreaterThan(-1);
  expect(failed < open || failed > close).toBe(true);
});

test("a review with no provenance to show has no folded section", async () => {
  const r = await render([f("F1", "major", 1)]);
  expect(r.body).not.toContain("How this was reviewed");
});

/** The lines a reader sees without opening anything: outside folds, not blank, not the hidden marker. */
const visibleLines = (body: string) => {
  let depth = 0;
  return body.split("\n").filter((l) => {
    if (l.startsWith("<details")) depth++;
    const shown = depth === 0 && l.trim() !== "" && !l.startsWith("<!--");
    if (l.startsWith("</details>")) depth--;
    return shown;
  });
};

test("plain and conventional styles carry no emoji", async () => {
  const plain = await render([f("F1", "major", 1)], { verdict: { event: "comment", reasons: ["approve-disabled"], counts: { blocker: 0, major: 1, minor: 0, nit: 0 } } } as never, Number.POSITIVE_INFINITY, { severityStyle: "plain" });
  expect(plain.comments[0]!.body.startsWith("**major** · ")).toBe(true);
  expect(plain.body).toContain("major: 1");
  expect(/\p{Extended_Pictographic}/u.test(plain.body.replace(/<sub>.*<\/sub>/g, ""))).toBe(false);
  const conv = await render([f("F1", "major", 1), f("F2", "nit", 2)], {}, Number.POSITIVE_INFINITY, { severityStyle: "conventional" });
  expect(conv.comments[0]!.body.startsWith("**issue (blocking)** · ")).toBe(true);
  expect(conv.comments[1]!.body.startsWith("**nitpick (non-blocking)** · ")).toBe(true);
});

test("a fix for exactly the commented line is a one-click suggestion; anything else stays folded", async () => {
  const r = await render([{ ...f("F1", "minor", 2), suggestion: "const b = 2;" }, { ...f("F2", "minor", 3), endLine: 5, suggestion: "a\nb\nc" }]);
  expect(r.comments[0]!.body).toContain("```suggestion\nconst b = 2;\n```");
  expect(r.comments[1]!.body).not.toContain("```suggestion");
  expect(r.comments[1]!.body).toContain("<summary>Suggested change</summary>");
});

test("findings with one cause in one file are one comment that names every place", async () => {
  const r = await render([{ ...f("F1", "minor", 2), cause: "stale-doc" }, { ...f("F2", "minor", 4), cause: "stale-doc" }, f("F3", "minor", 5)]);
  expect(r.comments.map((c) => c.line)).toEqual([2, 5]);
  expect(r.comments[0]!.body).toContain("Same cause also at `src/a.ts:4`.");
});

test("a long finding shows its first sentences and folds the rest, word for word", async () => {
  const body = "It drops the error. The caller retries forever. Return the error instead. Here is a lot more detail that the reader can open.";
  const r = await render([{ ...f("F1", "minor", 2), body }]);
  const c = r.comments[0]!.body;
  expect(c).toContain("It drops the error. The caller retries forever. Return the error instead.");
  expect(c).toContain("<details><summary>More</summary>\n\nHere is a lot more detail that the reader can open.");
});

const busy = (): Partial<ReviewReport> =>
  ({
    reviewGuide: ".crewreview/REVIEW.md",
    verdict: { event: "request_changes", reasons: ["blocking-findings", "ci-not-green"], counts: { blocker: 1, major: 1, minor: 2, nit: 1 } },
    trust: { level: "partial", reasons: ["files-unread"], merge: { level: "blocked", reasons: ["blocker-open", "ci-red"], failing: ["tests", "lint"] } },
    checks: [{ kind: "claim", text: "Idempotent", status: "holds", evidence: "src/a.ts:1" }],
  }) as never;
const four = () => [f("F1", "blocker", 1), f("F2", "major", 2), f("F3", "minor", 3), f("F4", "nit", 4)].map((x) => ({ ...x, scenario: "A retry after a 5xx sends the command twice." }));

test("a typical review shows at most 12 lines before the first finding", async () => {
  const r = await render(four(), busy());
  expect(visibleLines(r.body).length).toBeLessThanOrEqual(12);
});

for (const locale of ["en", "pt-BR", "es", "de", "zh-CN"] as const) {
  test(`the whole post, in ${locale}: clean, with a blocker and red CI, and a re-review`, async () => {
    const clean = await render([], { verdict: { event: "approve", reasons: ["clean"], counts: { blocker: 0, major: 0, minor: 0, nit: 0 } }, trust: { level: "trusted", reasons: [], merge: { level: "ready", reasons: [], failing: [] } } } as never, Number.POSITIVE_INFINITY, {}, locale as never);
    const blocked = await render(four(), busy(), Number.POSITIVE_INFINITY, {}, locale as never);
    const again = await render([f("F1", "minor", 2)], { delta: "abcdef1234567", earlier: [{ status: "fixed", severity: "major", path: "src/a.ts", line: 3, title: "earlier", resolved: true, refound: false }] } as never, Number.POSITIVE_INFINITY, {}, locale as never);
    expect({ clean: clean.body, blocked: blocked.body, blockedComments: blocked.comments.map((c) => c.body), again: again.body }).toMatchSnapshot();
  });
}
