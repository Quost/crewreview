import { describe, expect, test } from "bun:test";
import {
  createHost,
  fixtureTransport,
  gitAuthEnv,
  githubCiState,
  supersededSuites,
  gitlabCiState,
  parseRepoUrl,
  repoRef,
  HostError,
  httpTransport,
  TtlCache,
  type HostAdapter,
  type RequestOptions,
} from "../src/index.ts";

describe("repository URLs", () => {
  test("https, ssh, pull request pages and shorthand", () => {
    expect(parseRepoUrl("https://github.com/Quost/crewreview/pull/12")).toMatchObject({ kind: "github", slug: "Quost/crewreview", apiBase: "https://api.github.com" });
    expect(parseRepoUrl("git@github.com:Quost/crewreview.git").slug).toBe("Quost/crewreview");
    expect(parseRepoUrl("https://gitlab.com/group/sub/proj/-/merge_requests/3")).toMatchObject({ kind: "gitlab", slug: "group/sub/proj", apiBase: "https://gitlab.com/api/v4" });
    expect(parseRepoUrl("ssh://git@gitlab.example.com:2222/team/app.git")).toMatchObject({ kind: "gitlab", host: "gitlab.example.com" });
    expect(parseRepoUrl("Quost/crewreview").host).toBe("github.com");
    expect(parseRepoUrl("https://code.acme.io/team/app", "github").apiBase).toBe("https://code.acme.io/api/v3");
    expect(() => parseRepoUrl("https://code.acme.io/team/app")).toThrow();
    expect(() => parseRepoUrl("https://github.com/only-owner")).toThrow();
  });

  test("git auth goes in env config, not on the command line", () => {
    const env = gitAuthEnv(repoRef("github", "github.com", "o/r"), "tok");
    expect(env.GIT_CONFIG_KEY_0).toBe("http.https://github.com/.extraheader");
    expect(Buffer.from(env.GIT_CONFIG_VALUE_0!.split(" ").at(-1)!, "base64").toString()).toBe("x-access-token:tok");
  });
});

describe("CI state", () => {
  test("GitHub: any failure is red, anything pending is running", () => {
    expect(githubCiState([], []).state).toBe("none");
    expect(githubCiState([{ status: "completed", conclusion: "success" }], [{ state: "success" }]).state).toBe("green");
    expect(githubCiState([{ status: "in_progress" }], []).state).toBe("running");
    expect(githubCiState([{ status: "completed", conclusion: "failure", name: "test" }, { status: "queued" }], []).state).toBe("red");
    expect(githubCiState([{ status: "completed", conclusion: "skipped" }], [{ state: "error", context: "ci/legacy" }]).failing[0]?.name).toBe("ci/legacy");
  });

  test("GitHub: jobs left by a run a newer run of the same workflow replaced don't count", () => {
    // tupi_system_health#1288: the cancelled run's summary failed in seconds while the new run was still testing.
    const wf = [
      { id: 1, workflow_id: 10, name: "CI", check_suite_id: 100, created_at: "2026-12-14T17:45:20Z", conclusion: "cancelled" },
      { id: 2, workflow_id: 10, name: "CI", check_suite_id: 200, created_at: "2026-12-14T17:45:36Z", conclusion: null },
      { id: 3, workflow_id: 11, name: "Title", check_suite_id: 300, created_at: "2026-12-14T17:45:20Z", conclusion: "success" },
    ];
    const stale = supersededSuites(wf);
    expect([...stale]).toEqual(["100"]);
    const runs = [
      { name: "Quality summary", status: "completed", conclusion: "failure", check_suite: { id: 100 } },
      { name: "Tests and coverage", status: "in_progress", check_suite: { id: 200 } },
      { name: "Validate title", status: "completed", conclusion: "success", check_suite: { id: 300 } },
    ];
    expect(githubCiState(runs, []).state).toBe("red");
    expect(githubCiState(runs, [], stale)).toEqual({ state: "running", failing: [] });
    // The only run of a workflow is never left out, even when it failed.
    expect(supersededSuites([wf[0]!]).size).toBe(0);
  });

  test("GitLab: allow_failure that failed is green with a warning, not a pass", () => {
    expect(gitlabCiState([{ status: "success" }, { status: "failed", allow_failure: true, name: "secrets" }]).state).toBe("green-with-warnings");
    expect(gitlabCiState([{ status: "failed", allow_failure: false, name: "test" }]).state).toBe("red");
    expect(gitlabCiState([{ status: "running" }, { status: "success" }]).state).toBe("running");
    expect(gitlabCiState([{ status: "success" }, { status: "manual" }]).state).toBe("green");
  });
});

// The same contract for both hosts: given recorded API answers, the adapter returns the normalized model.
interface Scenario {
  name: string;
  host: HostAdapter;
  calls: { method: string; path: string; body?: unknown }[];
}

