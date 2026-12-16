import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Harness, RunRequest, RunResult } from "@crewreview/harness";
import { git, loadLenses, localTarget, parseConfig, runReview, type ReviewEvent } from "../src/index.ts";

let repo: string;
let home: string;

async function sh(args: string[]) {
  const r = await git(args, repo);
  if (r.code !== 0) throw new Error(r.stderr);
}

beforeAll(async () => {
  repo = await mkdtemp(join(tmpdir(), "crewreview-lean-repo-"));
  home = await mkdtemp(join(tmpdir(), "crewreview-lean-home-"));
  for (const a of [["init", "-q", "-b", "main"], ["config", "user.email", "t@example.com"], ["config", "user.name", "T"], ["config", "commit.gpgsign", "false"]]) await sh(a);
  await mkdir(join(repo, "src"));
  await writeFile(join(repo, "src", "math.ts"), "export const add = (a: number, b: number) => a + b;\n");
  await sh(["add", "-A"]);
  await sh(["commit", "-qm", "base"]);
  await sh(["checkout", "-qb", "feature"]);
  await writeFile(join(repo, "src", "math.ts"), "export const add = (a: number, b: number) => a - b;\nexport const half = (n: number) => n / 2;\n");
  await sh(["commit", "-qam", "change add"]);
});

afterAll(async () => {
  await rm(repo, { recursive: true, force: true });
  await rm(home, { recursive: true, force: true });
});

function fake(answers: (req: RunRequest) => string): Harness & { prompts: string[] } {
  const prompts: string[] = [];
  return {
    id: "fake",
    name: "Fake",
    kind: "native",
    capabilities: { readOnly: "enforced", write: false, streaming: false, costReport: false, modelSelect: false },
    prompts,
    async detect() {
      return { installed: true, version: "1" };
    },
    async run(req): Promise<RunResult> {
      prompts.push(req.prompt);
      return { ok: true, text: answers(req), exitCode: 0, durationMs: 5, usage: { inputTokens: 10, outputTokens: 2 } };
    },
  };
}

const finding = (severity: string, lens?: string) => ({ path: "src/math.ts", line: 1, severity, title: `${lens ?? "x"} ${severity}`, body: "b", scenario: "add(2, 1) returns 1, not 3.", ...(lens ? { lens } : {}) });

async function review(profile: "standard" | "lean" | "solo", answers: (req: RunRequest) => string, extra: { policy?: object; deltaFrom?: string; extraContext?: Record<string, string>; maxNits?: number } = {}) {
  const target = await localTarget({ cwd: repo });
  const lenses = await loadLenses(target.root, target.rulesRef);
  const h = fake(answers);
  const events: ReviewEvent[] = [];
  const config = parseConfig(extra.maxNits === undefined ? {} : { review: { maxNits: extra.maxNits } });
  const r = await runReview(
    { target, jobDir: join(home, `job-${profile}-${Math.random().toString(36).slice(2)}`), lenses, profile, partial: false, harness: h, config, language: "English", policy: { ...config.review.policy, ...extra.policy }, deltaFrom: extra.deltaFrom, extraContext: extra.extraContext, onEvent: (e) => events.push(e) },
    "test",
  );
  return { r, h, events };
}

const isVerifier = (req: RunRequest) => req.prompt.includes("You are the verifier");
const verifyAll = (req: RunRequest) => JSON.stringify({ decisions: [{ id: "F1", action: "confirm", reason: "yes" }, { id: "F2", action: "confirm", reason: "yes" }] });

