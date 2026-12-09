import { describe, expect, test } from "bun:test";
import type { QueueItem, QueueRepo } from "../src/api.ts";
import { countByFilter, inFilter, sortRepos, whyKey } from "../src/queue-view.ts";

const item = (number: number, p: Partial<QueueItem> = {}): QueueItem => ({ number, title: "", url: "", author: "ana", draft: false, state: "skipped", forced: false, canNow: false, ...p });
const repo = (name: string, pulls: QueueItem[]): QueueRepo => ({ repo: name, repoUrl: "", mode: "inbox", paused: false, trigger: "all", askLabel: "crewreview", pulls });

describe("review queue view", () => {
  const repos = [
    repo("b", [item(1, { state: "queued", position: 3 }), item(2, { reason: "draft" })]),
    repo("a", [item(3, { state: "reviewed" })]),
    repo("c", [item(4, { state: "reviewing" }), item(5, { state: "queued", position: 1 })]),
  ];

  test("filters: running counts as queued", () => {
    expect(inFilter(item(1, { state: "reviewing" }), "queued")).toBe(true);
    expect(inFilter(item(1, { state: "reviewed" }), "queued")).toBe(false);
    expect(countByFilter(repos)).toEqual({ all: 5, queued: 3, skipped: 1, reviewed: 1 });
  });

  test("repositories with the front of the line come first", () => {
    expect(sortRepos(repos).map((r) => r.repo)).toEqual(["c", "b", "a"]);
  });

  test("the reason's key", () => {
    expect(whyKey(item(1, { reason: "settling" }))).toBe("web.queue.why.settling");
    expect(whyKey(item(1, { state: "queued", forced: true }))).toBe("web.queue.why.queuedNow");
    expect(whyKey(item(1, { state: "queued" }))).toBe("web.queue.why.queued");
  });
});
