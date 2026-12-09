import { canReviewNow, reconsiderAt, type CiState, type PullRequest, type SkipReason } from "@crewreview/core";
import { decidePull, decisionInput, startOrder } from "./decide.ts";
import { NoToken, rulesFor } from "./daemon.ts";
import type { PrDeps, PrTarget } from "./pr.ts";
import { expandOrgs, isOrg, type LinkedRepo } from "./repos.ts";

/** What the crew does with one open pull request right now. */
export type QueueState = "reviewing" | "queued" | "reviewed" | "skipped";

export interface QueueItem {
  number: number;
  title: string;
  url: string;
  author: string;
  draft: boolean;
  /** The host says it conflicts with its base; absent when it hasn't worked it out. */
  conflicts?: boolean;
  /** Read from the host, up to a minute ago; absent when nobody needed it yet. */
  ci?: CiState;
  state: QueueState;
  /** Queued: the place in the order reviews start in, over every repository (1 starts first). */
  position?: number;
  /** Skipped: why. */
  reason?: SkipReason;
  /** Skipped while settling or waiting for CI: when the crew looks at it again (epoch ms), if that's known. */
  retryAt?: number;
  /** Reviewed: when, how it ended (the review's status) and where the result is, when known. */
  reviewedAt?: number;
  result?: string;
  resultUrl?: string;
  /** You asked for it to be reviewed now. */
  forced: boolean;
  /** "Review now" can do something for it. */
  canNow: boolean;
  handsOff?: "marked" | "label";
  updatedAt?: number;
}

export interface QueueRepo {
  repo: string;
  repoUrl: string;
  mode: "inbox" | "auto";
  paused: boolean;
  /** The account the crew's rules look for in review requests on this host. */
  me?: string;
  trigger: "all" | "asked";
  askLabel: string;
  error?: string;
  pulls: QueueItem[];
}

export interface ReviewQueueView {
  at: number;
  /** How many reviews start in a cycle, and how many run side by side. */
  perCycle: number;
  parallel: number;
  repos: QueueRepo[];
}

/** The host is asked at most this often about one repository, and about one pull request's CI. */
export const QUEUE_TTL_MS = 60_000;
/** CI reads in one answer, as in the preview. */
export const MAX_CI_CALLS = 20;

interface Facts {
  at: number;
  target?: PrTarget;
  me?: string;
  pulls: PullRequest[];
  error?: string;
}

export interface QueueOptions {
  now?: number;
  connectTo: (repo: LinkedRepo) => Promise<PrTarget | { error: "no-token" }>;
  listOrg: (org: LinkedRepo) => Promise<string[]>;
  /** Whether a review is running on this pull request. */
  reviewing: (repo: string, number: number) => boolean;
}

/**
 * The review queue: for every repository with review on, its open pull requests and what the crew does with each. It
 * asks the same question as the daemon (decidePull) and orders the queue the same way (startOrder). What the host
 * said is kept for a minute so a page that refreshes often doesn't call it each time; what the crew itself knows
 * (running, marked, reviewed) is always read fresh.
 */
export class ReviewQueue {
  private facts = new Map<string, Facts>();
  private orgs = new Map<string, { at: number; repos: LinkedRepo[] }>();
  private ci = new Map<string, { sha: string; at: number; state: CiState }>();
  /** The repositories of the last answer, organizations' included, by id. */
  private known = new Map<string, LinkedRepo>();

  repo(id: string): LinkedRepo | undefined {
    return this.known.get(id);
  }

  /** Forget what the host said (a repository's settings or its pull requests changed). */
  forget(): void {
    this.facts.clear();
    this.orgs.clear();
  }

  private async expand(links: readonly LinkedRepo[], o: QueueOptions, now: number): Promise<{ repos: LinkedRepo[]; errors: QueueRepo[] }> {
    const repos: LinkedRepo[] = links.filter((l) => !isOrg(l));
    const errors: QueueRepo[] = [];
    for (const org of links.filter((l) => isOrg(l) && !l.paused && l.review.mode !== "off")) {
      let hit = this.orgs.get(org.id);
      if (!hit || now - hit.at > QUEUE_TTL_MS) {
        let error: unknown;
        const members = await expandOrgs([org], o.listOrg, (_org, e) => (error = e));
        if (error !== undefined) {
          errors.push({ repo: org.id, repoUrl: org.ref.webUrl, mode: org.review.mode === "auto" ? "auto" : "inbox", paused: false, trigger: "all", askLabel: "", error: error instanceof NoToken ? "no-token" : error instanceof Error ? error.message.split("\n")[0]!.slice(0, 200) : String(error), pulls: [] });
          continue;
        }
        hit = { at: now, repos: members };
        this.orgs.set(org.id, hit);
      }
      // A repository linked on its own wins over its organization's settings.
      repos.push(...hit.repos.filter((m) => !repos.some((r) => r.id === m.id)));
    }
    return { repos, errors };
  }

