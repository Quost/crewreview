import { shouldRequestSelf, type PullRequest, type RequestMoment } from "@crewreview/core";
import type { Config } from "./config.ts";
import type { LinkedRepo } from "./repos.ts";
import type { PrTarget } from "./pr.ts";
import type { Store } from "./state.ts";

/** The crew's request setting for one repository: its own over the global one. */
export function requestSelfSetting(config: Config, repo: LinkedRepo) {
  return repo.review.requestSelf ?? config.review.requestSelf;
}

/**
 * Add the crew's own account to the pull request's requested reviewers, when review.requestSelf says it's time.
 * The orchestrator does this, never an agent. Once per head: a failure (the account can't be asked on this repository)
 * isn't retried every cycle. Returns whether the host was asked.
 */
export async function requestSelfReview(d: { config: Config; store: Store }, x: PrTarget, pr: PullRequest, moment: RequestMoment): Promise<boolean> {
  const setting = requestSelfSetting(d.config, x.repo);
  if (setting === "off" || !x.host.requestReviewers) return false;
  try {
    // The account that posts the reviews: the repository's review account when it has one, else the crew's own.
    const me = x.poster && !("error" in x.poster) ? await x.poster.whoami() : await x.host.whoami();
    const go = shouldRequestSelf({ setting, moment, me, author: pr.author, requestedReviewers: pr.requestedReviewers ?? [], askedForHead: d.store.selfRequestedAt(x.repo.id, pr.number) === pr.headSha });
    if (!go) return false;
    d.store.setSelfRequestedAt(x.repo.id, pr.number, pr.headSha);
    return await x.host.requestReviewers(pr, [me]);
  } catch {
    // The host may refuse (no access, not a collaborator): the review goes on, only the badge is missing.
    return false;
  }
}