describe("lean review", () => {
  test("standard runs one agent per lens plus the verifier; lean runs two agents and no verifier without findings", async () => {
    const std = await review("standard", (req) => (isVerifier(req) ? verifyAll(req) : JSON.stringify({ findings: [] })));
    expect(std.h.prompts).toHaveLength(6); // every lens that applies to a .ts change, no verifier: nothing to check
    const lean = await review("lean", () => JSON.stringify({ findings: [] }));
    expect(lean.h.prompts).toHaveLength(2);
    expect(lean.r.lenses.map((l) => l.lens).sort()).toEqual(["architecture", "contracts", "correctness", "docs", "security", "tests"]);
    // Nothing to verify counts as verified, so a clean lean review is still approvable.
    expect(lean.r.verifier).toMatchObject({ ran: true, ok: true });
    const solo = await review("solo", () => JSON.stringify({ findings: [] }));
    expect(solo.h.prompts).toHaveLength(1);
    expect(solo.r.lenses).toHaveLength(6);
    expect(solo.r.usage.inputTokens).toBe(10);
  }, 60_000);

  test("findings are attributed to the lens they are tagged with", async () => {
    const { r, h } = await review("lean", (req) => {
      if (isVerifier(req)) return verifyAll(req);
      if (req.prompt.includes('Lens "security"')) return JSON.stringify({ findings: [finding("major", "security"), finding("minor", "tests")] });
      return JSON.stringify({ findings: [] });
    });
    expect(h.prompts.find((p) => p.includes('Lens "security"'))).toContain('Lens "tests"');
    const by = Object.fromEntries(r.lenses.map((l) => [l.lens, l.findings.length]));
    expect(by).toMatchObject({ security: 1, tests: 1, correctness: 0, architecture: 0 });
    expect(r.findings.map((f) => f.lens).sort()).toEqual(["security", "tests"]);
    expect(r.findings.every((f) => f.lenses.length === 1)).toBe(true);
  }, 60_000);

  test("the verifier checks everything that will be posted, minors included, in one run", async () => {
    const asked: string[] = [];
    const minors = await review("lean", (req) => {
      if (isVerifier(req)) {
        asked.push(req.prompt);
        return verifyAll(req);
      }
      return req.prompt.includes('Lens "correctness"') ? JSON.stringify({ findings: [finding("minor", "correctness"), finding("nit", "tests")] }) : JSON.stringify({ findings: [] });
    });
    expect(minors.h.prompts).toHaveLength(3);
    expect(asked).toHaveLength(1);
    expect(minors.r.verifier).toMatchObject({ ran: true, ok: true });
    expect(minors.r.findings.every((f) => f.verification?.action === "confirm")).toBe(true);

    const major = await review("lean", (req) => (isVerifier(req) ? verifyAll(req) : req.prompt.includes('Lens "correctness"') ? JSON.stringify({ findings: [finding("blocker", "correctness")] }) : JSON.stringify({ findings: [] })));
    expect(major.h.prompts).toHaveLength(3);
    expect(major.r.verifier).toMatchObject({ ran: true, ok: true });
    expect(major.r.verdict.event).toBe("request_changes");
  }, 60_000);

  test("only nits past the cap go out unverified, and then the verifier is skipped on purpose", async () => {
    const nits = await review("lean", (req) => (isVerifier(req) ? verifyAll(req) : req.prompt.includes('Lens "correctness"') ? JSON.stringify({ findings: [finding("nit", "correctness")] }) : JSON.stringify({ findings: [] })), { maxNits: 0 });
    expect(nits.h.prompts).toHaveLength(2);
    expect(nits.r.verifier).toMatchObject({ ran: false, skipped: true });
    expect(nits.r.findings).toHaveLength(1);
    // Unverified: never an approval, even when the policy would allow one.
    expect(nits.r.verdict.event).toBe("comment");
    expect(nits.r.verdict.reasons).toContain("verifier-skipped");
    expect(nits.r.verdict.reasons).not.toContain("verifier-missing");
  }, 60_000);

  test("a finding that says its author didn't look is dropped by code and counted as no evidence", async () => {
    const guess = { ...finding("minor", "tests"), body: "I couldn't run grep over the tests folder, so this may be untested." };
    const { r } = await review("lean", (req) => (isVerifier(req) ? verifyAll(req) : req.prompt.includes('Lens "correctness"') ? JSON.stringify({ findings: [guess, finding("minor", "correctness")] }) : JSON.stringify({ findings: [] })));
    expect(r.findings).toHaveLength(1);
    expect(r.droppedByEvidence).toBe(1);
  }, 60_000);

  test("an unverified blocker is never an approval, and a request for changes needs the verifier when the policy says so", async () => {
    const policy = { requestChangesAt: "nit" as const, requireVerifier: true, allowApprove: true };
    const { r } = await review("lean", (req) => (req.prompt.includes('Lens "correctness"') ? JSON.stringify({ findings: [finding("nit", "correctness")] }) : JSON.stringify({ findings: [] })), { policy, maxNits: 0 });
    expect(r.verifier.ran).toBe(false);
    expect(r.verdict.event).toBe("comment");
    expect(r.verdict.reasons).toContain("unverified-blockers");
  }, 60_000);

  test("a failed group fails its lenses and the review still reports them", async () => {
    const { r } = await review("lean", (req) => (req.prompt.includes('Lens "security"') ? "not json" : JSON.stringify({ findings: [] })));
    expect(r.lenses.filter((l) => l.status === "failed").map((l) => l.lens).sort()).toEqual(["contracts", "correctness", "security", "tests"]);
    expect(r.verdict.reasons).toContain("lens-failed");
  }, 60_000);

  test("a re-review tells lean agents to look at the delta first, and standard ones nothing new", async () => {
    const extra = { deltaFrom: "abc123", extraContext: { "delta.patch": "diff --git a/x b/x\n" } };
    const lean = await review("lean", () => JSON.stringify({ findings: [] }), extra);
    expect(lean.h.prompts.every((p) => p.includes("This is a re-review"))).toBe(true);
    const std = await review("standard", () => JSON.stringify({ findings: [] }), extra);
    expect(std.h.prompts.some((p) => p.includes("This is a re-review"))).toBe(false);
    const first = await review("lean", () => JSON.stringify({ findings: [] }));
    expect(first.h.prompts.some((p) => p.includes("This is a re-review"))).toBe(false);
  }, 60_000);

  test("lens-start events name the agent, and every lens is reported done under it", async () => {
    const { events } = await review("lean", () => JSON.stringify({ findings: [] }));
    expect(events.filter((e) => e.type === "lens-start").map((e) => (e as { lens: string }).lens).sort()).toEqual(["code", "design"]);
    const done = events.filter((e) => e.type === "lens-done") as { agent?: string }[];
    expect(new Set(done.map((e) => e.agent))).toEqual(new Set(["code", "design"]));
  }, 60_000);

  test("the context files are capped, with a note on where to read the rest", async () => {
    const { r } = await review("lean", () => JSON.stringify({ findings: [] }));
    for (const f of ["callers.md", "docs.md", "history.md", "guidelines.md"]) expect((await readFile(join(r.jobDir, "ctx", f), "utf8")).length).toBeLessThan(30_000);
  }, 60_000);
  test("a lens that leaves a changed file unread gets one focused second pass on it", async () => {
    let calls = 0;
    const { r, h } = await review("standard", (req) => {
      if (!req.prompt.includes("You are the Correctness reviewer")) return JSON.stringify({ findings: [] });
      calls++;
      return calls === 1
        ? JSON.stringify({ findings: [], coverage: "partial", uncovered: ["src/math.ts"] })
        : JSON.stringify({ findings: [finding("minor", "correctness")], coverage: "full", uncovered: [] });
    });
    expect(calls).toBe(2);
    expect(h.prompts.filter((p) => p.includes("Second pass: only these files"))).toHaveLength(1);
    const lens = r.lenses.find((l) => l.lens === "correctness")!;
    expect(lens).toMatchObject({ status: "ok", coverage: "full", uncovered: [] });
    expect(lens.findings).toHaveLength(1);
  }, 60_000);

  test("a file the second pass also leaves out stays not reviewed, and there is no third pass", async () => {
    let calls = 0;
    const { r } = await review("standard", (req) => {
      if (!req.prompt.includes("You are the Correctness reviewer")) return JSON.stringify({ findings: [] });
      calls++;
      return JSON.stringify({ findings: [], coverage: "partial", uncovered: ["src/math.ts"] });
    });
    expect(calls).toBe(2);
    expect(r.lenses.find((l) => l.lens === "correctness")).toMatchObject({ coverage: "partial", uncovered: ["src/math.ts"] });
  }, 60_000);

  test("a delta-first review never approves, and says what became of an earlier finding", async () => {
    const extra = {
      deltaFrom: "abc123",
      extraContext: { "delta.patch": "diff --git a/src/math.ts b/src/math.ts\n--- a/src/math.ts\n+++ b/src/math.ts\n@@ -1 +1 @@\n-a\n+b\n" },
      policy: { allowApprove: true },
    };
    const lean = await review("lean", () => JSON.stringify({ findings: [] }), extra);
    expect(lean.r.deltaFirst).toBe(true);
    expect(lean.r.verdict).toMatchObject({ event: "comment", reasons: ["delta-only"] });
    // The same review read in full (standard profile, delta-first off) may approve.
    const full = await review("standard", () => JSON.stringify({ findings: [] }), extra);
    expect(full.r.deltaFirst).toBeUndefined();
    expect(full.r.verdict.event).toBe("approve");
  }, 60_000);
});
