import type { CiState, PullRequest, VerdictEvent } from "@crewreview/core";
import { githubNoreply } from "./noreply.ts";
import { SIGNATURE_RULE_TTL_MS, TtlCache } from "./ttl.ts";
import { HostError, paginate, type HttpResponse, type Transport } from "./transport.ts";
import type { Checks, HostAdapter, Permission, PostResult, RepoRef, Review, Thread } from "./types.ts";

function nextLink(res: HttpResponse): { path: string } | undefined {
  const link = res.headers.get("link");
  const m = link ? /<([^>]+)>;\s*rel="next"/.exec(link) : null;
  return m ? { path: m[1]! } : undefined;
}

/** The account may not read this (or there is nothing there): an answer, not a failure. A rate limit is neither. */
export function unreadable(e: unknown): boolean {
  return e instanceof HostError && (e.status === 404 || (e.status === 403 && e.kind !== "rate-limit"));
}

function mapPull(p: any): PullRequest {
  return {
    number: p.number,
    title: p.title ?? "",
    body: p.body ?? "",
    author: p.user?.login ?? "",
    authorIsBot: p.user?.type === "Bot" || /\[bot\]$/.test(p.user?.login ?? ""),
    draft: Boolean(p.draft),
    state: p.merged_at ? "merged" : p.state === "open" ? "open" : "closed",
    headSha: p.head?.sha ?? "",
    headRef: p.head?.ref ?? "",
    baseRef: p.base?.ref ?? "",
    baseSha: p.base?.sha,
    labels: (p.labels ?? []).map((l: any) => l.name),
    updatedAt: p.updated_at ?? "",
    ...(p.created_at ? { createdAt: p.created_at } : {}),
    url: p.html_url ?? "",
    fromFork: Boolean(p.head?.repo && p.base?.repo && p.head.repo.full_name !== p.base.repo.full_name),
    // Only the single pull request carries these; GitHub may still be working it out (null).
    conflicts: p.mergeable_state === "dirty" || p.mergeable === false ? true : p.mergeable === true ? false : undefined,
    autoMerge: p.auto_merge != null,
    requestedReviewers: (p.requested_reviewers ?? []).map((u: any) => u?.login).filter(Boolean),
    requestedTeams: (p.requested_teams ?? []).map((x: any) => x?.slug ?? x?.name).filter(Boolean),
    ...(p.node_id ? { nodeId: p.node_id } : {}),
  };
}

const THREADS = `query($owner:String!,$name:String!,$number:Int!,$after:String){repository(owner:$owner,name:$name){pullRequest(number:$number){reviewThreads(first:100,after:$after){pageInfo{hasNextPage endCursor}nodes{id isResolved isOutdated path line originalLine comments(first:100){nodes{databaseId body createdAt author{login __typename}}}}}}}}`;

const EVENT: Record<VerdictEvent, string> = { approve: "APPROVE", comment: "COMMENT", request_changes: "REQUEST_CHANGES" };

/** Map check runs and legacy commit statuses to one CI state. */
/**
 * The check suites of GitHub Actions runs a newer run of the same workflow replaced on the same commit. A cancelled run
 * leaves its jobs behind (a summary job that runs `if: always()` fails in seconds), and those aren't the commit's CI.
 */
export function supersededSuites(workflowRuns: any[]): Set<string> {
  const newest = new Map<string, any>();
  for (const w of workflowRuns) {
    const key = String(w.workflow_id ?? w.name);
    const cur = newest.get(key);
    if (!cur || Date.parse(w.created_at) > Date.parse(cur.created_at) || (w.created_at === cur.created_at && Number(w.id) > Number(cur.id))) newest.set(key, w);
  }
  const out = new Set<string>();
  for (const w of workflowRuns) {
    if (w.check_suite_id !== undefined && newest.get(String(w.workflow_id ?? w.name)) !== w) out.add(String(w.check_suite_id));
  }
  return out;
}

