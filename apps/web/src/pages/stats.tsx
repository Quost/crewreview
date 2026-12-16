import { KNOWN_VERDICTS, shareText, splitMinutes, type DurationExtreme, type DurationSummary, type Stats } from "@crewreview/core/stats";
import type { Repo } from "../api.ts";
import { Card, SectionHead, StatCard } from "../components/card.tsx";
import { Segmented } from "../components/controls.tsx";
import { DailyChart, Histogram, safeHref } from "../components/stats-charts.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";
import { navigate, useRoute } from "../router.tsx";

const PERIODS = ["1", "7", "30", "all"] as const;
type Period = (typeof PERIODS)[number];

export function StatsPage() {
  const t = useT();
  // The period and repository are part of the address (#/stats?days=30&repo=acme/shop), so a reload keeps them.
  const route = useRoute();
  const period: Period = (PERIODS as readonly string[]).includes(route.query.days ?? "") ? (route.query.days as Period) : "7";
  const repo = route.query.repo ?? "";
  const pick = (next: { days?: Period; repo?: string }) => {
    const days = next.days ?? period;
    navigate({ page: "stats", query: { days: days === "7" ? undefined : days, repo: next.repo ?? repo } }, { replace: true });
  };
  const repos = useResource<Repo[]>("/api/repos").data ?? [];
  // While another period or repository loads, the numbers before stay on screen.
  const stats = useResource<Stats>(`/api/stats?days=${period}${repo ? `&repo=${encodeURIComponent(repo)}` : ""}`, null, { keepPrevious: true });

  const n = (v: number) => v.toLocaleString(t.locale);
  const time = (minutes: number) => {
    const p = splitMinutes(minutes);
    return p.unit === "minutes" ? t.t("stats.duration.minutes", { m: p.m }) : p.unit === "hours" ? t.t("stats.duration.hours", { h: p.d * 24 + p.h, m: p.m }) : t.t("stats.duration.days", { d: p.d, h: p.h });
  };
  const dur = (ms: number | null) => (ms === null ? t.t("stats.dur.none") : ms < 60_000 ? t.t("stats.dur.seconds", { s: Math.round(ms / 1000) }) : time(ms / 60_000));
  const bucket = (b: { fromMin: number; toMin: number | null }) =>
    b.toMin === null ? t.t("stats.bucket.gt", { from: b.fromMin }) : b.fromMin === 0 ? t.t("stats.bucket.lt", { to: b.toMin }) : t.t("stats.bucket.range", { from: b.fromMin, to: b.toMin });
  const pr = (e: DurationExtreme | null) => {
    if (!e) return <span className="muted">{t.t("stats.dur.none")}</span>;
    const href = safeHref(e.url);
    const name = `${e.repo}#${e.number}`;
    return (
      <>
        {dur(e.ms)}{" "}
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer" aria-label={t.t("stats.dur.openPr", { repo: e.repo, number: e.number })} className="mono small">
            {name}
          </a>
        ) : (
          <span className="mono small">{name}</span>
        )}
      </>
    );
  };
  const options: { value: Period; label: string }[] = [
    { value: "1", label: t.t("stats.period.today") },
    { value: "7", label: t.t("stats.period.days", { days: 7 }) },
    { value: "30", label: t.t("stats.period.days", { days: 30 }) },
    { value: "all", label: t.t("stats.period.all") },
  ];
  const s = stats.data;
  const active = s?.daily.filter((d) => d.reviews + d.replies + d.fixes + d.resolved + d.reviewRuns + d.answers > 0).length ?? 0;
  const top = Math.max(1, ...(s?.daily.map((d) => d.minutes) ?? []));

  return (
    <>
      <SectionHead
        title={t.t("stats.title")}
        actions={
          <>
            <label className="field-inline">
              <span className="sr">{t.t("stats.repo")}</span>
              <select value={repo} onChange={(e) => pick({ repo: e.target.value })} aria-label={t.t("stats.repo")}>
                <option value="">{t.t("stats.allRepos")}</option>
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id}
                  </option>
                ))}
              </select>
            </label>
            <Segmented value={period} options={options} onChange={(days) => pick({ days })} label={t.t("web.stats.period")} />
          </>
        }
      />
      {stats.error !== undefined && (
        <Card>
          <ErrorState error={stats.error} title={t.t("web.stats.failed")} onRetry={() => void stats.reload()} />
        </Card>
      )}
      {!s && stats.error === undefined && (
        <Card>
          <Skeleton lines={4} />
        </Card>
      )}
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

          <h2 className="stats-heading">{t.t("stats.section.quality")}</h2>
          {s.quality.reviews === 0 ? (
            <Card>
              <Empty>{t.t("stats.quality.empty")}</Empty>
            </Card>
          ) : (
            <>
              <div className="stat-grid">
                <StatCard label={t.t("stats.quality.failedLens")} value={`${n(s.quality.failedLens)} (${shareText(t.locale, s.quality.share.failedLens)})`} tone={s.quality.failedLens ? "warn" : undefined} />
                <StatCard label={t.t("stats.quality.unreadFiles")} value={`${n(s.quality.unreadFiles)} (${shareText(t.locale, s.quality.share.unreadFiles)})`} tone={s.quality.unreadFiles ? "warn" : undefined} />
                <StatCard label={t.t("stats.quality.verifierNotRun")} value={`${n(s.quality.verifierNotRun)} (${shareText(t.locale, s.quality.share.verifierNotRun)})`} />
                <StatCard label={t.t("stats.quality.verifierDropped")} value={n(s.quality.verifierDropped)} />
                <StatCard label={t.t("stats.quality.droppedNoEvidence")} value={n(s.quality.droppedNoEvidence)} />
                <StatCard label={t.t("stats.quality.droppedUnread")} value={n(s.quality.droppedUnread)} />
              </div>
              {(
                [
                  [t.t("stats.quality.perRepo"), t.t("stats.quality.col.repo"), s.quality.byRepo.map((r) => ({ key: r.repo, ...r }))],
                  [t.t("stats.quality.perDay"), t.t("stats.col.day"), [...s.quality.daily].reverse().map((d) => ({ key: d.day, ...d }))],
                ] as const
              ).map(([title, first, rows]) =>
                rows.length === 0 || (title === t.t("stats.quality.perRepo") && repo) ? null : (
                  <Card key={title} title={title}>
                    <div className="table-wrap">
                      <table>
                        <thead>
                          <tr>
                            <th>{first}</th>
                            <th className="num">{t.t("stats.quality.col.reviews")}</th>
                            <th className="num">{t.t("stats.quality.failedLens")}</th>
                            <th className="num">{t.t("stats.quality.unreadFiles")}</th>
                            <th className="num">{t.t("stats.quality.verifierNotRun")}</th>
                            <th className="num">{t.t("stats.quality.verifierDropped")}</th>
                            <th className="num">{t.t("stats.quality.droppedNoEvidence")}</th>
                            <th className="num">{t.t("stats.quality.droppedUnread")}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {rows.map((r) => (
                            <tr key={r.key}>
                              <td className="mono nowrap">{r.key}</td>
                              <td className="num">{n(r.reviews)}</td>
                              <td className="num">{`${n(r.failedLens)} (${shareText(t.locale, r.share.failedLens)})`}</td>
                              <td className="num">{`${n(r.unreadFiles)} (${shareText(t.locale, r.share.unreadFiles)})`}</td>
                              <td className="num">{`${n(r.verifierNotRun)} (${shareText(t.locale, r.share.verifierNotRun)})`}</td>
                              <td className="num">{n(r.verifierDropped)}</td>
                              <td className="num">{n(r.droppedNoEvidence)}</td>
                              <td className="num">{n(r.droppedUnread)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </Card>
                ),
              )}
            </>
          )}
          <p className="muted small">{t.t("stats.quality.note")}</p>

          <h2 className="stats-heading">{t.t("stats.section.durations")}</h2>
          <Card>
            <div className="table-wrap">
              <table className="dur-table">
                <thead>
                  <tr>
                    <th>{t.t("stats.dur.col.metric")}</th>
                    <th className="num">{t.t("stats.dur.col.count")}</th>
                    <th className="num">{t.t("stats.dur.col.avg")}</th>
                    <th className="num">{t.t("stats.dur.col.median")}</th>
                    <th className="num">{t.t("stats.dur.col.p90")}</th>
                    <th>{t.t("stats.dur.col.shortest")}</th>
                    <th>{t.t("stats.dur.col.longest")}</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["stats.dur.review", s.durations.review],
                      ["stats.dur.wait", s.durations.wait],
                      ["stats.dur.lead", s.durations.lead],
                      ["stats.dur.answer", s.durations.answer],
                      ["stats.dur.answerPublished", s.durations.answerPublished],
                    ] as [Parameters<typeof t.t>[0], DurationSummary][]
                  ).map(([key, x]) => (
                    <tr key={key}>
                      <th scope="row">{t.t(key)}</th>
                      <td className="num">{n(x.count)}</td>
                      <td className="num">{dur(x.avgMs)}</td>
                      <td className="num">{dur(x.medianMs)}</td>
                      <td className="num">{dur(x.p90Ms)}</td>
                      <td>{pr(x.min)}</td>
                      <td>{pr(x.max)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="muted small">{t.t("stats.dur.note")}</p>
          </Card>
          {s.durations.agent && (
            <>
              <h2 className="stats-heading">{t.t("stats.section.agentWork")}</h2>
              <div className="stat-grid">
                <StatCard label={t.t("stats.agent.runsPerReview")} value={s.durations.agent.runsPerReview.toLocaleString(t.locale, { maximumFractionDigits: 1 })} />
                <StatCard label={t.t("stats.agent.minutesPerReview")} value={s.durations.agent.minutesPerReview.toLocaleString(t.locale, { maximumFractionDigits: 1 })} />
                {s.durations.agent.costUsd !== null && <StatCard label={t.t("stats.agent.cost")} value={s.durations.agent.costUsd.toLocaleString(t.locale, { style: "currency", currency: "USD" })} />}
                {s.durations.agent.costPerReview !== null && <StatCard label={t.t("stats.agent.costPerReview")} value={s.durations.agent.costPerReview.toLocaleString(t.locale, { style: "currency", currency: "USD" })} />}
              </div>
              <p className="muted small">{t.t("stats.agent.note", { reviews: s.durations.agent.reviews })}</p>
            </>
          )}

          <h2 className="stats-heading">{t.t("stats.section.charts")}</h2>
          {s.durations.review.count + s.durations.answer.count === 0 ? (
            <Card>
              <Empty>{t.t("stats.chart.empty")}</Empty>
            </Card>
          ) : (
            <div className="chart-grid-2">
              <Card title={t.t("stats.chart.daily")}>
                <DailyChart daily={s.daily} time={dur} />
              </Card>
              <Card title={t.t("stats.chart.histogram")}>
                <Histogram buckets={s.durations.histogram} labels={s.durations.histogram.map(bucket)} />
              </Card>
            </div>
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
                      <th className="num">{t.t("stats.col.medianReview")}</th>
                      <th className="num">{t.t("stats.col.answers")}</th>
                      <th className="num">{t.t("stats.col.medianAnswer")}</th>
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
                        <td className="num">{d.reviewMedianMs === null ? "–" : dur(d.reviewMedianMs)}</td>
                        <td className="num">{n(d.answers)}</td>
                        <td className="num">{d.answerMedianMs === null ? "–" : dur(d.answerMedianMs)}</td>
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