function github(overrides: Record<string, unknown> = {}): Scenario {
  const repo = repoRef("github", "github.com", "acme/shop");
  const t = fixtureTransport({
    "GET /user": { login: "quost" },
    "GET /repos/acme/shop/pulls": [
      { number: 7, title: "Add search", body: "Adds search.", user: { login: "ana", type: "User" }, draft: false, state: "open", head: { sha: "h7", ref: "search", repo: { full_name: "ana/shop" } }, base: { sha: "b7", ref: "main", repo: { full_name: "acme/shop" } }, labels: [{ name: "feature" }], updated_at: "2026-11-19T10:00:00Z", created_at: "2026-11-17T08:30:00Z", html_url: "https://github.com/acme/shop/pull/7" },
      { number: 8, title: "Bump deps", body: null, user: { login: "dependabot[bot]", type: "Bot" }, draft: true, state: "open", head: { sha: "h8", ref: "deps" }, base: { ref: "main" }, labels: [], updated_at: "", html_url: "" },
    ],
    "GET /repos/acme/shop/pulls/7": { number: 7, title: "Add search", user: { login: "ana" }, state: "open", head: { sha: "h7", ref: "search" }, base: { ref: "main" }, labels: [] },
    "POST https://api.github.com/graphql": {
      data: { repository: { pullRequest: { reviewThreads: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [
        { id: "T1", isResolved: false, isOutdated: false, path: "src/search.ts", line: 12, comments: { nodes: [{ databaseId: 101, body: "Escape the query?", createdAt: "2026-11-19T10:05:00Z", author: { login: "bia", __typename: "User" } }] } },
      ] } } } },
    },
    "GET /repos/acme/shop/issues/7/comments": [{ id: 55, body: "LGTM overall", user: { login: "bia", type: "User" }, created_at: "2026-11-19T10:06:00Z" }],
    "GET /repos/acme/shop/pulls/7/reviews": [{ id: 9, user: { login: "bia" }, state: "CHANGES_REQUESTED", body: "see comments", commit_id: "h7" }],
    "GET /repos/acme/shop/commits/h7/check-runs": { check_runs: [{ name: "test", status: "completed", conclusion: "failure", html_url: "u" }] },
    "GET /repos/acme/shop/commits/h7/status": { statuses: [] },
    "POST /repos/acme/shop/pulls/7/reviews": { html_url: "https://github.com/acme/shop/pull/7#review-1" },
    "GET /repos/acme/shop/collaborators/bia/permission": { permission: "maintain" },
    "POST /repos/acme/shop/pulls/7/requested_reviewers": {},
    "GET /repos/acme/shop/collaborators/eve/permission": { status: 404, data: { message: "Not Found" } },
    ...overrides,
  });
  return { name: "github", host: createHost(repo, t), calls: t.calls };
}

function gitlab(overrides: Record<string, unknown> = {}): Scenario {
  const repo = repoRef("gitlab", "gitlab.com", "acme/shop");
  const p = "/projects/acme%2Fshop";
  const t = fixtureTransport({
    "GET /user": { username: "quost" },
    [`GET ${p}/merge_requests`]: [
      { iid: 7, title: "Add search", description: "Adds search.", author: { username: "ana" }, draft: false, state: "opened", sha: "h7", source_branch: "search", target_branch: "main", labels: ["feature"], updated_at: "2026-11-19T10:00:00Z", created_at: "2026-11-17T08:30:00Z", web_url: "https://gitlab.com/acme/shop/-/merge_requests/7", source_project_id: 2, target_project_id: 1 },
      { iid: 8, title: "Bump deps", description: null, author: { username: "renovate-bot" }, work_in_progress: true, state: "opened", sha: "h8", source_branch: "deps", target_branch: "main", labels: [], updated_at: "", web_url: "" },
    ],
    [`GET ${p}/merge_requests/7`]: { iid: 7, title: "Add search", author: { username: "ana" }, state: "opened", sha: "h7", source_branch: "search", target_branch: "main", labels: [], web_url: "https://gitlab.com/acme/shop/-/merge_requests/7", diff_refs: { base_sha: "b7", start_sha: "s7", head_sha: "h7" } },
    [`GET ${p}/merge_requests/7/discussions`]: [
      { id: "T1", notes: [{ id: 101, body: "Escape the query?", author: { username: "bia" }, system: false, resolvable: true, resolved: false, position: { new_path: "src/search.ts", new_line: 12 }, created_at: "2026-11-19T10:05:00Z" }] },
      { id: "S1", notes: [{ id: 102, body: "added 1 commit", system: true }] },
      { id: "C1", notes: [{ id: 55, body: "LGTM overall", author: { username: "bia" }, system: false, resolvable: false, created_at: "2026-11-19T10:06:00Z" }] },
    ],
    [`GET ${p}/merge_requests/7/approvals`]: { approved_by: [] },
    [`GET ${p}/pipelines`]: [{ id: 900 }],
    [`GET ${p}/pipelines/900/jobs`]: [{ name: "test", status: "failed", allow_failure: false, web_url: "u" }],
    [`GET ${p}/merge_requests/7/draft_notes`]: [],
    [`POST ${p}/merge_requests/7/draft_notes`]: { id: 1 },
    [`POST ${p}/merge_requests/7/draft_notes/bulk_publish`]: { status: 204, data: null },
    [`POST ${p}/merge_requests/7/notes`]: { id: 9 },
    [`GET ${p}/members/all`]: [{ username: "bia", access_level: 40 }],
    ...overrides,
  });
  return { name: "gitlab", host: createHost(repo, t), calls: t.calls };
}

