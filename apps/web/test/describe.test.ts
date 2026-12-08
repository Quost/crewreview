import { describe as group, expect, test } from "bun:test";
import { createTranslator } from "@crewreview/i18n";
import { describe, describeEntry, foldQuiet, leftText } from "../src/describe.ts";

const t = createTranslator("en");
const cycle = (at: number, extra: Record<string, unknown> = {}) => ({ at, event: { type: "cycle", repos: 8, reviewed: 0, waiting: 0, ...extra } });

group("activity log", () => {
  test("empty checks in a row become one line, with how many and since when", () => {
    const skip = { at: 4, event: { type: "skip", repo: "acme-shop", number: 1, reason: "draft" } };
    const folded = foldQuiet([cycle(1), cycle(2), cycle(3), skip, cycle(5), cycle(6, { reviewed: 1 }), cycle(7, { repos: 9 })]);
    expect(folded.map((e) => [e.at, e.quiet?.count ?? 1])).toEqual([
      [3, 3],
      [4, 1],
      [5, 1],
      [6, 1],
      [7, 1],
    ]);
    expect(folded[0]!.quiet?.since).toBe(1);
    expect(describeEntry(t, folded[0]!).text).toContain("3 times since");
  });

  test("a check that couldn't reach a host says so instead of looking like an empty one", () => {
    const e = cycle(1, { repos: 0, offline: ["acme", "other-y"] });
    expect(foldQuiet([e, cycle(2, { repos: 0, offline: ["acme"] })])).toHaveLength(2);
    const line = describe(t, e.event);
    expect(line.tone).toBe("warn");
    expect(line.text).toContain("No connection to acme, other-y");
  });

  test("each harness problem says its own way out", () => {
    const line = (error: unknown) => describe(t, { type: "attend-outcome", repo: "acme-shop", number: 616, outcome: { kind: "harness", error } }).text;
    expect(line({ error: "needs-write-check", name: "kiro" })).toBe(t.t("web.log.needsProof", { repo: "acme-shop", number: 616, name: "kiro" }));
    expect(line({ error: "write-escapes", name: "kiro" })).toBe(`acme-shop#616: ${t.t("error.writeEscapes", { name: "kiro" })}`);
    expect(line({ error: "no-harness" })).toBe(`acme-shop#616: ${t.t("error.noHarness")}`);
    expect(line({ error: "not-read-only", name: "x" })).toBe(`acme-shop#616: ${t.t("error.harnessNotReadOnly", { name: "x" })}`);
  });
});

group("items left for you", () => {
  test("an answer says which threads it left for you, with file and line", () => {
    const done = describe(t, { type: "attend-outcome", repo: "health", number: 630, outcome: { kind: "done", attendId: 1, replies: 2, resolved: 2, unresolved: 0, reReview: true, needsHuman: 2, left: [{ kind: "thread", path: "AGENTS.md", line: 44 }, { kind: "conflict" }] } });
    expect(done.text).toContain("Left for you: AGENTS.md:44, the conflict with the base.");
    expect(done.tone).toBe("warn");
    expect(leftText(t, undefined)).toBe("");
  });
});

group("a title the attendant changed", () => {
  test("the answer in the activity and the one waiting in the inbox say the new title", () => {
    const done = describe(t, { type: "attend-outcome", repo: "health", number: 1074, outcome: { kind: "done", attendId: 1, replies: 1, resolved: 0, unresolved: 0, reReview: false, needsHuman: 0, title: "feat(usage): add telemetry (WEMOB-1605)" } });
    expect(done.text).toContain("Title changed to “feat(usage): add telemetry (WEMOB-1605)”.");
    expect(done.tone).toBe("ok");
    const waiting = describe(t, { type: "attend-outcome", repo: "health", number: 1074, outcome: { kind: "pending", attendId: 2, fixed: 1, replies: 1, title: "feat: a (WEMOB-1)" } });
    expect(waiting.text).toContain("Changes the pull request title to “feat: a (WEMOB-1)”.");
  });
});

group("auto-merge", () => {
  test("each action has its own line and tone", () => {
    const e = (action: string, more = {}) => describe(t, { type: "auto-merge", repo: "health", number: 878, action, method: "squash", ...more });
    expect(e("enabled")).toEqual({ text: t.t("autoMerge.enabled", { repo: "health", number: 878, method: "squash" }), tone: "ok" });
    expect(e("merged").tone).toBe("ok");
    expect(e("disabled", { why: "threads" }).text).toBe("health#878: auto-merge turned off: a thread is open.");
    expect(e("failed", { error: "Auto merge is not allowed for this repository" }).tone).toBe("bad");
  });

  test("a conflict left to you is said as such, not as nothing to answer", () => {
    const line = (outcome: Record<string, unknown>) => describe(t, { type: "attend-outcome", repo: "health", number: 1133, outcome: { kind: "nothing", ...outcome } });
    expect(line({})).toMatchObject({ text: "health#1133: nothing to answer.", tone: "neutral" });
    expect(line({ blocked: 1, conflictLeft: true })).toMatchObject({ text: expect.stringContaining("left to you: the conflict with the base"), tone: "warn" });
  });
});
