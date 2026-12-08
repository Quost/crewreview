import { KNOWN_VERDICTS, splitMinutes, type Stats } from "@crewreview/core/stats";
import { useEffect, useState } from "react";
import { api, type Repo } from "../api.ts";
import { useT } from "../i18n.ts";
import { Card, Empty, Segmented, SectionHead, StatCard } from "../ui.tsx";

type Period = "1" | "7" | "30" | "all";

export function StatsPage({ version }: { version: number }) {
  const t = useT();
  const [period, setPeriod] = useState<Period>("7");
  const [repo, setRepo] = useState("");
  const [repos, setRepos] = useState<Repo[]>([]);
  const [stats, setStats] = useState<Stats | undefined>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    api.get<Repo[]>("/api/repos").then(setRepos, () => {});
  }, [version]);
  useEffect(() => {
    let current = true;
    api.get<Stats>(`/api/stats?days=${period}${repo ? `&repo=${encodeURIComponent(repo)}` : ""}`).then(
      (s) => current && (setStats(s), setFailed(false)),
      () => current && setFailed(true),
    );
    return () => {
      current = false;
    };
  }, [period, repo, version]);

  const n = (v: number) => v.toLocaleString(t.locale);
  const time = (minutes: number) => {
    const p = splitMinutes(minutes);
    return p.unit === "minutes" ? t.t("stats.duration.minutes", { m: p.m }) : p.unit === "hours" ? t.t("stats.duration.hours", { h: p.d * 24 + p.h, m: p.m }) : t.t("stats.duration.days", { d: p.d, h: p.h });
  };
  const options: { value: Period; label: string }[] = [
    { value: "1", label: t.t("stats.period.today") },
    { value: "7", label: t.t("stats.period.days", { days: 7 }) },
    { value: "30", label: t.t("stats.period.days", { days: 30 }) },
    { value: "all", label: t.t("stats.period.all") },
  ];
  const s = stats;
  const active = s?.daily.filter((d) => d.reviews + d.replies + d.fixes + d.resolved > 0).length ?? 0;
  const top = Math.max(1, ...(s?.daily.map((d) => d.minutes) ?? []));

  return (
    <>
      <SectionHead
        title={t.t("stats.title")}
        actions={
          <>
            <label className="field-inline">
              <span className="sr">{t.t("stats.repo")}</span>
              <select value={repo} onChange={(e) => setRepo(e.target.value)} aria-label={t.t("stats.repo")}>
                <option value="">{t.t("stats.allRepos")}</option>
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id}
                  </option>
                ))}
              </select>
            </label>
            <Segmented value={period} options={options} onChange={setPeriod} label={t.t("web.stats.period")} />
          </>
        }
      />
      {failed && <p className="notice bad">{t.t("web.stats.failed")}</p>}
      {!s && !failed && <Empty>{t.t("web.loading")}</Empty>}
      {s && (
        <>
          <Card title={t.t("stats.section.time")} actions={<span className="badge-soft warn">{t.t("stats.estimateBadge")}</span>}>
            <p className="stat-big">
              <strong>{t.t("stats.savedTotal", { time: time(s.timeSaved.minutes) })}</strong>
            </p>
            <ul className="formula">
              {s.timeSaved.lines.map((l) => (
                <li key={l.key} className="mono small">
                  {t.t("stats.formulaLine", { count: n(l.count), unit: t.t(`stats.unit.${l.key}` as never), each: l.minutesEach, total: n(l.minutes) })}
                </li>
              ))}
            </ul>
            <p className="muted small">{t.t("stats.formula")}</p>
            <p className="muted small">{t.t("stats.estimateNote")}</p>
          </Card>

          <h2 className="stats-heading">{t.t("stats.section.reviews")}</h2>
          <div className="stat-grid">
            <StatCard label={t.t("stats.prsReviewed")} value={n(s.reviews.prs)} />
            <StatCard label={t.t("stats.reviewsPosted")} value={n(s.reviews.posted)} tone="accent" />
            <StatCard label={t.t("stats.findingsPosted")} value={n(s.reviews.findingsPosted)} />
            <StatCard label={t.t("stats.reviewsFailed")} value={n(s.reviews.failed)} tone={s.reviews.failed ? "bad" : undefined} />
          </div>
          {Object.keys(s.reviews.byVerdict).length > 0 && (
            <p className="muted small">
              {t.t("stats.byVerdict")}:{" "}
              {Object.entries(s.reviews.byVerdict)
                .map(([v, c]) => `${KNOWN_VERDICTS.includes(v) ? t.t(`verdict.${v}` as never) : t.t("stats.verdictOther")} ${n(c)}`)
                .join(" · ")}
            </p>
          )}

          <h2 className="stats-heading">{t.t("stats.section.answers")}</h2>
          <div className="stat-grid">
            <StatCard label={t.t("stats.prsAttended")} value={n(s.attends.prs)} />
            <StatCard label={t.t("stats.answers")} value={n(s.attends.answers)} tone="accent" />
            <StatCard label={t.t("stats.replies")} value={n(s.attends.replies)} />
            <StatCard label={t.t("stats.threadsResolved")} value={n(s.attends.threadsResolved)} tone="ok" />
            <StatCard label={t.t("stats.fixes")} value={n(s.attends.fixes)} />
            <StatCard label={t.t("stats.conflictRounds")} value={n(s.attends.conflictRounds)} />
            <StatCard label={t.t("stats.ciRounds")} value={n(s.attends.ciRounds)} />
            <StatCard label={t.t("stats.leftToYou")} value={n(s.attends.leftToYou)} tone={s.attends.leftToYou ? "warn" : undefined} />
            <StatCard label={t.t("stats.gaveUp")} value={n(s.attends.gaveUp)} tone={s.attends.gaveUp ? "bad" : undefined} />
            <StatCard label={t.t("stats.median")} value={s.response.medianMs === null ? <span className="muted small">{t.t("stats.medianNone")}</span> : time(s.response.medianMs / 60_000)} />
          </div>

          <h2 className="stats-heading">{t.t("stats.section.runs")}</h2>
          <div className="stat-grid">
            <StatCard label={t.t("stats.agentRuns")} value={n(s.runs.reviews + s.runs.attends)} />
            <StatCard label={t.t("stats.runsFailed")} value={n(s.runs.failures)} tone={s.runs.failures ? "bad" : undefined} />
            <StatCard label={t.t("stats.headsSeen")} value={n(s.headsSeen)} />
          </div>
          {Object.keys(s.runs.byHarness).length > 0 && (
            <p className="muted small">
              {t.t("stats.byHarness")}:{" "}
              {Object.entries(s.runs.byHarness)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([name, h]) => t.t("stats.harnessLine", { name, runs: n(h.runs), failed: n(h.failed) }))
                .join(" · ")}
            </p>
          )}

          <Card title={t.t("stats.section.daily")}>
            {active === 0 ? (
              <Empty>{t.t("web.stats.empty")}</Empty>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>{t.t("stats.col.day")}</th>
                      <th className="num">{t.t("stats.col.reviews")}</th>
                      <th className="num">{t.t("stats.col.replies")}</th>
                      <th className="num">{t.t("stats.col.fixes")}</th>
                      <th className="num">{t.t("stats.col.resolved")}</th>
                      <th>{t.t("stats.col.minutes")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[...s.daily].reverse().map((d) => (
                      <tr key={d.day}>
                        <td className="mono nowrap">{d.day}</td>
                        <td className="num">{n(d.reviews)}</td>
                        <td className="num">{n(d.replies)}</td>
                        <td className="num">{n(d.fixes)}</td>
                        <td className="num">{n(d.resolved)}</td>
                        <td className="bar-cell">
                          <span className="bar" role="img" aria-label={t.t("stats.barLabel", { day: d.day, minutes: n(d.minutes) })} style={{ width: `${Math.round((d.minutes / top) * 100)}%` }} />
                          <span className="muted small mono">{n(d.minutes)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
          <p className="muted small">{t.t("stats.autoMergeNote")}</p>
        </>
      )}
    </>
  );
}