for (const make of [github, gitlab]) {
  describe(`${make().name} adapter contract`, () => {
    test("lists open pull requests in the shared model", async () => {
      const s = make();
      const list = await s.host.listOpenPullRequests();
      expect(list).toHaveLength(2);
      expect(list[0]).toMatchObject({ number: 7, title: "Add search", author: "ana", authorIsBot: false, draft: false, state: "open", headSha: "h7", headRef: "search", baseRef: "main", labels: ["feature"], fromFork: true, updatedAt: "2026-11-19T10:00:00Z", createdAt: "2026-11-17T08:30:00Z" });
      expect(list[1]).toMatchObject({ number: 8, authorIsBot: true, draft: true, body: "" });
      // A host that sends no creation time leaves it out; the crew then falls back to when it first saw the pull request.
      expect(list[1]!.createdAt).toBeUndefined();
      expect(await s.host.whoami()).toBe("quost");
    });

    test("who a review is asked of: people (and teams on GitHub); none when the host lists none", async () => {
      const s = make();
      const [first, second] = await s.host.listOpenPullRequests();
      expect(first!.requestedReviewers).toEqual([]);
      expect(first!.requestedTeams ?? []).toEqual([]);
      expect(second!.requestedReviewers).toEqual([]);

      const asked = make.name === "github" ? github : gitlab;
      const withAsked =
        asked === github
          ? github({ "GET /repos/acme/shop/pulls": [{ number: 7, title: "t", user: { login: "ana" }, state: "open", head: { sha: "h7", ref: "x" }, base: { ref: "main" }, labels: [], requested_reviewers: [{ login: "bia" }, { login: "caio" }], requested_teams: [{ slug: "core", name: "Core team" }] }] })
          : gitlab({ "GET /projects/acme%2Fshop/merge_requests": [{ iid: 7, title: "t", author: { username: "ana" }, state: "opened", sha: "h7", source_branch: "x", target_branch: "main", labels: [], reviewers: [{ username: "bia" }, { username: "caio" }] }] });
      const [pr] = await withAsked.host.listOpenPullRequests();
      expect(pr!.requestedReviewers).toEqual(["bia", "caio"]);
      expect(pr!.requestedTeams ?? []).toEqual(asked === github ? ["core"] : []);
    });

    test("threads: inline discussions and conversation comments, system notes left out", async () => {
      const s = make();
      const threads = await s.host.listThreads(7);
      const inline = threads.find((t) => t.path)!;
      expect(inline).toMatchObject({ id: "T1", path: "src/search.ts", line: 12, resolvable: true, resolved: false });
      expect(inline.comments[0]).toMatchObject({ id: "101", author: "bia", body: "Escape the query?" });
      const convo = threads.filter((t) => !t.path);
      expect(convo).toHaveLength(1);
      expect(convo[0]!.comments[0]!.body).toBe("LGTM overall");
    });

    test("checks of the head", async () => {
      const s = make();
      const pr = await s.host.getPullRequest(7);
      expect((await s.host.getChecks(pr)).state).toBe("red");
    });

    test("posts a review with inline comments", async () => {
      const s = make();
      const pr = await s.host.getPullRequest(7);
      const r = await s.host.postReview(pr, {
        headSha: "h7",
        event: "request_changes",
        body: "Summary",
        comments: [{ path: "src/search.ts", line: 12, body: "Injection" }],
        fallbackHeading: "Outside the diff",
      });
      expect(r.inline).toBe(1);
      expect(r.movedToBody).toBe(0);
      const posts = s.calls.filter((c) => c.method === "POST" && !c.path.includes("graphql"));
      expect(posts.length).toBeGreaterThan(0);
      expect(JSON.stringify(posts.map((c) => c.body))).toContain("Injection");
      expect(JSON.stringify(posts.map((c) => c.body))).toContain("Summary");
    });

    test("permissions", async () => {
      const s = make();
      expect(await s.host.permission("bia")).toBe(s.name === "github" ? "write" : "admin");
      expect(await s.host.permission("eve")).toBe("none");
    });

    test("re-review requests skip you and bots", async () => {
      const s = make();
      const pr = await s.host.getPullRequest(7);
      const asked = await s.host.requestReReview(pr, ["bia", "quost", "copilot[bot]"]);
      if (s.name === "github") {
        expect(asked).toBe(true);
        expect(s.calls.find((c) => c.path.endsWith("/requested_reviewers"))?.body).toEqual({ reviewers: ["bia"] });
      } else expect(asked).toBe(false);
    });

    test("requestReviewers adds the account asked and nothing for an empty list", async () => {
      const s = make();
      const pr = await s.host.getPullRequest(7);
      expect(await s.host.requestReviewers!(pr, [])).toBe(false);
      expect(s.calls.filter((c) => c.method === "POST" || c.method === "PUT")).toHaveLength(0);
    });

    test("head refspec", () => {
      expect(make().host.headRefspec(7, "refs/crewreview/head")).toContain("/7/head:refs/crewreview/head");
    });
  });
}

describe("requesting reviewers", () => {
  test("GitHub: posts the accounts, unlike a re-review it does not filter the crew's own", async () => {
    const s = github();
    const pr = await s.host.getPullRequest(7);
    expect(await s.host.requestReviewers!(pr, ["quost", " quost ", "bia"])).toBe(true);
    const call = s.calls.find((c) => c.path.endsWith("/pulls/7/requested_reviewers"))!;
    expect(call.method).toBe("POST");
    expect(call.body).toEqual({ reviewers: ["quost", "bia"] });
  });

  test("GitLab: adds the account to the reviewers already there (the API replaces the list)", async () => {
    const p = "/projects/acme%2Fshop";
    const s = gitlab({
      [`GET ${p}/merge_requests/7`]: { iid: 7, title: "t", author: { username: "ana" }, state: "opened", sha: "h7", source_branch: "s", target_branch: "main", labels: [], reviewers: [{ id: 11, username: "bia" }] },
      "GET /users?username=quost": [{ id: 5, username: "quost" }, { id: 6, username: "quost2" }],
      [`PUT ${p}/merge_requests/7`]: { iid: 7 },
    });
    const pr = await s.host.getPullRequest(7);
    expect(await s.host.requestReviewers!(pr, ["quost"])).toBe(true);
    const put = s.calls.find((c) => c.method === "PUT")!;
    expect(put.path).toBe(`${p}/merge_requests/7`);
    expect(put.body).toEqual({ reviewer_ids: [11, 5] });
  });

  test("GitLab: already a reviewer, or no such user: nothing is sent", async () => {
    const p = "/projects/acme%2Fshop";
    const s = gitlab({
      [`GET ${p}/merge_requests/7`]: { iid: 7, title: "t", author: { username: "ana" }, state: "opened", sha: "h7", source_branch: "s", target_branch: "main", labels: [], reviewers: [{ id: 5, username: "Quost" }] },
      "GET /users?username=ghost": [],
    });
    const pr = await s.host.getPullRequest(7);
    expect(await s.host.requestReviewers!(pr, ["quost"])).toBe(false);
    expect(await s.host.requestReviewers!(pr, ["ghost"])).toBe(false);
    expect(s.calls.filter((c) => c.method === "PUT")).toHaveLength(0);
  });
});

