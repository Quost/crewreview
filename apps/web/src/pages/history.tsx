import { useEffect } from "react";
import { api, fetchReport, ApiError, type HistoryRow } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { Pill } from "../components/pill.tsx";
import { RelativeTime } from "../components/relative-time.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useAction } from "../data/action.ts";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";
import { Link, useRoute } from "../router.tsx";

const TONE: Record<string, "ok" | "warn" | "bad" | "neutral" | "live"> = { posted: "ok", done: "ok", pending: "warn", running: "live", posting: "live", failed: "bad", stale: "neutral", discarded: "neutral", skipped: "neutral" };

export function HistoryPage() {
  const t = useT();
  const route = useRoute();
  const history = useResource<HistoryRow[]>("/api/history?limit=100");
  const rows = history.data;
  const fail = (key: "web.report.copyFailed" | "web.report.saveFailed") => (e: unknown) => {
    const why = e instanceof ApiError ? (e.body?.code ? `${e.body.code}` : e.message) : e instanceof Error ? e.message : "";
    return `${t.t(key)}${why ? ` (${why})` : ""}`;
  };
  // 127.0.0.1 is a secure context, so the clipboard is there; a refusal (no focus, no permission) is shown, not hidden.
  // Copying reads the report from the daemon, so it needs it too.
  const copy = useAction(async () => navigator.clipboard.writeText(await fetchReport()), { success: t.t("web.report.copied"), error: fail("web.report.copyFailed") });
  // Save goes through the daemon: a blob download does nothing inside the desktop app's webview.
  const save = useAction(() => api.post<{ path: string }>("/api/report/save"), { success: (r) => t.t("web.report.saved", { path: r.path }), error: fail("web.report.saveFailed") });
  const busy = copy.busy || save.busy || !!copy.blocked;

  // #/history/<id> points at one entry: it is scrolled to and marked.
  const focus = route.param;
  useEffect(() => {
    if (focus && rows?.some((r) => r.id === focus)) document.getElementById(`history-${focus}`)?.scrollIntoView({ block: "center" });
  }, [focus, rows]);

  return (
    <>
      <SectionHead
        title={t.t("web.nav.history")}
        actions={
          <>
            <button className="btn ghost" onClick={() => copy.run()} disabled={busy} title={copy.blocked ?? t.t("web.report.copyHint")}>
              {t.t("web.report.copy")}
            </button>
            <button className="btn ghost" onClick={() => save.run()} disabled={busy} title={save.blocked ?? t.t("web.report.hint")}>
              {t.t("web.report.save")}
            </button>
          </>
        }
      />
      <Card>
        {history.error !== undefined && <ErrorState error={history.error} onRetry={() => void history.reload()} />}
        {history.error !== undefined && !rows ? null : !rows ? (
          <Skeleton rows={5} />
        ) : rows.length === 0 ? (
          <Empty>{t.t("web.history.empty")}</Empty>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>{t.t("inbox.col.age")}</th>
                  <th>{t.t("inbox.col.kind")}</th>
                  <th>{t.t("inbox.col.pr")}</th>
                  <th>{t.t("web.history.status")}</th>
                  <th>{t.t("web.history.result")}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id} id={`history-${r.id}`} className={r.id === focus ? "on" : undefined} aria-current={r.id === focus ? "true" : undefined}>
                    <td className="muted nowrap">
                      <Link to={{ page: "history", param: r.id }} className="muted" title={t.t("web.history.link")}>
                        <RelativeTime at={r.at} />
                      </Link>
                    </td>
                    <td>{r.kind === "review" ? t.t("inbox.kind.review") : t.t("inbox.kind.fix")}</td>
                    <td>
                      <ExternalLink href={r.url}>
                        <span className="mono">{r.repo}#{r.number}</span>{" "}
                        {r.title}
                      </ExternalLink>
                    </td>
                    <td>
                      <Pill tone={TONE[r.status] ?? "neutral"}>{t.t(`web.status.${r.status}` as never)}</Pill>
                    </td>
                    <td className="muted small">
                      {r.kind === "review"
                        ? [r.event ? t.t(`verdict.${r.event}` as never) : "", r.status !== "skipped" ? t.tp("local.findingsCount", r.findings ?? 0) : r.note === "merge-only" ? t.t("web.history.mergeOnly") : t.t("web.history.alreadyOnHost")].filter(Boolean).join(" · ")
                        : r.commit
                          ? r.commit.slice(0, 7)
                          : (r.note ?? "")}
                      {r.error && <span className="bad-text" title={r.error}> · {r.error.slice(0, 80)}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
