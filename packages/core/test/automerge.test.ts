import { describe, expect, test } from "bun:test";
import { autoMergeDecision, type AutoMergeInput } from "../src/index.ts";

const ready = (over: Partial<AutoMergeInput> = {}): AutoMergeInput => ({
  method: "squash",
  me: "Quost",
  pr: { draft: false, fromFork: false, conflicts: false, author: "quost", headSha: "h1" },
  stacked: false,
  attendIdle: true,
  threads: [{ resolvable: true, resolved: true }, { resolvable: false, resolved: false }],
  reviews: [{ author: "ana", state: "approved", submittedAt: "2026-12-04T10:00:00Z", commitId: "h1" }],
  ci: "green",
  ciSettled: true,
  enabled: false,
  enabledByCrew: false,
  ...over,
});

describe("auto-merge", () => {
  test("a round pull request gets the host's auto-merge, with the repository's method", () => {
    expect(autoMergeDecision(ready())).toEqual({ action: "enable", method: "squash" });
    expect(autoMergeDecision(ready({ method: "rebase", ci: "running" }))).toEqual({ action: "enable", method: "rebase" });
    expect(autoMergeDecision(ready({ ci: "none" })).action).toBe("enable");
  });

  test("hands off: never turned on, and taken back when the crew had turned it on", () => {
    expect(autoMergeDecision(ready({ handsOff: true }))).toEqual({ action: "none", why: "hands-off" });
    expect(autoMergeDecision(ready({ handsOff: true, enabled: true, enabledByCrew: true }))).toEqual({ action: "disable", why: "hands-off" });
    expect(autoMergeDecision(ready({ handsOff: true, enabled: true }))).toEqual({ action: "none", why: "hands-off" });
  });

  test("already on: nothing to do", () => {
    expect(autoMergeDecision(ready({ enabled: true }))).toEqual({ action: "none" });
  });

  test("anything still open keeps it off", () => {
    const why = (over: Partial<AutoMergeInput>) => autoMergeDecision(ready(over));
    expect(why({ method: "off" })).toEqual({ action: "none", why: "off" });
    expect(why({ pr: { draft: true, fromFork: false, author: "quost", headSha: "h1" } })).toEqual({ action: "none", why: "draft" });
    expect(why({ pr: { draft: false, fromFork: false, author: "ana", headSha: "h1" } })).toEqual({ action: "none", why: "not-yours" });
    expect(why({ pr: { draft: false, fromFork: true, author: "quost", headSha: "h1" } })).toEqual({ action: "none", why: "fork" });
    expect(why({ stacked: true })).toEqual({ action: "none", why: "stacked" });
    expect(why({ pr: { draft: false, fromFork: false, conflicts: true, author: "quost", headSha: "h1" } })).toEqual({ action: "none", why: "conflicts" });
    expect(why({ ci: "red" })).toEqual({ action: "none", why: "ci-red" });
    expect(why({ threads: [{ resolvable: true, resolved: false }] })).toEqual({ action: "none", why: "threads" });
    expect(why({ attendIdle: false })).toEqual({ action: "none", why: "busy" });
  });

  test("approval: someone else's latest say counts, yours and comments don't", () => {
    const why = (reviews: AutoMergeInput["reviews"]) => autoMergeDecision(ready({ reviews })).action === "enable" ? "ready" : (autoMergeDecision(ready({ reviews })) as { why: string }).why;
    expect(why([])).toBe("no-approval");
    expect(why([{ author: "quost", state: "approved" }])).toBe("no-approval");
    expect(why([{ author: "ana", state: "commented" }])).toBe("no-approval");
    expect(why([{ author: "ana", state: "changes_requested", submittedAt: "1" }, { author: "ana", state: "approved", submittedAt: "2" }])).toBe("ready");
    expect(why([{ author: "ana", state: "approved", submittedAt: "1" }, { author: "ana", state: "changes_requested", submittedAt: "2" }])).toBe("changes-requested");
    expect(why([{ author: "ana", state: "approved", submittedAt: "1" }, { author: "ana", state: "commented", submittedAt: "2" }])).toBe("ready");
    expect(why([{ author: "ana", state: "approved" }, { author: "bia", state: "changes_requested" }])).toBe("changes-requested");
  });

  test("turned off again when something reopens, only if the crew turned it on", () => {
    const reopened = { enabled: true, threads: [{ resolvable: true, resolved: false }] };
    expect(autoMergeDecision(ready({ ...reopened, enabledByCrew: true }))).toEqual({ action: "disable", why: "threads" });
    expect(autoMergeDecision(ready({ ...reopened, enabledByCrew: false }))).toEqual({ action: "none", why: "threads" });
    expect(autoMergeDecision(ready({ enabled: true, enabledByCrew: true, attendIdle: false })).action).toBe("none");
    expect(autoMergeDecision(ready({ enabled: true, enabledByCrew: true, ci: "red" }))).toEqual({ action: "disable", why: "ci-red" });
  });

  test("CI must be green, running, or truly absent", () => {
    const why = (over: Partial<AutoMergeInput>) => autoMergeDecision(ready(over));
    expect(why({ ci: "unknown" })).toEqual({ action: "none", why: "ci-pending" });
    expect(why({ ci: "none", ciSettled: false })).toEqual({ action: "none", why: "ci-pending" });
    expect(why({ ci: "green-with-warnings" }).action).toBe("enable");
  });

  test("bots, and approvals of an older commit, don't approve", () => {
    const why = (reviews: AutoMergeInput["reviews"]) => (autoMergeDecision(ready({ reviews })) as { why?: string }).why ?? "ready";
    expect(why([{ author: "copilot", authorIsBot: true, state: "approved", commitId: "h1" }])).toBe("no-approval");
    expect(why([{ author: "ana", state: "approved", commitId: "h0" }])).toBe("no-approval");
    expect(why([{ author: "ana", state: "approved", commitId: "h0", submittedAt: "1" }, { author: "bia", state: "approved", commitId: "h1", submittedAt: "2" }])).toBe("ready");
    expect(why([{ author: "ana", state: "approved", submittedAt: "1" }, { author: "ana", state: "dismissed", submittedAt: "2" }])).toBe("no-approval");
  });

  test("turned off again when the setting goes off or the approval goes away", () => {
    const on = { enabled: true, enabledByCrew: true };
    expect(autoMergeDecision(ready({ ...on, method: "off" }))).toEqual({ action: "disable", why: "off" });
    expect(autoMergeDecision(ready({ ...on, reviews: [] }))).toEqual({ action: "disable", why: "no-approval" });
    expect(autoMergeDecision(ready({ ...on, ci: "unknown" })).action).toBe("none");
  });
});
