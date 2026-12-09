import { useEffect, useState } from "react";
import { api, type QueueItem, type QueueRepo, type ReviewQueue } from "../api.ts";
import { relative, useT } from "../i18n.ts";
import { countByFilter, inFilter, QUEUE_FILTERS, sortRepos, whyKey, type QueueFilter } from "../queue-view.ts";
import { Card, Empty, ExternalLink, Pill, Segmented, SectionHead } from "../ui.tsx";

type Translator = ReturnType<typeof useT>;

const STATE_TONE = { reviewing: "live", queued: "accent", reviewed: "ok", skipped: "neutral" } as const;

/** Which pull requests the crew will review, in what order, and why it leaves the others out. */
export function ReviewsPage({ version }: { version: number }) {
  const t = useT();
  const [data, setData] = useState<ReviewQueue | undefined>();
  const [failed, setFailed] = useState(false);
  const [filter, setFilter] = useState<QueueFilter>("all");
  const [busy, setBusy] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();

  const load = () =>
    api.get<ReviewQueue>("/api/reviews").then(
      (q) => (setData(q), setFailed(false)),
      () => setFailed(true),
    );
  // The daemon says when something moved (a review started or ended, a setting changed); the clock moves things too
  // (a head settles), so it's read again now and then. The host is asked at most once a minute behind this.
  useEffect(() => {
    load();
  }, [version]);
  useEffect(() => {
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, []);

  const act = async (id: string, run: () => Promise<unknown>) => {
    setBusy(id);
    setNote(undefined);
    try {
      await run();
    } catch (e: any) {
      const code: string | undefined = e?.body?.error;
      const why = e?.body?.reason ? t.t(`web.queue.why.${e.body.reason}` as never, { user: "", label: "" }) : "";
      setNote(code === "refused" ? t.t("web.queue.error.refused", { why }) : t.t(`web.queue.error.${["busy", "off", "paused", "no-token", "host", "not-found"].includes(code ?? "") ? code : "other"}` as never));
    } finally {
      setBusy(undefined);
      load();
    }
  };

  const counts = countByFilter(data?.repos ?? []);
  const repos = sortRepos(data?.repos ?? []);
  return (
    <>
      <SectionHead
        title={t.t("web.queue.title")}
        actions={
          <>
            <a className="btn ghost" href="#/repos">{t.t("web.queue.criteriaLink")}</a>
            <button className="btn ghost" onClick={load}>{t.t("web.pulls.refresh")}</button>
          </>
        }
      />
      <p className="muted lead">{t.t("web.queue.intro")}</p>
      {data && <p className="muted small">{t.t("web.queue.limits", { parallel: data.parallel, perCycle: data.perCycle })}</p>}
      <div className="queue-filters">
        <Segmented
          label={t.t("web.queue.filter.label")}
          value={filter}
          options={QUEUE_FILTERS.map((f) => ({ value: f, label: `${t.t(`web.queue.filter.${f}` as never)} (${counts[f]})` }))}
          onChange={setFilter}
        />
      </div>
      {note && <p className="bad-text" role="alert">{note}</p>}
      {failed && !data && <p className="bad-text">{t.t("web.setup.unreachable")}</p>}
      {!data && !failed && <Empty>{t.t("web.queue.loading")}</Empty>}
      {data && counts.all === 0 && !data.repos.some((r) => r.error || r.paused) && <Empty>{t.t("web.queue.empty")}</Empty>}
      {data && counts.all > 0 && counts[filter] === 0 && <Empty>{t.t("web.queue.emptyFilter")}</Empty>}
      {repos.map((r) => (
        <RepoQueue key={r.repo} repo={r} filter={filter} busy={busy} act={act} t={t} />
      ))}
    </>
  );
}

function RepoQueue({ repo: r, filter, busy, act, t }: { repo: QueueRepo; filter: QueueFilter; busy: string | undefined; act: (id: string, run: () => Promise<unknown>) => void; t: Translator }) {
  const shown = r.pulls.filter((p) => inFilter(p, filter));
  if (!r.error && !r.paused && shown.length === 0) return null;
  return (
    <Card title={<ExternalLink href={r.repoUrl}><span className="mono">{r.repo}</span></ExternalLink>} actions={r.paused ? <Pill tone="warn">{t.t("web.pulls.paused")}</Pill> : <Pill tone="accent">{t.t(`web.pulls.mode.${r.mode}` as never)}</Pill>}>
      {r.error && <p className="bad-text">{r.error === "no-token" ? t.t("web.pulls.noToken") : r.error}</p>}
      {r.paused && <p className="muted small">{t.t("web.queue.paused")}</p>}
      {r.me && (
        <div className="queue-repo-meta">
          <span className="muted small">{t.t("web.queue.account", { user: r.me })}</span>
        </div>
      )}
      <div className="pulls">
        {shown.map((p) => (
          <Row key={p.number} repo={r} p={p} busy={busy} act={act} t={t} />
        ))}
      </div>
    </Card>
  );
}

function reason(t: Translator, r: QueueRepo, p: QueueItem): string {
  const text = t.t(whyKey(p) as never, { user: r.me ?? "", label: r.askLabel });
  return p.state === "skipped" && p.retryAt !== undefined ? `${text} ${t.t("web.queue.retryAt", { when: relative(t, p.retryAt) })}` : text;
}

function Row({ repo: r, p, busy, act, t }: { repo: QueueRepo; p: QueueItem; busy: string | undefined; act: (id: string, run: () => Promise<unknown>) => void; t: Translator }) {
  const id = `${r.repo}#${p.number}`;
  const base = `${r.repo}/${p.number}`;
  return (
    <div className="pull queue-row" id={`queue-${r.repo}-${p.number}`}>
      <div className="pull-head">
        <ExternalLink href={p.url}>
          <span className="mono">#{p.number}</span> {p.title}
        </ExternalLink>
        <div className="pull-tags">
          <Pill tone={STATE_TONE[p.state]}>{t.t(`web.queue.state.${p.state}` as never)}</Pill>
          {p.state === "queued" && p.position !== undefined && <span className="mono small pos">{t.t("web.queue.position", { position: p.position })}</span>}
          {p.forced && <Pill tone="accent">{t.t("web.queue.forced")}</Pill>}
          {p.draft && <Pill>{t.t("web.pulls.draft")}</Pill>}
          {p.conflicts && <Pill tone="warn">{t.t("web.pulls.conflicts")}</Pill>}
          {p.ci && p.ci !== "unknown" && <Pill tone={p.ci === "red" ? "bad" : p.ci === "running" ? "warn" : "neutral"}>{t.t(`web.queue.ci.${p.ci}` as never)}</Pill>}
          <span className="muted small">@{p.author}</span>
        </div>
        <div className="pull-actions">
          {p.state === "reviewing" && (
            <button className="btn ghost" disabled={busy === id} title={t.t("web.now.cancelHint")} onClick={() => act(id, () => api.post(`/api/jobs/${base}/cancel`))}>
              {t.t("web.now.cancel")}
            </button>
          )}
          {p.state !== "reviewing" && p.state !== "reviewed" && p.handsOff !== "label" && (
            <button
              className="btn ghost"
              disabled={busy === id}
              title={t.t(p.handsOff ? "web.pulls.resumeActingHint" : "web.pulls.stopActingHint")}
              onClick={() => act(id, () => api.post(`/api/pulls/${base}/hands-off`, { on: !p.handsOff }))}
            >
              {t.t(p.handsOff ? "web.pulls.resumeActing" : "web.pulls.stopActing")}
            </button>
          )}
          {p.canNow && (
            <button className="btn primary" disabled={busy === id || r.paused} title={t.t(p.state === "queued" ? "web.queue.nowHint.queued" : "web.queue.nowHint.waiting")} onClick={() => act(id, () => api.post(`/api/reviews/${base}/now`))}>
              {t.t("web.queue.now")}
            </button>
          )}
        </div>
      </div>
      <p className="muted small queue-reason">
        {p.state === "reviewed" && p.reviewedAt !== undefined ? (
          <>
            {t.t("web.queue.reviewedAt", { when: relative(t, p.reviewedAt) })}
            {p.result ? ` · ${t.t(`web.queue.result.${p.result}` as never)}` : ""}
            {p.resultUrl && (
              <>
                {" · "}
                <ExternalLink href={p.resultUrl}>{t.t("web.queue.result")}</ExternalLink>
              </>
            )}
          </>
        ) : (
          reason(t, r, p)
        )}
      </p>
    </div>
  );
}