describe("host-specific behavior", () => {
  test("GitHub: your own pull request gets a comment, never an approval", async () => {
    const s = github({ "GET /repos/acme/shop/pulls/7": { number: 7, user: { login: "Quost" }, state: "open", head: { sha: "h7" }, base: {}, labels: [] } });
    const pr = await s.host.getPullRequest(7);
    const r = await s.host.postReview(pr, { headSha: "h7", event: "approve", body: "ok", comments: [], fallbackHeading: "x" });
    expect(r.event).toBe("comment");
    expect((s.calls.find((c) => c.path.endsWith("/reviews") && c.method === "POST")!.body as any).event).toBe("COMMENT");
  });

  test("GitHub: a 422 on inline comments moves them into the body", async () => {
    const t = failOnce(fixtureTransport({ "GET /user": { login: "quost" }, "POST /repos/acme/shop/pulls/7/reviews": { html_url: "u" } }), (m, p) => m === "POST" && p.endsWith("/reviews"), 422);
    const gh = createHost(repoRef("github", "github.com", "acme/shop"), t);
    const pr = { number: 7, author: "ana", headSha: "h7" } as never;
    const r = await gh.postReview(pr, { headSha: "h7", event: "comment", body: "Summary", comments: [{ path: "a.ts", line: 3, body: "x" }], fallbackHeading: "Outside the diff" });
    expect(r).toMatchObject({ inline: 0, movedToBody: 1 });
    const last = t.calls.filter((c) => c.method === "POST").at(-1)!.body as any;
    expect(last.comments).toEqual([]);
    expect(last.body).toContain("### Outside the diff");
    expect(last.body).toContain("`a.ts:3`");
  });

  test("GitLab: a line the diff doesn't have goes to the summary; our draft notes are published together", async () => {
    const p = "/projects/acme%2Fshop";
    const pr = await gitlab().host.getPullRequest(7);
    let inlineCalls = 0;
    const t = failOnce(
      fixtureTransport({
        "GET /user": { username: "quost" },
        [`GET ${p}/merge_requests/7/draft_notes`]: [],
        [`POST ${p}/merge_requests/7/draft_notes`]: { id: 1 },
        [`POST ${p}/merge_requests/7/draft_notes/bulk_publish`]: { status: 204, data: null },
        [`POST ${p}/merge_requests/7/notes`]: { id: 9 },
        [`POST ${p}/merge_requests/7/approve`]: {},
      }),
      (m, path, o) => m === "POST" && path.endsWith("/draft_notes") && Boolean((o?.body as any)?.position) && inlineCalls++ === 1,
      400,
    );
    const gl = createHost(repoRef("gitlab", "gitlab.com", "acme/shop"), t);
    const r = await gl.postReview(pr, {
      headSha: "h7",
      event: "approve",
      body: "Summary",
      comments: [{ path: "a.ts", line: 1, body: "one", oldLine: 1 }, { path: "a.ts", line: 99, body: "two" }],
      fallbackHeading: "Outside the diff",
    });
    expect(r).toMatchObject({ inline: 1, movedToBody: 1, event: "approve" });
    // Both paths always, and the old line on an unchanged line: without them GitLab fails when it publishes.
    const first = t.calls.find((c) => c.path.endsWith("/draft_notes") && (c.body as any)?.position)!.body as any;
    expect(first.position).toMatchObject({ old_path: "a.ts", new_path: "a.ts", new_line: 1, old_line: 1 });
    const summary = t.calls.find((c) => c.path.endsWith("/notes") && c.method === "POST")!.body as any;
    expect(summary.body).toContain("`a.ts:99`");
    expect(t.calls.some((c) => c.path.endsWith("/bulk_publish"))).toBe(true);
    expect(t.calls.some((c) => c.path.endsWith("/approve"))).toBe(true);
  });

  test("GitLab: a retry after a publish GitLab half-did skips what's already there instead of posting it twice", async () => {
    const p = "/projects/acme%2Fshop/merge_requests/7";
    const pr = await gitlab().host.getPullRequest(7);
    const one = "one\n<!-- crewreview:kind=finding;v=0.10.0;ref=F1%40h7 -->";
    const two = "two\n<!-- crewreview:kind=finding;v=0.10.0;ref=F2%40h7 -->";
    const summary = "Summary\n<!-- crewreview:kind=review;v=0.10.0;ref=h7 -->";
    const drafted: string[] = [];
    const posted: string[] = [];
    const t = {
      async request(method: string, path: string, o?: { body?: any }) {
        const ok = (data: unknown) => ({ status: 200, headers: new Headers(), data });
        if (method === "GET" && path === `${p}/draft_notes`) return ok([]);
        // The first attempt got a 500 back, but finding one was published. A note of yours with the same text isn't ours.
        if (method === "GET" && path === `${p}/notes`) return ok([{ body: one, system: false }, { body: "two", system: false }]);
        if (method === "POST" && path === `${p}/draft_notes`) return drafted.push(o?.body?.note), ok({ id: 5, line_code: "abc" });
        if (method === "POST" && path === `${p}/notes`) posted.push(o?.body?.body);
        return ok({});
      },
    };
    const gl = createHost(repoRef("gitlab", "gitlab.com", "acme/shop"), t as never);
    const input = { headSha: "h7", event: "comment" as const, body: summary, comments: [{ path: "a.ts", line: 1, body: one }, { path: "a.ts", line: 2, body: two }], fallbackHeading: "Outside the diff" };
    const r = await gl.postReview(pr, input);
    expect(r).toMatchObject({ inline: 2, movedToBody: 0 });
    expect(drafted).toEqual([two]);
    expect(posted).toEqual([summary]);
  });

  test("GitLab: a retry clears our old drafts, keeps yours, and never publishes yours with ours", async () => {
    const p = "/projects/acme%2Fshop/merge_requests/7";
    const pr = await gitlab().host.getPullRequest(7);
    let nextId = 50;
    const calls: { method: string; path: string }[] = [];
    const t = {
      async request(method: string, path: string) {
        calls.push({ method, path });
        if (method === "GET" && path === `/projects/acme%2Fshop/merge_requests/7/draft_notes`)
          return { status: 200, headers: new Headers(), data: [{ id: 11, note: "old finding\n<!-- crewreview:kind=finding;v=0.10.0 -->" }, { id: 12, note: "my own pending comment" }] };
        if (method === "POST" && path === `${p}/draft_notes`) return { status: 200, headers: new Headers(), data: { id: nextId++ } };
        return { status: 200, headers: new Headers(), data: {} };
      },
    };
    const gl = createHost(repoRef("gitlab", "gitlab.com", "acme/shop"), t as never);
    const r = await gl.postReview(pr, { headSha: "h7", event: "comment", body: "Summary", comments: [{ path: "a.ts", line: 1, body: "new" }], fallbackHeading: "Outside the diff" });
    expect(r.inline).toBe(1);
    expect(calls.some((c) => c.method === "DELETE" && c.path === `${p}/draft_notes/11`)).toBe(true);
    expect(calls.some((c) => c.path === `${p}/draft_notes/12` || c.path.endsWith("/bulk_publish"))).toBe(false);
    expect(calls.some((c) => c.method === "PUT" && c.path === `${p}/draft_notes/50/publish`)).toBe(true);
  });

  test("GitLab: a draft it saves without a diff line is taken back before publishing, into the summary", async () => {
    const p = "/projects/acme%2Fshop/merge_requests/7";
    const pr = await gitlab().host.getPullRequest(7);
    let nextId = 90;
    const posted: string[] = [];
    const calls: { method: string; path: string }[] = [];
    const t = {
      async request(method: string, path: string, o?: { body?: any }) {
        calls.push({ method, path });
        const ok = (data: unknown) => ({ status: 200, headers: new Headers(), data });
        if (method === "GET" && path === `${p}/draft_notes`) return ok([]);
        if (method === "POST" && path === `${p}/draft_notes`) {
          const id = nextId++;
          return ok({ id, line_code: o?.body?.position?.new_line === 30 ? null : `abc_${id}` });
        }
        if (method === "POST" && path === `${p}/notes`) posted.push(o?.body?.body);
        return ok({});
      },
    };
    const gl = createHost(repoRef("gitlab", "gitlab.com", "acme/shop"), t as never);
    const r = await gl.postReview(pr, { headSha: "h7", event: "comment", body: "Summary", comments: [{ path: "a.ts", line: 1, body: "placed" }, { path: "a.ts", line: 30, body: "nowhere" }], fallbackHeading: "Outside the diff" });
    expect(r).toMatchObject({ inline: 1, movedToBody: 1 });
    expect(calls.some((c) => c.method === "DELETE" && c.path === `${p}/draft_notes/91`)).toBe(true);
    expect(calls.some((c) => c.path.endsWith("/bulk_publish"))).toBe(true);
    expect(posted[0]).toContain("`a.ts:30`");
  });

  test("GitLab: when publishing the batch fails, our drafts go one by one; one GitLab won't take goes to the summary", async () => {
    const p = "/projects/acme%2Fshop/merge_requests/7";
    const pr = await gitlab().host.getPullRequest(7);
    let nextId = 70;
    let lists = 0;
    const posted: string[] = [];
    const calls: { method: string; path: string }[] = [];
    const t = {
      async request(method: string, path: string, o?: { body?: any }) {
        calls.push({ method, path });
        const ok = (data: unknown) => ({ status: 200, headers: new Headers(), data });
        if (method === "GET" && path === `${p}/draft_notes`) return ok(lists++ === 0 ? [] : [{ id: 70 }, { id: 71 }]);
        if (method === "POST" && path === `${p}/draft_notes`) return ok({ id: nextId++ });
        if (path.endsWith("/bulk_publish")) throw new HostError("server", 500, `POST ${path}: 500 Internal Server Error`);
        if (method === "PUT" && path === `${p}/draft_notes/71/publish`) throw new HostError("server", 500, "500");
        if (method === "POST" && path === `${p}/notes`) posted.push(o?.body?.body);
        return ok({});
      },
    };
    const gl = createHost(repoRef("gitlab", "gitlab.com", "acme/shop"), t as never);
    const r = await gl.postReview(pr, { headSha: "h7", event: "comment", body: "Summary", comments: [{ path: "a.ts", line: 1, body: "fine" }, { path: "b.ts", line: 4, body: "stubborn" }], fallbackHeading: "Outside the diff" });
    expect(r).toMatchObject({ inline: 1, movedToBody: 1 });
    expect(calls.some((c) => c.method === "DELETE" && c.path === `${p}/draft_notes/71`)).toBe(true);
    expect(posted[0]).toContain("`b.ts:4`");
  });
});