export function githubCiState(runs: any[], statuses: any[], superseded: ReadonlySet<string> = new Set()): Checks {
  const failing: Checks["failing"] = [];
  let running = false;
  let any = false;
  for (const r of runs) {
    if (r.check_suite?.id !== undefined && superseded.has(String(r.check_suite.id))) continue;
    any = true;
    if (r.status !== "completed") running = true;
    else if (["failure", "timed_out", "cancelled", "action_required", "startup_failure"].includes(r.conclusion)) {
      // A GitHub Actions check run has the id of its job, whose log can be read.
      failing.push({ name: r.name, url: r.html_url, allowedToFail: false, ...(r.app?.slug === "github-actions" && r.id ? { job: String(r.id) } : {}) });
    }
  }
  for (const s of statuses) {
    any = true;
    if (s.state === "pending") running = true;
    else if (s.state === "failure" || s.state === "error") failing.push({ name: s.context, url: s.target_url, allowedToFail: false });
  }
  const state: CiState = !any ? "none" : failing.length ? "red" : running ? "running" : "green";
  return { state, failing };
}

export function githubHost(repo: RepoRef, t: Transport): HostAdapter {
  const [owner, name] = repo.slug.split("/") as [string, string];
  const base = `/repos/${repo.slug}`;
  const graphqlUrl = repo.apiBase === "https://api.github.com" ? "https://api.github.com/graphql" : repo.apiBase.replace(/\/api\/v3$/, "/api/graphql");
  let me: string | undefined;
  const signatures = new TtlCache<boolean>(SIGNATURE_RULE_TTL_MS);

  const self: HostAdapter = {
    repo,

    requiresSignedCommits(branch) {
      return signatures.get(branch, async () => {
        const path = encodeURIComponent(branch);
        // Rulesets and branch rules: readable with read access. Not being allowed to read, or no such rule, is "no".
        try {
          const rules = (await t.request("GET", `${base}/rules/branches/${path}`)).data;
          if (Array.isArray(rules) && rules.some((r: any) => r?.type === "required_signatures")) return true;
        } catch (e) {
          if (!unreadable(e)) throw e;
        }
        // Classic branch protection; only readable with admin rights.
        try {
          const res = (await t.request("GET", `${base}/branches/${path}/protection/required_signatures`)).data;
          return res?.enabled === true;
        } catch (e) {
          if (unreadable(e)) return false;
          throw e;
        }
      });
    },

    async whoami() {
      me ??= (await t.request("GET", "/user")).data.login as string;
      return me;
    },

    async defaultBranch() {
      return String((await t.request("GET", base)).data.default_branch);
    },

    async commitIdentity() {
      const u = (await t.request("GET", "/user")).data as { id?: number; login?: string; name?: string | null; email?: string | null };
      if (!u?.login) return undefined;
      // Without a public email, GitHub's no-reply address for the account is the one it accepts for commits.
      const email = u.email || (u.id === undefined ? undefined : githubNoreply(repo.host, u.id, u.login));
      return email ? { name: u.name || u.login, email } : undefined;
    },

    async openPullRequest(input) {
      const d = (await t.request("POST", `${base}/pulls`, { body: { title: input.title, head: input.head, base: input.base, body: input.body, draft: input.draft ?? false } })).data;
      return { number: Number(d.number), url: String(d.html_url) };
    },

    async listOpenPullRequests() {
      const list = await paginate<any>(t, `${base}/pulls`, { state: "open", per_page: 100 }, nextLink, 500);
      return list.map(mapPull);
    },

    async getPullRequest(number) {
      return mapPull((await t.request("GET", `${base}/pulls/${number}`)).data);
    },

    async listThreads(number) {
      const threads: Thread[] = [];
      let after: string | null = null;
      for (let page = 0; page < 10; page++) {
        const res = await t.request("POST", graphqlUrl, { body: { query: THREADS, variables: { owner, name, number, after } } });
        if (res.data?.errors?.length) throw new HostError("invalid", 200, res.data.errors[0].message);
        const rt = res.data?.data?.repository?.pullRequest?.reviewThreads;
        if (!rt) break;
        for (const n of rt.nodes) {
          threads.push({
            id: n.id,
            path: n.path ?? undefined,
            line: n.line ?? n.originalLine ?? undefined,
            resolvable: true,
            resolved: Boolean(n.isResolved),
            outdated: Boolean(n.isOutdated),
            comments: n.comments.nodes.map((c: any) => ({
              id: String(c.databaseId),
              author: c.author?.login ?? "ghost",
              authorIsBot: c.author?.__typename === "Bot",
              body: c.body ?? "",
              createdAt: c.createdAt,
            })),
          });
        }
        if (!rt.pageInfo.hasNextPage) break;
        after = rt.pageInfo.endCursor;
      }
      const conversation = await paginate<any>(t, `/repos/${repo.slug}/issues/${number}/comments`, { per_page: 100 }, nextLink, 500);
      for (const c of conversation) {
        threads.push({
          id: `issue-comment-${c.id}`,
          resolvable: false,
          resolved: false,
          outdated: false,
          comments: [{ id: String(c.id), author: c.user?.login ?? "ghost", authorIsBot: c.user?.type === "Bot", body: c.body ?? "", createdAt: c.created_at }],
        });
      }
      return threads;
    },

    async listReviews(number) {
      const list = await paginate<any>(t, `${base}/pulls/${number}/reviews`, { per_page: 100 }, nextLink, 500);
      const states: Record<string, Review["state"]> = { APPROVED: "approved", CHANGES_REQUESTED: "changes_requested", COMMENTED: "commented", DISMISSED: "dismissed", PENDING: "pending" };
      return list.map((r) => ({ id: String(r.id), author: r.user?.login ?? "ghost", authorIsBot: r.user?.type === "Bot", state: states[r.state] ?? "commented", body: r.body ?? "", commitId: r.commit_id, submittedAt: r.submitted_at }));
    },

    async getChecks(pr) {
      const runs = await t.request("GET", `${base}/commits/${pr.headSha}/check-runs`, { query: { per_page: 100 } });
      const status = await t.request("GET", `${base}/commits/${pr.headSha}/status`);
      // Runs a newer one replaced: their leftover failures aren't this commit's CI. Unreadable: nothing is left out.
      let superseded = new Set<string>();
      try {
        const wf = await t.request("GET", `${base}/actions/runs`, { query: { head_sha: pr.headSha, per_page: 100 } });
        superseded = supersededSuites(wf.data?.workflow_runs ?? []);
      } catch (e) {
        if (!(e instanceof HostError)) throw e;
      }
      return githubCiState(runs.data?.check_runs ?? [], status.data?.statuses ?? [], superseded);
    },

    async postReview(pr, input): Promise<PostResult> {
      // GitHub refuses approvals and change requests on your own pull request.
      const mine = pr.author.toLowerCase() === (await self.whoami()).toLowerCase();
      const event: VerdictEvent = mine ? "comment" : input.event;
      const send = (body: string, comments: typeof input.comments) =>
        t.request("POST", `${base}/pulls/${pr.number}/reviews`, {
          body: { commit_id: input.headSha, event: EVENT[event], body, comments: comments.map((c) => ({ path: c.path, line: c.line, side: "RIGHT", body: c.body })) },
        });
      try {
        const res = await send(input.body, input.comments);
        return { url: res.data?.html_url, event, inline: input.comments.length, movedToBody: 0 };
      } catch (e) {
        // A line GitHub won't accept (422) shouldn't lose the review: post everything in the body.
        if (!(e instanceof HostError) || e.status !== 422 || input.comments.length === 0) throw e;
        const moved = input.comments.map((c) => `- \`${c.path}:${c.line}\`\n\n${c.body.replace(/^/gm, "  ")}`).join("\n\n");
        const res = await send(`${input.body}\n\n### ${input.fallbackHeading}\n\n${moved}`, []);
        return { url: res.data?.html_url, event, inline: 0, movedToBody: input.comments.length };
      }
    },

    async comment(pr, body) {
      await t.request("POST", `/repos/${repo.slug}/issues/${pr.number}/comments`, { body: { body } });
    },

    async editComment(_pr, commentId, body) {
      await t.request("PATCH", `/repos/${repo.slug}/issues/comments/${encodeURIComponent(commentId)}`, { body: { body } });
    },

    async updateTitle(pr, title) {
      await t.request("PATCH", `/repos/${repo.slug}/pulls/${pr.number}`, { body: { title } });
    },

    async ciLog(job) {
      const res = await t.request("GET", `${base}/actions/jobs/${job}/logs`).catch(() => undefined);
      return typeof res?.data === "string" ? res.data : undefined;
    },

    async reply(pr, threadId, body) {
      if (threadId.startsWith("issue-comment-")) {
        await t.request("POST", `/repos/${repo.slug}/issues/${pr.number}/comments`, { body: { body } });
        return;
      }
      const threads = await self.listThreads(pr.number);
      const first = threads.find((x) => x.id === threadId)?.comments[0];
      if (!first) throw new HostError("not-found", 404, `thread ${threadId} not found`);
      await t.request("POST", `${base}/pulls/${pr.number}/comments/${first.id}/replies`, { body: { body } });
    },

    async resolve(_pr, threadId) {
      const res = await t.request("POST", graphqlUrl, {
        body: { query: "mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}", variables: { id: threadId } },
      });
      if (res.data?.errors?.length) throw new HostError("invalid", 200, res.data.errors[0].message);
    },

    async permission(user): Promise<Permission> {
      try {
        const p = (await t.request("GET", `${base}/collaborators/${encodeURIComponent(user)}/permission`)).data?.permission;
        return p === "admin" ? "admin" : p === "write" || p === "maintain" ? "write" : p === "read" || p === "triage" ? "read" : "none";
      } catch (e) {
        if (e instanceof HostError && (e.kind === "not-found" || e.kind === "auth")) return "none";
        throw e;
      }
    },

    async requestReReview(pr, users) {
      const me = (await self.whoami()).toLowerCase();
      const reviewers = [...new Set(users.filter((u) => u.toLowerCase() !== me && !/\[bot\]$/.test(u)))];
      if (reviewers.length === 0) return false;
      await t.request("POST", `${base}/pulls/${pr.number}/requested_reviewers`, { body: { reviewers } });
      return true;
    },

    async requestReviewers(pr, users) {
      const reviewers = [...new Set(users.map((u) => u.trim()).filter(Boolean))];
      if (reviewers.length === 0) return false;
      // GitHub adds to the list: people already asked stay.
      await t.request("POST", `${base}/pulls/${pr.number}/requested_reviewers`, { body: { reviewers } });
      return true;
    },

    async setAutoMerge(pr, method, opts = {}) {
      const id = pr.nodeId ?? (await self.getPullRequest(pr.number)).nodeId;
      if (!id) throw new HostError("invalid", 0, `pull request #${pr.number} has no node id`);
      const gql = async (query: string, variables: Record<string, unknown>) => {
        const res = await t.request("POST", graphqlUrl, { body: { query, variables } });
        const err = res.data?.errors?.[0]?.message as string | undefined;
        if (err) throw new HostError("invalid", 200, err);
      };
      if (method === "off") {
        await gql("mutation($id:ID!){disablePullRequestAutoMerge(input:{pullRequestId:$id}){clientMutationId}}", { id });
        return "disabled";
      }
      try {
        await gql("mutation($id:ID!,$m:PullRequestMergeMethod!,$sha:GitObjectID){enablePullRequestAutoMerge(input:{pullRequestId:$id,mergeMethod:$m,expectedHeadOid:$sha}){clientMutationId}}", {
          id,
          m: method.toUpperCase(),
          sha: pr.headSha,
        });
        return "enabled";
      } catch (e) {
        // Auto-merge only waits for something: with nothing required left, GitHub wants a plain merge. That happens
        // only once every check is through, so a merge never outruns a check that is still running.
        if (!(e instanceof HostError && /clean status|unstable status/i.test(e.message))) throw e;
        if (!opts.mergeNow) return "waiting";
        await t.request("PUT", `${base}/pulls/${pr.number}/merge`, { body: { merge_method: method, sha: pr.headSha } });
        return "merged";
      }
    },

    headRefspec(number, local) {
      return `+refs/pull/${number}/head:${local}`;
    },
  };
  return self;
}
