import { describe, expect, test } from "bun:test";
import type { PullRequest } from "@crewreview/core";
import { repoRef, type HostAdapter } from "@crewreview/hosts";
import { newRepoEntry, parseConfig, requestSelfReview, Store, type PrTarget } from "../src/index.ts";

const pr = (headSha: string, extra: Partial<PullRequest> = {}): PullRequest => ({ number: 7, title: "t", body: "", author: "ana", authorIsBot: false, draft: false, state: "open", headSha, headRef: "x", baseRef: "main", labels: [], updatedAt: "", url: "u", fromFork: false, ...extra });

function target(review: { requestSelf?: "off" | "on-start" | "on-queue" } = {}, opts: { poster?: string; fail?: boolean } = {}) {
  const ref = repoRef("github", "github.com", "acme/shop");
  const asked: { pr: number; users: string[] }[] = [];
  const host = {
    repo: ref,
    whoami: async () => "crew",
    requestReviewers: async (p: PullRequest, users: string[]) => {
      asked.push({ pr: p.number, users });
      if (opts.fail) throw new Error("422 not a collaborator");
      return true;
    },
  } as unknown as HostAdapter;
  const poster = opts.poster ? ({ whoami: async () => opts.poster } as unknown as HostAdapter) : undefined;
  const x: PrTarget = { repo: { ...newRepoEntry(ref, { review }), ref }, host, token: "t", poster };
  return { x, asked };
}
const deps = (requestSelf?: "off" | "on-start" | "on-queue") => ({ config: parseConfig(requestSelf ? { review: { requestSelf } } : {}), store: new Store(":memory:") });

describe("review.requestSelf", () => {
  test("off (the default) never calls the host", async () => {
    const d = deps();
    const { x, asked } = target();
    expect(await requestSelfReview(d, x, pr("h1"), "start")).toBe(false);
    expect(await requestSelfReview(d, x, pr("h1"), "queue")).toBe(false);
    expect(asked).toEqual([]);
  });

  test("on-start calls the host once per head, and again for a new head", async () => {
    const d = deps("on-start");
    const { x, asked } = target();
    expect(await requestSelfReview(d, x, pr("h1"), "queue")).toBe(false);
    expect(await requestSelfReview(d, x, pr("h1"), "start")).toBe(true);
    expect(await requestSelfReview(d, x, pr("h1"), "start")).toBe(false);
    expect(asked).toEqual([{ pr: 7, users: ["crew"] }]);
    expect(await requestSelfReview(d, x, pr("h2"), "start")).toBe(true);
    expect(asked).toHaveLength(2);
  });

  test("on-queue asks at the queue, and the start of the same head does not ask again", async () => {
    const d = deps("on-queue");
    const { x, asked } = target();
    expect(await requestSelfReview(d, x, pr("h1"), "queue")).toBe(true);
    expect(await requestSelfReview(d, x, pr("h1"), "start")).toBe(false);
    expect(asked).toHaveLength(1);
  });

  test("a repository's own setting wins over the global one", async () => {
    const { x, asked } = target({ requestSelf: "on-start" });
    expect(await requestSelfReview(deps("off"), x, pr("h1"), "start")).toBe(true);
    const off = target({ requestSelf: "off" });
    expect(await requestSelfReview(deps("on-start"), off.x, pr("h1"), "start")).toBe(false);
    expect(asked).toHaveLength(1);
    expect(off.asked).toHaveLength(0);
  });

  test("asks as the review account when the repository has one", async () => {
    const { x, asked } = target({}, { poster: "crew-bot" });
    expect(await requestSelfReview(deps("on-start"), x, pr("h1"), "start")).toBe(true);
    expect(asked[0]!.users).toEqual(["crew-bot"]);
  });

  test("never on the crew's own pull request, nor when it is already asked", async () => {
    const d = deps("on-start");
    const { x, asked } = target();
    expect(await requestSelfReview(d, x, pr("h1", { author: "Crew" }), "start")).toBe(false);
    expect(await requestSelfReview(d, x, pr("h2", { requestedReviewers: ["CREW"] }), "start")).toBe(false);
    expect(asked).toEqual([]);
  });

  test("a host that refuses is not retried every cycle and never stops the review", async () => {
    const d = deps("on-start");
    const { x, asked } = target({}, { fail: true });
    expect(await requestSelfReview(d, x, pr("h1"), "start")).toBe(false);
    expect(await requestSelfReview(d, x, pr("h1"), "start")).toBe(false);
    expect(asked).toHaveLength(1);
  });
});