describe("auto-merge", () => {
  const pr7 = { number: 7, title: "", body: "", author: "quost", authorIsBot: false, draft: false, state: "open" as const, headSha: "h7", headRef: "search", baseRef: "main", labels: [], updatedAt: "", url: "", fromFork: false };

  test("GitHub reads it, turns it on at the head it was given, and off", async () => {
    const s = github({ "GET /repos/acme/shop/pulls/7": { number: 7, node_id: "PR_7", user: { login: "quost" }, state: "open", head: { sha: "h7", ref: "search" }, base: { ref: "main" }, labels: [], auto_merge: { merge_method: "squash" } } });
    const pr = await s.host.getPullRequest(7);
    expect(pr).toMatchObject({ autoMerge: true, nodeId: "PR_7" });
    expect(await s.host.setAutoMerge!(pr, "squash")).toBe("enabled");
    const on = s.calls.filter((c) => c.path.endsWith("/graphql")).at(-1)!.body as { query: string; variables: Record<string, unknown> };
    expect(on.query).toContain("enablePullRequestAutoMerge");
    expect(on.variables).toEqual({ id: "PR_7", m: "SQUASH", sha: "h7" });
    expect(await s.host.setAutoMerge!(pr, "off")).toBe("disabled");
    expect((s.calls.at(-1)!.body as { query: string }).query).toContain("disablePullRequestAutoMerge");
  });

  test("GitHub merges right away when nothing is left to wait for, only once every check is through", async () => {
    const s = github({
      "POST https://api.github.com/graphql": { errors: [{ message: "Pull request Pull request is in clean status" }] },
      "PUT /repos/acme/shop/pulls/7/merge": { merged: true },
    });
    expect(await s.host.setAutoMerge!({ ...pr7, nodeId: "PR_7" }, "rebase")).toBe("waiting");
    expect(s.calls.some((c) => c.method === "PUT")).toBe(false);
    expect(await s.host.setAutoMerge!({ ...pr7, nodeId: "PR_7" }, "rebase", { mergeNow: true })).toBe("merged");
    expect(s.calls.at(-1)).toMatchObject({ method: "PUT", body: { merge_method: "rebase", sha: "h7" } });
  });

  test("GitHub passes on any other refusal, such as auto-merge not allowed in the repository", async () => {
    const s = github({ "POST https://api.github.com/graphql": { errors: [{ message: "Auto merge is not allowed for this repository" }] } });
    await expect(s.host.setAutoMerge!({ ...pr7, nodeId: "PR_7" }, "squash")).rejects.toThrow(/not allowed/);
  });

  test("GitLab merges when the pipeline succeeds, squashing when asked, and cancels", async () => {
    const p = "/projects/acme%2Fshop/merge_requests/7";
    const s = gitlab({ [`PUT ${p}/merge`]: { state: "opened", merge_when_pipeline_succeeds: true }, [`POST ${p}/cancel_merge_when_pipeline_succeeds`]: {} });
    expect(await s.host.setAutoMerge!(pr7, "squash")).toBe("enabled");
    expect(s.calls.at(-1)).toMatchObject({ method: "PUT", path: `${p}/merge`, body: { sha: "h7", squash: true, merge_when_pipeline_succeeds: true } });
    expect(await s.host.setAutoMerge!(pr7, "off")).toBe("disabled");
    const done = gitlab({ [`PUT ${p}/merge`]: { state: "merged" } });
    expect(await done.host.setAutoMerge!(pr7, "merge")).toBe("merged");
  });
});

