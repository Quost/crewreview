import type { Translator } from "@crewreview/i18n";
import type { PullItem } from "./api.ts";

export type ChipTone = "neutral" | "ok" | "warn" | "bad" | "live";

/** One badge of the status strip. The icon repeats what the colour says, so the text and shape carry it alone. */
export interface StatusChip {
  id: string;
  tone: ChipTone;
  icon: string;
  text: string;
  /** The detail: everyone's name, every failing job, why. Shown as a tooltip and also read out as text. */
  title?: string;
  /** What it says comes from an earlier read: the last try to refresh it failed. */
  old?: boolean;
}

/** At most `max` names, then how many more. */
export function shortList(names: readonly string[], max = 2): string {
  return names.length <= max ? names.join(", ") : `${names.slice(0, max).join(", ")} +${names.length - max}`;
}

/** The chips of one pull request's status, in reading order: review, who's asked, CI, threads, auto-merge. */
export function statusChips(t: Translator, p: Pick<PullItem, "draft" | "status" | "autoMerge">): StatusChip[] {
  const s = p.status;
  const out: StatusChip[] = [];
  if (s.loading) return [{ id: "loading", tone: "neutral", icon: "…", text: t.t("web.pulls.status.loading") }];
  const r = s.review;
  if (r) {
    if (r.state === "changes-requested") {
      out.push({ id: "review", tone: "bad", icon: "✕", text: t.t("web.pulls.status.changes", { who: shortList(r.changesBy) }), title: t.t("web.pulls.status.changesHint", { people: r.changesBy.join(", ") }) });
    } else if (r.state === "approved") {
      out.push({ id: "review", tone: "ok", icon: "✓", text: t.t("web.pulls.status.approved", { who: shortList(r.approvedBy) }), title: t.t("web.pulls.status.approvedHint", { people: r.approvedBy.join(", ") }) });
    } else if (r.staleBy.length > 0) {
      out.push({ id: "review", tone: "warn", icon: "!", text: t.t("web.pulls.status.stale"), title: t.t("web.pulls.status.staleHint", { people: r.staleBy.join(", ") }) });
    } else if (!p.draft) {
      out.push({ id: "review", tone: "neutral", icon: "○", text: t.t("web.pulls.status.waiting") });
    }
    const asked = [...r.requested, ...r.teams.map((name) => t.t("web.pulls.status.team", { name }))];
    if (asked.length > 0) out.push({ id: "requested", tone: "neutral", icon: "◔", text: t.t("web.pulls.status.requested", { who: shortList(asked) }), title: t.t("web.pulls.status.requestedHint", { people: asked.join(", ") }) });
  }
  const ci = s.ci;
  if (ci) {
    const jobs = ci.failing.length > 0 ? shortList(ci.failing) : undefined;
    const chip: Record<string, StatusChip | undefined> = {
      green: { id: "ci", tone: "ok", icon: "✓", text: t.t("web.pulls.status.ci.green") },
      "green-with-warnings": { id: "ci", tone: "warn", icon: "!", text: t.t("web.pulls.status.ci.warnings"), title: t.t("web.pulls.status.ci.warningsHint") },
      running: { id: "ci", tone: "live", icon: "↻", text: t.t("web.pulls.status.ci.running") },
      red: { id: "ci", tone: "bad", icon: "✕", text: jobs ? t.t("web.pulls.status.ci.redJobs", { jobs }) : t.t("web.pulls.status.ci.red"), title: ci.failing.length > 0 ? t.t("web.pulls.status.ci.redHint", { jobs: ci.failing.join(", ") }) : undefined },
      none: { id: "ci", tone: "neutral", icon: "–", text: t.t("web.pulls.status.ci.none") },
    };
    const c = chip[ci.state];
    if (c) out.push(c);
  }
  if (s.openThreads) out.push({ id: "threads", tone: "warn", icon: "💬", text: t.tp("web.pulls.status.threads", s.openThreads), title: t.t("web.pulls.status.threadsHint") });
  if (p.autoMerge.on) {
    out.push(
      p.autoMerge.byCrew
        ? { id: "auto-merge", tone: "ok", icon: "⇢", text: t.t("web.pulls.status.autoMergeCrew"), title: t.t("web.pulls.status.autoMergeCrewHint") }
        : { id: "auto-merge", tone: "ok", icon: "⇢", text: t.t("web.pulls.status.autoMerge"), title: t.t("web.pulls.status.autoMergeHint") },
    );
  }
  const part: Record<string, "review" | "openThreads" | "ci"> = { review: "review", requested: "review", ci: "ci", threads: "openThreads" };
  for (const c of out) if (part[c.id] && s.stale?.includes(part[c.id]!)) c.old = true;
  if (s.failed && out.length === 0) out.push({ id: "failed", tone: "warn", icon: "!", text: t.t("web.pulls.status.failed"), title: t.t("web.pulls.status.failedHint") });
  return out;
}