  private async read(repo: LinkedRepo, o: QueueOptions, now: number): Promise<Facts> {
    const hit = this.facts.get(repo.id);
    if (hit && now - hit.at <= QUEUE_TTL_MS) return hit;
    const target = await o.connectTo(repo);
    let facts: Facts;
    if ("error" in target) facts = { at: now, pulls: [], error: "no-token" };
    else {
      try {
        const me = await target.host.whoami();
        facts = { at: now, target, me, pulls: await target.host.listOpenPullRequests() };
      } catch (e) {
        facts = { at: now, pulls: [], error: e instanceof Error ? e.message.split("\n")[0]!.slice(0, 200) : String(e) };
      }
    }
    this.facts.set(repo.id, facts);
    return facts;
  }

  async view(d: PrDeps, links: readonly LinkedRepo[], o: QueueOptions): Promise<ReviewQueueView> {
    const now = o.now ?? Date.now();
    const { repos: all, errors } = await this.expand(links, o, now);
    this.known = new Map(all.map((r) => [r.id, r]));
    const active = all.filter((r) => r.review.mode !== "off");
    for (const id of [...this.facts.keys()]) if (!this.known.has(id)) this.facts.delete(id);

    let ciCalls = 0;
    const rows: { repo: QueueRepo; due: { item: QueueItem; repo: LinkedRepo; pr: PullRequest; firstSeen: number }[] }[] = await Promise.all(
      active.map(async (repo) => {
        const rules = rulesFor(repo, d.config);
        const view: QueueRepo = { repo: repo.id, repoUrl: repo.ref.webUrl, mode: repo.review.mode === "auto" ? "auto" : "inbox", paused: Boolean(repo.paused), trigger: rules.trigger, askLabel: rules.askLabel, pulls: [] };
        const due: { item: QueueItem; repo: LinkedRepo; pr: PullRequest; firstSeen: number }[] = [];
        // A paused repository isn't looked at by the daemon: nothing is asked of its host either.
        if (repo.paused) return { repo: view, due };
        const facts = await this.read(repo, o, now);
        if (facts.error) return { repo: { ...view, error: facts.error }, due };
        view.me = facts.me;
        for (const pr of facts.pulls) {
          const firstSeen = d.store.seenAt(repo.id, pr.number, pr.headSha) ?? Math.min(now, Date.parse(pr.updatedAt) || now);
          const input = decisionInput(d.store, repo, pr, { me: facts.me!, rules, firstSeenAt: firstSeen, now });
          const key = `${repo.id}#${pr.number}`;
          const known = this.ci.get(key);
          let ci: CiState | undefined = known && known.sha === pr.headSha && now - known.at <= QUEUE_TTL_MS ? known.state : undefined;
          const { decision, ci: read } = await decidePull(input, async () => {
            if (ci !== undefined) return ci;
            if (ciCalls >= MAX_CI_CALLS || !facts.target) return undefined;
            ciCalls++;
            const state = await facts.target.host.getChecks(pr).then((c) => c.state, () => undefined);
            if (state !== undefined) this.ci.set(key, { sha: pr.headSha, at: now, state });
            return state;
          });
          ci = read ?? ci;
          const updated = Date.parse(pr.updatedAt);
          const item: QueueItem = {
            number: pr.number,
            title: pr.title,
            url: pr.url,
            author: pr.author,
            draft: pr.draft,
            ...(pr.conflicts !== undefined ? { conflicts: pr.conflicts } : {}),
            ...(ci ? { ci } : {}),
            state: "skipped",
            forced: input.reviewNow === true,
            canNow: false,
            ...(Number.isFinite(updated) ? { updatedAt: updated } : {}),
          };
          if (o.reviewing(repo.id, pr.number)) {
            item.state = "reviewing";
          } else if (decision.eligible) {
            item.state = "queued";
            item.canNow = !item.forced;
            due.push({ item, repo, pr, firstSeen });
          } else if (decision.reason === "already-reviewed") {
            const row = d.store.lastDone(repo.id, pr.number);
            item.state = "reviewed";
            if (row) Object.assign(item, { reviewedAt: row.updatedAt, result: row.status, ...(row.postedUrl ? { resultUrl: row.postedUrl } : {}) });
          } else {
            item.reason = decision.reason;
            item.canNow = canReviewNow(decision);
            const at = reconsiderAt(decision.reason, input);
            if (at !== undefined) item.retryAt = at;
            if (decision.reason === "hands-off" || decision.reason === "label") item.handsOff = decision.reason === "label" ? "label" : "marked";
          }
          view.pulls.push(item);
        }
        return { repo: view, due };
      }),
    );

    // Positions run over every repository, in the order reviews start in.
    const queue = startOrder(
      rows.flatMap((r) => r.due),
      d.config.schedule.order,
      (x) => ({ repo: x.repo.id, pr: x.pr, firstSeen: x.firstSeen, forced: x.item.forced }),
    );
    queue.forEach((x, i) => (x.item.position = i + 1));
    const rank = { reviewing: 0, queued: 1, skipped: 2, reviewed: 3 } as const;
    for (const r of rows) r.repo.pulls.sort((a, b) => rank[a.state] - rank[b.state] || (a.position ?? 0) - (b.position ?? 0) || b.number - a.number);
    return { at: now, perCycle: d.config.schedule.maxReviewsPerCycle, parallel: d.config.schedule.parallelReviews, repos: [...errors, ...rows.map((r) => r.repo)] };
  }
}