describe("changing the title", () => {
  const pr7 = { number: 7, title: "Add search", body: "", author: "quost", authorIsBot: false, draft: false, state: "open" as const, headSha: "h7", headRef: "search", baseRef: "main", labels: [], updatedAt: "", url: "", fromFork: false };
  test("GitHub patches the pull request with the new title", async () => {
    const s = github({ "PATCH /repos/acme/shop/pulls/7": { number: 7 } });
    await s.host.updateTitle!(pr7, "feat(search): add search");
    expect(s.calls.at(-1)).toMatchObject({ method: "PATCH", path: "/repos/acme/shop/pulls/7", body: { title: "feat(search): add search" } });
  });

  test("GitLab puts the new title on the merge request", async () => {
    const p = "/projects/acme%2Fshop/merge_requests/7";
    const s = gitlab({ [`PUT ${p}`]: { iid: 7 } });
    await s.host.updateTitle!(pr7, "feat(search): add search");
    expect(s.calls.at(-1)).toMatchObject({ method: "PUT", path: p, body: { title: "feat(search): add search" } });
  });
});

/** Wrap a fixture transport so matching calls fail once with an HTTP status (recorded calls stay the same). */
function failOnce<T extends ReturnType<typeof fixtureTransport>>(
  t: T,
  match: (method: string, path: string, options?: RequestOptions) => boolean,
  status: number,
): T {
  const real = t.request.bind(t);
  let failed = false;
  t.request = async (method, path, options) => {
    if (!failed && match(method, path, options)) {
      failed = true;
      throw new HostError("invalid", status, `${method} ${path}: ${status}`);
    }
    return real(method, path, options);
  };
  return t;
}

