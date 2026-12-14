import { ApiError, api, type QueueItem, type QueueRepo, type ReviewQueue } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { Segmented } from "../components/controls.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { Pill } from "../components/pill.tsx";
import { RelativeTime } from "../components/relative-time.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useAction, type Action } from "../data/action.ts";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";
import { countByFilter, inFilter, QUEUE_FILTERS, sortRepos, whyKey, type QueueFilter } from "../queue-view.ts";
import { Link, navigate, useRoute } from "../router.tsx";

type Translator = ReturnType<typeof useT>;
type Act = Action<[id: string, run: () => Promise<unknown>], unknown>;

/** What the daemon answers when it refuses an action here, each said in words. */
const QUEUE_ERRORS = ["busy", "off", "paused", "no-token", "host", "not-found"];

const STATE_TONE = { reviewing: "live", queued: "accent", reviewed: "ok", skipped: "neutral" } as const;

/** Which pull requests the crew will review, in what order, and why it leaves the others out. */
export function ReviewsPage() {
  const t = useT();
  const route = useRoute();
  // The daemon says when something moved: a review started or ended, a setting or a pull request changed, and each
  // check of the hosts (so a head that settled, or a retry time that passed, shows by the next check). No polling.
  const queue = useResource<ReviewQueue>("/api/reviews");
  const { data } = queue;
  // The filter is part of the address (#/reviews?filter=queued), so a reload keeps it.
  const filter: QueueFilter = (QUEUE_FILTERS as readonly string[]).includes(route.query.filter ?? "") ? (route.query.filter as QueueFilter) : "all";
  const setFilter = (f: QueueFilter) => navigate({ page: "reviews", query: { ...route.query, filter: f === "all" ? undefined : f } }, { replace: true });

  const act: Act = useAction((_id: string, run: () => Promise<unknown>) => run(), {
    key: (id) => id,
    error: (e) => {
      const body = e instanceof ApiError ? e.body : undefined;
      const code = String(body?.error ?? "");
      const why = body?.reason ? t.t(`web.queue.why.${body.reason}` as never, { user: "", label: "" }) : "";
      return code === "refused" ? t.t("web.queue.error.refused", { why }) : t.t(`web.queue.error.${QUEUE_ERRORS.includes(code) ? code : "other"}` as never);
    },
    invalidate: ["/api/reviews"],
  });

  const counts = countByFilter(data?.repos ?? []);
  const repos = sortRepos(data?.repos ?? []);
  return (
    <>
      <SectionHead
        title={t.t("web.queue.title")}
        actions={
          <>
            <Link className="btn ghost" to={{ page: "repos" }}>
              {t.t("web.queue.criteriaLink")}
            </Link>
            <button className="btn ghost" onClick={() => void queue.reload()}>
              {t.t("web.pulls.refresh")}
            </button>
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
      {queue.error !== undefined && !data && (
        <Card>
          <ErrorState error={queue.error} onRetry={() => void queue.reload()} />
        </Card>
      )}
      {!data && queue.error === undefined && (
        <Card>
          <Skeleton rows={3} />
        </Card>
      )}
      {data && counts.all === 0 && !data.repos.some((r) => r.error || r.paused) && <Empty>{t.t("web.queue.empty")}</Empty>}
      {data && counts.all > 0 && counts[filter] === 0 && <Empty>{t.t("web.queue.emptyFilter")}</Empty>}
      {repos.map((r) => (
        <RepoQueue key={r.repo} repo={r} filter={filter} act={act} t={t} />
      ))}
    </>
  );
}

function RepoQueue({ repo: r, filter, act, t }: { repo: QueueRepo; filter: QueueFilter; act: Act; t: Translator }) {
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
          <Row key={p.number} repo={r} p={p} act={act} t={t} />
        ))}
      </div>
    </Card>
  );
}

function Reason({ t, r, p }: { t: Translator; r: QueueRepo; p: QueueItem }) {
  const text = t.t(whyKey(p) as never, { user: r.me ?? "", label: r.askLabel });
  return p.state === "skipped" && p.retryAt !== undefined ? <RelativeTime at={p.retryAt} format={(when) => `${text} ${t.t("web.queue.retryAt", { when })}`} /> : <>{text}</>;
}

function Row({ repo: r, p, act, t }: { repo: QueueRepo; p: QueueItem; act: Act; t: Translator }) {
  const id = `${r.repo}#${p.number}`;
  const busy = act.isBusy(id) || !!act.blocked;
  const off = act.blocked;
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
            <button className="btn ghost" disabled={busy} title={off ?? t.t("web.now.cancelHint")} onClick={() => act.run(id, () => api.post(`/api/jobs/${base}/cancel`))}>
              {t.t("web.now.cancel")}
            </button>
          )}
          {p.state !== "reviewing" && p.state !== "reviewed" && p.handsOff !== "label" && (
            <button
              className="btn ghost"
              disabled={busy}
              title={off ?? t.t(p.handsOff ? "web.pulls.resumeActingHint" : "web.pulls.stopActingHint")}
              onClick={() => act.run(id, () => api.post(`/api/pulls/${base}/hands-off`, { on: !p.handsOff }))}
            >
              {t.t(p.handsOff ? "web.pulls.resumeActing" : "web.pulls.stopActing")}
            </button>
          )}
          {p.canNow && (
            <button className="btn primary" disabled={busy || r.paused} title={off ?? t.t(p.state === "queued" ? "web.queue.nowHint.queued" : "web.queue.nowHint.waiting")} onClick={() => act.run(id, () => api.post(`/api/reviews/${base}/now`))}>
              {t.t("web.queue.now")}
            </button>
          )}
        </div>
      </div>
      <p className="muted small queue-reason">
        {p.state === "reviewed" && p.reviewedAt !== undefined ? (
          <>
            <RelativeTime at={p.reviewedAt} format={(when) => t.t("web.queue.reviewedAt", { when })} />
            {p.result ? ` · ${t.t(`web.queue.result.${p.result}` as never)}` : ""}
            {p.resultUrl && (
              <>
                {" · "}
                <ExternalLink href={p.resultUrl}>{t.t("web.queue.result")}</ExternalLink>
              </>
            )}
          </>
        ) : (
          <Reason t={t} r={r} p={p} />
        )}
      </p>
    </div>
  );
}
