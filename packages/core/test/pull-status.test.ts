import { describe, expect, test } from "bun:test";
import { countOpenThreads, isBotLogin, reviewVerdicts, summarizeReviews } from "../src/index.ts";

const rev = (author: string, state: string, at: string, commitId = "h2", extra: Record<string, unknown> = {}): { author: string; state: string; submittedAt: string; commitId?: string; authorIsBot?: boolean } => ({ author, state, submittedAt: at, commitId, ...extra });
const sum = (reviews: ReturnType<typeof rev>[], over: Record<string, unknown> = {}) => summarizeReviews({ reviews, author: "quost", headSha: "h2", ...over });

describe("review summary", () => {
  test("no review at all: waiting", () => {
    expect(sum([])).toEqual({ state: "waiting", approvedBy: [], changesBy: [], staleBy: [], requested: [], teams: [] });
  });

  test("an approval of this head approves; who approved keeps its case", () => {
    const s = sum([rev("Ana", "approved", "2026-12-01T10:00:00Z"), rev("bia", "approved", "2026-12-01T11:00:00Z")]);
    expect(s.state).toBe("approved");
    expect(s.approvedBy).toEqual(["Ana", "bia"]);
  });

  test("a change request outweighs approvals, until that person approves later", () => {
    const reviews = [rev("ana", "approved", "2026-12-01T10:00:00Z"), rev("bia", "changes_requested", "2026-12-01T11:00:00Z")];
    expect(sum(reviews)).toMatchObject({ state: "changes-requested", changesBy: ["bia"], approvedBy: ["ana"] });
    expect(sum([...reviews, rev("bia", "approved", "2026-12-02T09:00:00Z")])).toMatchObject({ state: "approved", changesBy: [] });
  });

  test("only the latest say of a person counts; comments don't replace it; a dismissal takes it back", () => {
    expect(sum([rev("ana", "approved", "2026-12-01T10:00:00Z"), rev("ana", "commented", "2026-12-02T10:00:00Z")]).state).toBe("approved");
    expect(sum([rev("ana", "changes_requested", "2026-12-01T10:00:00Z"), rev("ana", "dismissed", "2026-12-02T10:00:00Z")]).state).toBe("waiting");
    expect(sum([rev("ana", "approved", "2026-12-01T10:00:00Z"), rev("ana", "dismissed", "2026-12-02T10:00:00Z")]).approvedBy).toEqual([]);
  });

  test("the author and bots don't count", () => {
    const s = sum([rev("Quost", "approved", "2026-12-01T10:00:00Z"), rev("ci-bot", "approved", "2026-12-01T10:00:00Z", "h2", { authorIsBot: true })]);
    expect(s).toMatchObject({ state: "waiting", approvedBy: [] });
  });

  test("an approval of an older commit is stale: it doesn't approve", () => {
    const s = sum([rev("ana", "approved", "2026-12-01T10:00:00Z", "h1")]);
    expect(s).toMatchObject({ state: "waiting", approvedBy: [], staleBy: ["ana"] });
  });

  test("a host that doesn't say the commit (GitLab) never makes an approval stale", () => {
    expect(sum([{ author: "ana", state: "approved", submittedAt: "2026-12-01T10:00:00Z" }]).state).toBe("approved");
  });

  test("who is still asked: not the author, not who already approved, teams as given", () => {
    const s = sum([rev("ana", "approved", "2026-12-01T10:00:00Z")], { requestedReviewers: ["Ana", "bia", "quost", "bia"], requestedTeams: ["core", "core"] });
    expect(s.requested).toEqual(["bia"]);
    expect(s.teams).toEqual(["core"]);
    // Asked again after asking for changes: still asked.
    expect(sum([rev("bia", "changes_requested", "2026-12-01T10:00:00Z")], { requestedReviewers: ["bia"] }).requested).toEqual(["bia"]);
  });

  test("your own approval doesn't make it approved when you pass yourself in skip", () => {
    const reviews = [rev("Me", "approved", "2026-12-01T10:00:00Z")];
    expect(sum(reviews).state).toBe("approved");
    expect(sum(reviews, { skip: ["me"] })).toMatchObject({ state: "waiting", approvedBy: [] });
  });

  test("bots aren't listed as requested reviewers", () => {
    const s = sum([], { requestedReviewers: ["Copilot", "copilot-pull-request-reviewer[bot]", "bia", "copilot-fan"] });
    expect(s.requested).toEqual(["bia", "copilot-fan"]);
    expect(isBotLogin("dependabot[bot]")).toBe(true);
    expect(isBotLogin("copilot-fan")).toBe(false);
  });

  test("auto-merge shares the same verdicts", () => {
    const v = reviewVerdicts([rev("ana", "approved", "2026-12-01T10:00:00Z", "h1")], ["me"], "h2");
    expect([...v]).toEqual([["ana", "stale"]]);
  });
});

describe("open threads", () => {
  test("counts resolvable threads nobody resolved", () => {
    expect(countOpenThreads([{ resolvable: true, resolved: false }, { resolvable: true, resolved: true }, { resolvable: false, resolved: false }])).toBe(1);
    expect(countOpenThreads([])).toBe(0);
  });
});
