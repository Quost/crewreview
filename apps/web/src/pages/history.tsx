import { useEffect, useState } from "react";
import { api, fetchReport, ApiError, type HistoryRow } from "../api.ts";
import { relative, useT } from "../i18n.ts";
import { Card, Empty, ErrorState, ExternalLink, Pill, SectionHead } from "../ui.tsx";

const TONE: Record<string, "ok" | "warn" | "bad" | "neutral" | "live"> = { posted: "ok", done: "ok", pending: "warn", running: "live", posting: "live", failed: "bad", stale: "neutral", discarded: "neutral", skipped: "neutral" };

export function HistoryPage({ version }: { version: number }) {
  const t = useT();
  const [rows, setRows] = useState<HistoryRow[] | undefined>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | undefined>();
  const fail = (e: unknown, key: "web.report.copyFailed" | "web.report.saveFailed") => {
    const why = e instanceof ApiError ? (e.body?.code ? `${e.body.code}` : e.message) : e instanceof Error ? e.message : "";
    setNote({ ok: false, text: `${t.t(key)}${why ? ` (${why})` : ""}` });
  };
  // 127.0.0.1 is a secure context, so the clipboard is there; a refusal (no focus, no permission) is shown, not hidden.
  const copyReport = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      await navigator.clipboard.writeText(await fetchReport());
      setNote({ ok: true, text: t.t("web.report.copied") });
    } catch (e) {
      fail(e, "web.report.copyFailed");
    } finally {
      setBusy(false);
    }
  };
  // Save goes through the daemon: a blob download does nothing inside the desktop app's webview.
  const saveReport = async () => {
    setBusy(true);
    setNote(undefined);
    try {
      const r = await api.post<{ path: string }>("/api/report/save");
      setNote({ ok: true, text: t.t("web.report.saved", { path: r.path }) });
    } catch (e) {
      fail(e, "web.report.saveFailed");
    } finally {
      setBusy(false);
    }
  };
  const [loadError, setLoadError] = useState<unknown>();
  const [reload, setReload] = useState(0);
  useEffect(() => {
    api.get<HistoryRow[]>("/api/history?limit=100").then(
      (r) => (setRows(r), setLoadError(undefined)),
      setLoadError,
    );
  }, [version, reload]);
  return (
    <>
      <SectionHead
        title={t.t("web.nav.history")}
        actions={
          <>
            {note && (
              <span className={`${note.ok ? "ok-text" : "bad-text"} small`} role={note.ok ? "status" : "alert"}>
                {note.text}
              </span>
            )}
            <button className="btn ghost" onClick={copyReport} disabled={busy} title={t.t("web.report.copyHint")}>
              {t.t("web.report.copy")}
            </button>
            <button className="btn ghost" onClick={saveReport} disabled={busy} title={t.t("web.report.hint")}>
              {t.t("web.report.save")}
            </button>
          </>
        }
      />
      <Card>
        {loadError !== undefined && <ErrorState error={loadError} onRetry={() => setReload((n) => n + 1)} />}
        {loadError !== undefined && !rows ? null : rows && rows.length === 0 ? (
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
                {(rows ?? []).map((r) => (
                  <tr key={r.id}>
                    <td className="muted nowrap">{relative(t, r.at)}</td>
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