describe("the identity commits carry for the signed-in account", () => {
  const gh = (user: Record<string, unknown>, host = "github.com") =>
    createHost(repoRef("github", host, "acme/shop"), fixtureTransport({ "GET /user": user }));
  const gl = (user: Record<string, unknown>) => createHost(repoRef("gitlab", "gitlab.com", "acme/shop"), fixtureTransport({ "GET /user": user }));

  test("GitHub: the profile's name and email", async () => {
    expect(await gh({ id: 7, login: "quost", name: "Quost Dev", email: "q@example.com" }).commitIdentity!()).toEqual({ name: "Quost Dev", email: "q@example.com" });
  });

  test("GitHub Enterprise on a custom port: the no-reply address has no port", async () => {
    expect(await gh({ id: 7, login: "quost", name: "Q", email: null }, "ghe.acme.io:8443").commitIdentity!()).toEqual({ name: "Q", email: "7+quost@users.noreply.ghe.acme.io" });
  });

  test("GitHub: no public email means the no-reply address; no name means the login", async () => {
    expect(await gh({ id: 7, login: "quost", name: null, email: null }).commitIdentity!()).toEqual({ name: "quost", email: "7+quost@users.noreply.github.com" });
    expect(await gh({ id: 7, login: "quost", name: "Q", email: null }, "git.acme.io").commitIdentity!()).toEqual({ name: "Q", email: "7+quost@users.noreply.git.acme.io" });
  });

  test("GitHub: an answer with no login gives nothing", async () => {
    expect(await gh({}).commitIdentity!()).toBeUndefined();
  });

  test("GitLab: the commit email wins over the public one, then the account's own", async () => {
    expect(await gl({ username: "quost", name: "Quost Dev", commit_email: "c@example.com", public_email: "p@example.com", email: "e@example.com" }).commitIdentity!()).toEqual({ name: "Quost Dev", email: "c@example.com" });
    expect(await gl({ username: "quost", name: "Quost Dev", commit_email: null, public_email: "p@example.com", email: "e@example.com" }).commitIdentity!()).toEqual({ name: "Quost Dev", email: "p@example.com" });
    expect(await gl({ username: "quost", name: null, email: "e@example.com" }).commitIdentity!()).toEqual({ name: "quost", email: "e@example.com" });
  });

  test("GitLab: no email at all gives nothing", async () => {
    expect(await gl({ username: "quost", name: "Quost Dev" }).commitIdentity!()).toBeUndefined();
  });
});

describe("rate limit hints", () => {
  const limited = (headers: Record<string, string>) =>
    httpTransport({ baseUrl: "https://h.test", auth: () => ({}), token: "t", fetch: (async () => new Response("{}", { status: 429, headers })) as unknown as typeof fetch });
  const caught = async (headers: Record<string, string>) => {
    try {
      await limited(headers).request("GET", "/x");
    } catch (e) {
      return e as HostError;
    }
    throw new Error("should have thrown");
  };

  test("Retry-After (seconds) gives retryAt; it wins over the reset header", async () => {
    const before = Date.now();
    const e = await caught({ "retry-after": "90", "x-ratelimit-reset": "1" });
    expect(e.kind).toBe("rate-limit");
    expect(e.retryAt).toBeGreaterThanOrEqual(before + 90_000);
    expect(e.retryAt).toBeLessThan(before + 95_000);
  });

  test("without it, the reset time is used", async () => {
    expect((await caught({ "x-ratelimit-reset": "2000000000" })).retryAt).toBe(2_000_000_000_000);
  });
});

describe("required signatures", () => {
  const ghRepo = repoRef("github", "github.com", "acme/shop");
  const glRepo = repoRef("gitlab", "gitlab.com", "acme/shop");
  const denied = { status: 403, data: { message: "Forbidden" } };
  const missing = { status: 404, data: { message: "Not Found" } };

  test("GitHub: a required_signatures rule on the branch", async () => {
    const t = fixtureTransport({ "GET /repos/acme/shop/rules/branches/develop": [{ type: "required_linear_history" }, { type: "required_signatures" }] });
    expect(await createHost(ghRepo, t).requiresSignedCommits!("develop")).toBe(true);
  });

  test("GitHub: rules without it, and no classic protection, mean no", async () => {
    const t = fixtureTransport({ "GET /repos/acme/shop/rules/branches/develop": [{ type: "required_linear_history" }], "GET /repos/acme/shop/branches/develop/protection/required_signatures": missing });
    expect(await createHost(ghRepo, t).requiresSignedCommits!("develop")).toBe(false);
  });

  test("GitHub: classic branch protection counts too, and a branch with a slash is encoded", async () => {
    const t = fixtureTransport({ "GET /repos/acme/shop/rules/branches/release%2F1": [], "GET /repos/acme/shop/branches/release%2F1/protection/required_signatures": { enabled: true } });
    expect(await createHost(ghRepo, t).requiresSignedCommits!("release/1")).toBe(true);
  });

  test("GitHub: what the account may not read is no, not an error", async () => {
    const t = fixtureTransport({ "GET /repos/acme/shop/rules/branches/develop": denied, "GET /repos/acme/shop/branches/develop/protection/required_signatures": denied });
    expect(await createHost(ghRepo, t).requiresSignedCommits!("develop")).toBe(false);
    const gone = fixtureTransport({ "GET /repos/acme/shop/rules/branches/develop": missing, "GET /repos/acme/shop/branches/develop/protection/required_signatures": { enabled: false } });
    expect(await createHost(ghRepo, gone).requiresSignedCommits!("develop")).toBe(false);
  });

  test("GitHub: a server error is an error, not a no", async () => {
    const t = fixtureTransport({ "GET /repos/acme/shop/rules/branches/develop": { status: 500, data: {} } });
    await expect(createHost(ghRepo, t).requiresSignedCommits!("develop")).rejects.toBeInstanceOf(HostError);
  });

  test("GitHub: the answer is kept per branch, so a second ask makes no call", async () => {
    const t = fixtureTransport({ "GET /repos/acme/shop/rules/branches/develop": [{ type: "required_signatures" }], "GET /repos/acme/shop/rules/branches/main": [] , "GET /repos/acme/shop/branches/main/protection/required_signatures": missing });
    const h = createHost(ghRepo, t);
    expect(await h.requiresSignedCommits!("develop")).toBe(true);
    expect(await h.requiresSignedCommits!("develop")).toBe(true);
    expect(t.calls).toHaveLength(1);
    expect(await h.requiresSignedCommits!("main")).toBe(false);
  });

  test("GitLab: the project's push rule", async () => {
    const p = "/projects/acme%2Fshop/push_rule";
    expect(await createHost(glRepo, fixtureTransport({ [`GET ${p}`]: { reject_unsigned_commits: true } })).requiresSignedCommits!("main")).toBe(true);
    expect(await createHost(glRepo, fixtureTransport({ [`GET ${p}`]: { reject_unsigned_commits: false } })).requiresSignedCommits!("main")).toBe(false);
    expect(await createHost(glRepo, fixtureTransport({ [`GET ${p}`]: missing })).requiresSignedCommits!("main")).toBe(false);
    expect(await createHost(glRepo, fixtureTransport({ [`GET ${p}`]: denied })).requiresSignedCommits!("main")).toBe(false);
  });

  test("the memory forgets after its time", async () => {
    let now = 0;
    const cache = new TtlCache<number>(1000, () => now);
    let calls = 0;
    const load = async () => ++calls;
    expect(await cache.get("k", load)).toBe(1);
    now = 999;
    expect(await cache.get("k", load)).toBe(1);
    now = 1000;
    expect(await cache.get("k", load)).toBe(2);
  });
});

