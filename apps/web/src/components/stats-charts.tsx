import type { DurationBucket, StatsDay } from "@crewreview/core/stats";
import { useId } from "react";
import { useT } from "../i18n.ts";

/** Charts for the statistics page: inline SVG, colors from the page's CSS variables, every mark has a <title>. */

const W = 640;
const H = 230;
const PAD = { l: 44, r: 44, t: 12, b: 28 };

/** A round number at or above `v`, for an axis: 1, 2, 5 times a power of ten. */
export function niceCeil(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 2, 5, 10]) if (v <= m * p) return m * p;
  return 10 * p;
}

/** Only http(s) links are followed; anything else a host sends is shown as plain text. */
export function safeHref(url: string | null | undefined): string | undefined {
  return url && /^https?:\/\//i.test(url) ? url : undefined;
}

export function DailyChart({ daily, time }: { daily: StatsDay[]; time: (ms: number | null) => string }) {
  const t = useT();
  const id = useId();
  const n = daily.length;
  const maxCount = niceCeil(Math.max(1, ...daily.map((d) => Math.max(d.reviewRuns, d.answers))));
  const maxMin = niceCeil(Math.max(1, ...daily.map((d) => Math.max(d.reviewMedianMs ?? 0, d.answerMedianMs ?? 0) / 60_000)));
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const slot = iw / n;
  const bw = Math.max(1, Math.min(16, slot / 2.6));
  const x = (i: number) => PAD.l + slot * i + slot / 2;
  const yc = (v: number) => PAD.t + ih - (v / maxCount) * ih;
  const ym = (ms: number) => PAD.t + ih - (ms / 60_000 / maxMin) * ih;
  const every = Math.max(1, Math.ceil(n / 8));
  const points = daily.map((d, i) => (d.reviewMedianMs === null ? null : ([x(i), ym(d.reviewMedianMs)] as const)));
  // A line breaks where a day has no review.
  const segments: (readonly [number, number])[][] = [];
  let run: (readonly [number, number])[] = [];
  for (const p of [...points, null]) {
    if (p) run.push(p);
    else if (run.length) (segments.push(run), (run = []));
  }
  const label = (d: StatsDay) =>
    t.t("stats.chart.dayLabel", { day: d.day, reviews: d.reviewRuns, answers: d.answers, review: time(d.reviewMedianMs), answer: time(d.answerMedianMs) });

  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}-t ${id}-d`} className="chart-svg">
        <title id={`${id}-t`}>{t.t("stats.chart.daily")}</title>
        <desc id={`${id}-d`}>{t.t("stats.chart.dailyDesc")}</desc>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => (
          <g key={f}>
            <line x1={PAD.l} x2={W - PAD.r} y1={PAD.t + ih - f * ih} y2={PAD.t + ih - f * ih} className="chart-grid" />
            <text x={PAD.l - 6} y={PAD.t + ih - f * ih + 4} textAnchor="end" className="chart-axis">
              {Math.round(f * maxCount * 10) / 10}
            </text>
            <text x={W - PAD.r + 6} y={PAD.t + ih - f * ih + 4} className="chart-axis chart-axis-line">
              {Math.round(f * maxMin * 10) / 10} min
            </text>
          </g>
        ))}
        {daily.map((d, i) => (
          <g key={d.day}>
            <title>{label(d)}</title>
            <rect x={x(i) - bw} y={yc(d.reviewRuns)} width={bw} height={PAD.t + ih - yc(d.reviewRuns)} className="chart-bar-review" />
            <rect x={x(i)} y={yc(d.answers)} width={bw} height={PAD.t + ih - yc(d.answers)} className="chart-bar-answer" />
            {i % every === 0 && (
              <text x={x(i)} y={H - 8} textAnchor="middle" className="chart-axis">
                {d.day.slice(5)}
              </text>
            )}
          </g>
        ))}
        {segments.map((seg, k) => (
          <polyline key={k} points={seg.map((p) => p.join(",")).join(" ")} className="chart-line" />
        ))}
        {daily.map((d, i) =>
          d.reviewMedianMs === null ? null : (
            <circle key={d.day} cx={x(i)} cy={ym(d.reviewMedianMs)} r={3} className="chart-dot">
              <title>{`${d.day}: ${t.t("stats.chart.medianReview")} ${time(d.reviewMedianMs)}`}</title>
            </circle>
          ),
        )}
      </svg>
      <figcaption className="chart-legend small">
        <span><i className="swatch swatch-review" />{t.t("stats.chart.reviews")}</span>
        <span><i className="swatch swatch-answer" />{t.t("stats.chart.answers")}</span>
        <span><i className="swatch swatch-line" />{t.t("stats.chart.medianReview")}</span>
      </figcaption>
    </figure>
  );
}

export function Histogram({ buckets, labels }: { buckets: DurationBucket[]; labels: string[] }) {
  const t = useT();
  const id = useId();
  const n = buckets.length;
  const max = niceCeil(Math.max(1, ...buckets.map((b) => b.count)));
  const iw = W - PAD.l - 12;
  const ih = H - PAD.t - PAD.b;
  const slot = iw / n;
  const bw = slot * 0.7;
  const total = buckets.reduce((a, b) => a + b.count, 0);
  return (
    <figure className="chart">
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-labelledby={`${id}-t ${id}-d`} className="chart-svg">
        <title id={`${id}-t`}>{t.t("stats.chart.histogram")}</title>
        <desc id={`${id}-d`}>{t.t("stats.chart.histogramDesc")}</desc>
        {[0, 0.5, 1].map((f) => (
          <g key={f}>
            <line x1={PAD.l} x2={W - 12} y1={PAD.t + ih - f * ih} y2={PAD.t + ih - f * ih} className="chart-grid" />
            <text x={PAD.l - 6} y={PAD.t + ih - f * ih + 4} textAnchor="end" className="chart-axis">
              {Math.round(f * max * 10) / 10}
            </text>
          </g>
        ))}
        {buckets.map((b, i) => {
          const h = (b.count / max) * ih;
          const cx = PAD.l + slot * i + slot / 2;
          return (
            <g key={i}>
              <title>{t.t("stats.chart.histLabel", { range: labels[i]!, count: b.count })}</title>
              <rect x={cx - bw / 2} y={PAD.t + ih - h} width={bw} height={h} className="chart-bar-review" />
              {b.count > 0 && (
                <text x={cx} y={PAD.t + ih - h - 4} textAnchor="middle" className="chart-axis">
                  {b.count}
                </text>
              )}
              <text x={cx} y={H - 8} textAnchor="middle" className="chart-axis">
                {labels[i]}
              </text>
            </g>
          );
        })}
      </svg>
      <details className="chart-values">
        <summary className="small">{t.t("stats.chart.values")}</summary>
        <table>
          <thead>
            <tr>
              <th>{t.t("stats.chart.range")}</th>
              <th className="num">{t.t("stats.chart.count")}</th>
            </tr>
          </thead>
          <tbody>
            {buckets.map((b, i) => (
              <tr key={i}>
                <td>{labels[i]}</td>
                <td className="num">{b.count.toLocaleString(t.locale)}</td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr>
              <td />
              <td className="num">{total.toLocaleString(t.locale)}</td>
            </tr>
          </tfoot>
        </table>
      </details>
    </figure>
  );
}
