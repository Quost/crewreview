import { autoMergeDecision, type AutoMergeBlock, type AutoMergeMethod, type CiState, type PullRequest } from "@crewreview/core";
import { HostError } from "@crewreview/hosts";
import type { AttendOutcome } from "./attend.ts";
import type { Config } from "./config.ts";
import type { PrTarget } from "./pr.ts";
import type { LinkedRepo } from "./repos.ts";
import type { Store } from "./state.ts";

export type AutoMergeEvent = {
  type: "auto-merge";
  repo: string;
  number: number;
  action: "enabled" | "merged" | "disabled" | "failed";
  method: AutoMergeMethod;
  why?: AutoMergeBlock;
  error?: string;
};

/** The method a repository merges with: its own setting, or the one for every repository. */
export function autoMergeMethod(repo: LinkedRepo, config: Config): AutoMergeMethod {
  return repo.attend.autoMerge ?? config.attend.autoMerge;
}

/**
 * Reasons only a change the host stamps on the pull request (a push, a review, back from draft) can lift. A thread
 * resolved or a base that moved may not touch its update time, so those are always looked at again.
 */
const STILL: ReadonlySet<AutoMergeBlock> = new Set(["not-yours", "draft", "fork", "changes-requested", "no-approval"]);

/** A refusal worth trying again next time: the host or the network hiccuped, or it's still working the PR out. */
function transient(e: unknown): boolean {
  if (!(e instanceof HostError)) return false;
  return e.kind === "network" || e.kind === "server" || e.kind === "rate-limit" || e.status === 409 || /not (yet )?(computed|mergeable yet)|try again/i.test(e.message);
}

/**
 * After the attendant's turn on one of your pull requests: when it's round, let the host merge it once its checks
 * pass; when something reopened since the crew turned that on, or the setting went off, turn it off. The rule is in
 * core; this reads the host and acts. A refusal is said once per head, and that head isn't tried again.
 */
export async function autoMergeStep(
  d: { store: Store; config: Config; now?: () => number },
  x: PrTarget,
  listed: PullRequest,
  o: { me: string; stacked: boolean; outcome: AttendOutcome; handsOff?: boolean },
): Promise<AutoMergeEvent | undefined> {
  const { repo, host } = x;
  const method = autoMergeMethod(repo, d.config);
  if (!host.setAutoMerge) return undefined;
  const byCrew = d.store.autoMergeByCrew(repo.id, listed.number);
  // Turned on by you, or not on and not wanted: nothing for the crew to do.
  if (listed.autoMerge && !byCrew) return undefined;
  if (method === "off" && !(listed.autoMerge && byCrew)) return undefined;
  const attendIdle = o.outcome.kind === "nothing" && !o.outcome.blocked && o.outcome.ciCapped === undefined;
  // Nothing to turn on while the attendant still works, and nothing to turn off that the crew didn't turn on.
  if (!attendIdle && !(listed.autoMerge && byCrew)) return undefined;
  if (d.store.autoMergeFailed(repo.id, listed.number) === listed.headSha) return undefined;
  // Blocked by something only the pull request itself can change, and it hasn't changed since: don't ask again.
  const mark = `${listed.headSha}@${listed.updatedAt}`;
  if (!listed.autoMerge && listed.updatedAt && d.store.autoMergeQuiet(repo.id, listed.number) === mark) return undefined;

  const pr = await host.getPullRequest(listed.number);
  // You turned it off on the host (the head it was turned on at is still the head): leave this head alone. A new
  // head, or a pull request back to draft, may have turned it off on its own: then it's looked at again below.
  if (!pr.autoMerge && byCrew) {
    d.store.setAutoMergeByCrew(repo.id, pr.number, undefined);
    if (byCrew === pr.headSha && !pr.draft) {
      d.store.setAutoMergeFailed(repo.id, pr.number, pr.headSha);
      return undefined;
    }
  }
  const crewOn = !!pr.autoMerge && !!byCrew;
  const [threads, reviews] = await Promise.all([host.listThreads(pr.number), host.listReviews(pr.number)]);
  const now = d.now?.() ?? Date.now();
  const seen = d.store.seenAt(repo.id, pr.number, pr.headSha) ?? d.store.firstSeen(repo.id, pr.number, pr.headSha, now);
  const input = (ci: CiState) => ({
    method,
    me: o.me,
    pr: { draft: pr.draft, fromFork: pr.fromFork, conflicts: pr.conflicts, author: pr.author, headSha: pr.headSha },
    stacked: o.stacked,
    attendIdle,
    threads,
    reviews,
    ci,
    ciSettled: now - seen >= d.config.review.settle,
    enabled: pr.autoMerge === true,
    enabledByCrew: crewOn,
    handsOff: o.handsOff,
  });
  // CI costs requests: asked only when it can change the answer.
  let decision = autoMergeDecision(input("green"));
  let ci: CiState | undefined;
  if (decision.action === "enable" || crewOn) {
    ci = (await host.getChecks(pr)).state;
    decision = autoMergeDecision(input(ci));
  }
  if (decision.action === "none") {
    if (decision.why && STILL.has(decision.why) && listed.updatedAt) d.store.setAutoMergeQuiet(repo.id, pr.number, mark);
    return undefined;
  }
  const base = { type: "auto-merge" as const, repo: repo.id, number: pr.number, method };
  try {
    if (decision.action === "disable") {
      await host.setAutoMerge(pr, "off");
      d.store.setAutoMergeByCrew(repo.id, pr.number, undefined);
      return { ...base, action: "disabled", why: decision.why };
    }
    const mergeNow = ci === "green" || ci === "green-with-warnings" || ci === "none";
    const r = await host.setAutoMerge(pr, decision.method, { mergeNow });
    if (r === "waiting" || r === "disabled") return undefined;
    d.store.setAutoMergeByCrew(repo.id, pr.number, r === "enabled" ? pr.headSha : undefined);
    return { ...base, action: r };
  } catch (e) {
    if (transient(e)) return undefined;
    d.store.setAutoMergeFailed(repo.id, pr.number, pr.headSha);
    return { ...base, action: "failed", error: (e instanceof Error ? e.message : String(e)).slice(0, 300) };
  }
}