describe("a host that asks to slow down", () => {
  const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  let n = 0;
  /** A transport with its own account, a fake clock, and sleeps that move it. */
  const rig = (responses: Response[]) => {
    const clock = { t: 1_000_000, slept: [] as number[] };
    const calls: string[] = [];
    const t = httpTransport({
      baseUrl: "https://api.test",
      token: `tok-${n++}`,
      auth: (tk) => ({ authorization: `Bearer ${tk}` }),
      now: () => clock.t,
      sleep: async (ms) => {
        clock.slept.push(ms);
        clock.t += ms;
      },
      fetch: (async (url: string, init: RequestInit) => {
        calls.push(`${init.method} ${new URL(url).pathname}`);
        return responses.shift() ?? json(200, {});
      }) as unknown as typeof fetch,
    });
    return { t, clock, calls };
  };
  const abuse = () => json(422, { message: "Validation Failed", errors: [{ resource: "PullRequestReview", code: "abuse", field: "base" }] });

  test("a 422 with code abuse is a rate limit, not an invalid request, and the hourly reset isn't used", async () => {
    const { t } = rig([new Response(JSON.stringify({ message: "Validation Failed", errors: [{ code: "abuse" }] }), { status: 422, headers: { "x-ratelimit-reset": "2000000000" } })]);
    const e = (await t.request("POST", "/x/replies", { body: { body: "hi" } }).catch((x) => x)) as HostError;
    expect(e.kind).toBe("rate-limit");
    expect(e.message).toContain("abuse");
    expect(e.retryAt).not.toBe(2_000_000_000_000);
  });

  test("a 403 with a secondary rate limit message is a rate limit, not an auth error", async () => {
    const { t } = rig([json(403, { message: "You have exceeded a secondary rate limit. Please wait a few minutes." })]);
    expect(((await t.request("PATCH", "/x", { body: {} }).catch((x) => x)) as HostError).kind).toBe("rate-limit");
  });

  test("an ordinary 422 stays invalid", async () => {
    const { t } = rig([json(422, { message: "Validation Failed", errors: [{ code: "missing_field" }] })]);
    expect(((await t.request("POST", "/x", { body: {} }).catch((x) => x)) as HostError).kind).toBe("invalid");
  });

  test("writes go one at a time, a second apart; reads aren't held", async () => {
    const { t, clock, calls } = rig([]);
    await Promise.all([t.request("POST", "/a", { body: {} }), t.request("POST", "/b", { body: {} }), t.request("PATCH", "/c", { body: {} })]);
    expect(calls).toEqual(["POST /a", "POST /b", "PATCH /c"]);
    expect(clock.slept).toEqual([1000, 1000]);
    clock.slept.length = 0;
    await t.request("GET", "/r");
    await t.request("GET", "/r");
    expect(clock.slept).toEqual([]);
  });

  test("a GraphQL mutation is a write; a GraphQL query isn't", async () => {
    const { t, clock } = rig([]);
    await t.request("POST", "/graphql", { body: { query: "query { viewer { login } }" } });
    await t.request("POST", "/graphql", { body: { query: "query { viewer { login } }" } });
    expect(clock.slept).toEqual([]);
    await t.request("POST", "/graphql", { body: { query: "mutation { x }" } });
    await t.request("POST", "/graphql", { body: { query: "mutation { y }" } });
    expect(clock.slept).toEqual([1000]);
  });

  test("after the flag every write of the account waits without touching the network, reads still go", async () => {
    const { t, clock, calls } = rig([abuse()]);
    const first = (await t.request("POST", "/a", { body: {} }).catch((x) => x)) as HostError;
    expect(first.kind).toBe("rate-limit");
    expect(first.retryAt).toBe(clock.t + 60_000 - 0);
    const sent = calls.length;
    const second = (await t.request("POST", "/b", { body: {} }).catch((x) => x)) as HostError;
    expect(second.kind).toBe("rate-limit");
    expect(second.retryAt).toBe(first.retryAt);
    expect(calls.length).toBe(sent);
    await t.request("GET", "/r");
    expect(calls.length).toBe(sent + 1);
  });

  test("the pause ends, and a second flag doubles it", async () => {
    const { t, clock } = rig([abuse(), abuse()]);
    await t.request("POST", "/a", { body: {} }).catch(() => {});
    clock.t += 60_001;
    const again = (await t.request("POST", "/a", { body: {} }).catch((x) => x)) as HostError;
    expect(again.retryAt! - clock.t).toBeGreaterThan(110_000);
    expect(again.retryAt! - clock.t).toBeLessThanOrEqual(120_000);
    clock.t += 130_000;
    await expect(t.request("POST", "/a", { body: {} })).resolves.toBeDefined();
  });

  test("Retry-After sets the pause", async () => {
    const { t, clock } = rig([json(429, { message: "slow" }, { "retry-after": "7" })]);
    const e = (await t.request("POST", "/a", { body: {} }).catch((x) => x)) as HostError;
    expect(e.retryAt).toBe(clock.t + 7000);
  });
});
