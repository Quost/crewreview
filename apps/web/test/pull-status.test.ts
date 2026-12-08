import { describe, expect, test } from "bun:test";
import { createTranslator, LOCALES } from "@crewreview/i18n";
import type { PullItem } from "../src/api.ts";
import { shortList, statusChips } from "../src/pull-status.ts";

const t = createTranslator("en");
const review = (over: Partial<NonNullable<PullItem["status"]["review"]>> = {}) => ({ state: "waiting" as const, approvedBy: [], changesBy: [], staleBy: [], requested: [], teams: [], ...over });
const pr = (status: Partial<PullItem["status"]> = {}, over: Partial<Pick<PullItem, "draft" | "autoMerge">> = {}) => ({ draft: false, autoMerge: { on: false, byCrew: false }, status: { loading: false, failed: false, ...status }, ...over });
const texts = (p: ReturnType<typeof pr>, tr = t) => statusChips(tr, p).map((c) => `${c.tone}:${c.text}`);

describe("status chips", () => {
  test("names are cut to two, then how many more", () => {
    expect(shortList(["a"])).toBe("a");
    expect(shortList(["a", "b"])).toBe("a, b");
    expect(shortList(["a", "b", "c", "d"])).toBe("a, b +2");
  });

  test("while reading: one chip saying so, no guesses", () => {
    expect(texts(pr({ loading: true }))).toEqual(["neutral:Reading status…"]);
  });

  test("approved, green, with who is asked and the crew's auto-merge", () => {
    const p = pr({ review: review({ state: "approved", approvedBy: ["ana", "bia", "caio"], requested: ["dan"], teams: ["core"] }), ci: { state: "green", failing: [] }, openThreads: 0 }, { autoMerge: { on: true, byCrew: true } });
    expect(texts(p)).toEqual(["ok:Approved by ana, bia +1", "neutral:Review requested from dan, core team", "ok:CI passed", "ok:Auto-merge on, set by the crew"]);
  });

  test("changes requested and red CI name who and which jobs; open threads are counted", () => {
    const p = pr({ review: review({ state: "changes-requested", changesBy: ["bia"], approvedBy: ["ana"] }), ci: { state: "red", failing: ["test", "lint", "build"] }, openThreads: 3 });
    expect(texts(p)).toEqual(["bad:Changes requested by bia", "bad:CI failed: test, lint +1", "warn:3 open threads"]);
    expect(statusChips(t, p).find((c) => c.id === "ci")!.title).toBe("Failing: test, lint, build");
    expect(texts(pr({ openThreads: 1 }))).toEqual(["warn:1 open thread"]);
  });

  test("waiting for review; a draft isn't asked for one; an outdated approval is flagged", () => {
    expect(texts(pr({ review: review() }))).toEqual(["neutral:Waiting for review"]);
    expect(texts(pr({ review: review() }, { draft: true }))).toEqual([]);
    expect(texts(pr({ review: review({ staleBy: ["ana"] }) }))).toEqual(["warn:Approval is outdated"]);
  });

  test("every CI state has words, and an unknown one is left out", () => {
    const ci = (state: NonNullable<PullItem["status"]["ci"]>["state"]) => texts(pr({ ci: { state, failing: [] } }));
    expect(ci("green-with-warnings")).toEqual(["warn:CI passed with warnings"]);
    expect(ci("running")).toEqual(["live:CI running"]);
    expect(ci("red")).toEqual(["bad:CI failed"]);
    expect(ci("none")).toEqual(["neutral:No CI"]);
    expect(ci("unknown")).toEqual([]);
  });

  test("a host that answered nothing says the status is unavailable; a part that failed is just absent", () => {
    expect(texts(pr({ failed: true }))).toEqual(["warn:Status unavailable"]);
    expect(texts(pr({ ci: { state: "green", failing: [] } }))).toEqual(["ok:CI passed"]);
  });

  test("every chip has text and an icon, in every language", () => {
    const p = pr({ review: review({ state: "changes-requested", changesBy: ["bia"], requested: ["x"], teams: ["core"] }), ci: { state: "red", failing: ["test"] }, openThreads: 2 }, { autoMerge: { on: true, byCrew: false } });
    for (const l of LOCALES) {
      const tr = createTranslator(l);
      const chips = statusChips(tr, p);
      expect(chips.length).toBe(5);
      for (const c of chips) {
        expect(c.text.length).toBeGreaterThan(0);
        expect(c.text).not.toContain("web.pulls");
        expect(c.text).not.toMatch(/\{\w+\}/);
        expect(c.icon.length).toBeGreaterThan(0);
      }
    }
  });
});

describe("chip details and old data", () => {
  test("a part that couldn't be refreshed is marked old, the others aren't", () => {
    const p = pr({ stale: ["ci"], review: review({ state: "approved", approvedBy: ["ana"] }), ci: { state: "green", failing: [] }, openThreads: 1 });
    expect(statusChips(t, p).map((c) => `${c.id}:${c.old ?? false}`)).toEqual(["review:false", "ci:true", "threads:false"]);
  });

  test("the outdated note has words in every language", () => {
    for (const l of LOCALES) expect(createTranslator(l).t("web.pulls.status.outdated")).not.toContain("web.pulls");
  });
});
