import type { Preview } from "../api.ts";
import { useT } from "../i18n.ts";
import { Link } from "../router.tsx";
import { ExternalLink } from "./external-link.tsx";

/** What linking a repository or organization would do: the pull requests the crew would review now, and what it skips. */
export function PreviewBox({ value }: { value: Preview | "loading" | { failed: string } }) {
  const t = useT();
  if (value === "loading") return <p className="notice">{t.t("web.loading")}</p>;
  if ("failed" in value) return <p className="notice warn">{value.failed}</p>;
  const p = value;
  const skipped = Object.entries(p.skipped).map(([reason, n]) => `${t.t(`skip.${reason}` as never)} (${n})`);
  return (
    <div className="notice preview">
      <strong>{t.t("preview.title", { link: p.link, prs: p.pullRequests, repos: p.repos })}</strong>
      {p.totalRepos !== undefined && <p>{t.t("preview.inOrg", { total: p.totalRepos, open: p.repos })}</p>}
      {p.org && p.repoNames.length > 0 && <p className="muted small">{t.t("preview.names", { list: p.repoNames.slice(0, 12).join(", ") + (p.repoNames.length > 12 ? "…" : "") })}</p>}
      <p>{p.wouldReview.length ? t.t("preview.would", { count: p.wouldReview.length, perCycle: p.perCycle, runs: p.agentRuns }) : t.t("preview.none")}</p>
      {p.wouldReview.length > 0 && (
        <ul className="small">
          {p.wouldReview.slice(0, 10).map((w) => (
            <li key={w.url}>
              <ExternalLink href={w.url} className="mono">
                {w.repo}#{w.number}
              </ExternalLink>{" "}
              <span className="muted">{w.title}</span>
            </li>
          ))}
        </ul>
      )}
      {skipped.length > 0 && <p className="muted small">{t.t("preview.skipped", { list: skipped.join(", ") })}</p>}
      {p.ownOpen > 0 && <p className="muted small">{t.t("preview.own", { count: p.ownOpen })}</p>}
      {(p.skipped.own ?? 0) > 0 && p.wouldReview.length === 0 && (
        <p className="small">
          {t.t("web.preview.solo")} <Link to={{ page: "account" }}>{t.t("web.account.setupLink")}</Link>
        </p>
      )}
      {p.budget && <p className="muted small">{t.t("preview.budget", { used: p.budget.used, limit: p.budget.limit })}</p>}
      {p.errors.map((e) => (
        <p key={e.repo} className="bad-text small">
          {t.t("preview.error", { repo: e.repo, error: e.error === "no-token" ? t.t("web.log.noToken") : e.error })}
        </p>
      ))}
      <p className="muted small">{t.t("preview.note")}</p>
    </div>
  );
}
