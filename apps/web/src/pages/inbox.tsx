import { useEffect, useState } from "react";
import { api, type InboxDetail, type InboxItem } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { Inline } from "../components/inline.tsx";
import { Pill, SeverityPill } from "../components/pill.tsx";
import { RelativeTime } from "../components/relative-time.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useAction } from "../data/action.ts";
import { cache, useResource } from "../data/resource.ts";
import { errorText } from "../errors.ts";
import { lensName, useT } from "../i18n.ts";
import { Link, navigate, useRoute } from "../router.tsx";
import { nextAfter } from "../selection.ts";

function plain(text: string): string {
  const first = text.split("\n").find((l) => l.trim()) ?? "";
  return first
    .replace(/^[^:\s]{1,40}:\s*/, "")
    .replace(/<!--.*?-->/g, "")
    .replace(/[*_`]/g, "")
    .slice(0, 220);
}

function DiffView({ diff }: { diff: string }) {
  return (
    <pre className="diff">
      {diff.split("\n").map((l, i) => (
        <span key={i} className={l.startsWith("+") && !l.startsWith("+++") ? "diff-add" : l.startsWith("-") && !l.startsWith("---") ? "diff-del" : l.startsWith("@@") ? "diff-hunk" : undefined}>
          {l}
          {"\n"}
        </span>
      ))}
    </pre>
  );
}

function ReviewDetail({ d }: { d: Extract<InboxDetail, { kind: "review" }> }) {
  const t = useT();
  const r = d.report;
  return (
    <>
      <p>
        <Pill tone={r.verdict.event === "request_changes" ? "bad" : r.verdict.event === "approve" ? "ok" : "warn"}>{t.t(`verdict.${r.verdict.event}` as never)}</Pill>{" "}
        <span className="muted">{r.verdict.reasons.map((x) => t.t(`reason.${x}` as never)).join("; ")}</span>
      </p>
      {r.findings.length === 0 && <Empty>{t.t("local.noFindings")}</Empty>}
      <ul className="findings">
        {r.findings.map((f) => (
          <li key={f.id} className={`finding sev-${f.severity}`}>
            <div className="finding-head">
              <SeverityPill severity={f.severity} label={t.t(`severity.${f.severity}`)} />
              <span className="mono">{f.path}:{f.line}</span>
              <span className="muted small">{f.lenses.map((l) => lensName(t, l)).join(", ")}</span>
            </div>
            <strong>{f.title}</strong>
            <p className="body"><Inline text={f.body} /></p>
          </li>
        ))}
      </ul>
      {r.repeated && r.repeated.length > 0 && <p className="muted small">{t.tp("post.alreadyDiscussed", r.repeated.length)}</p>}
    </>
  );
}

function FixDetail({ d }: { d: Extract<InboxDetail, { kind: "fix" }> }) {
  const t = useT();
  const p = d.payload;
  return (
    <>
      {d.row.error && <p className="notice warn">{t.t("web.inbox.retryHelp", { error: String(d.row.error) })}</p>}
      {p.forcedInbox && <p className="notice warn">{t.t(`attend.forced.${p.forcedInbox}` as never, { files: (p.links ?? []).join(", ") })}</p>}
      {p.noChange && <p className="notice warn">{t.t("attend.noChange")}</p>}
      {p.title && <p className="notice">{t.t("attend.titleWillChange", { title: p.title.to })}</p>}
      {p.titleRefused && <p className="notice warn">{p.titleRefused}</p>}
      <ul className="decisions">
        {p.decisions.map((dec) => {
          const it = p.items.find((i) => i.key === dec.key);
          const where = it?.path ? `${it.path}${it.line ? `:${it.line}` : ""}` : it?.author;
          return (
            <li key={dec.key}>
              <div className="finding-head">
                <Pill tone={dec.action === "fixed" ? "ok" : dec.action === "needs-human" ? "warn" : "accent"}>{t.t(`decision.${dec.action}`)}</Pill>
                <span className="mono">{where}</span>
                <span className="muted small">{it?.author}</span>
              </div>
              <p className="muted small quote">{plain(it?.text ?? "")}</p>
              {dec.reply && <p className="body reply"><Inline text={dec.reply} /></p>}
            </li>
          );
        })}
      </ul>
      {p.changed.length > 0 && (
        <p>
          <strong>{t.t("inbox.changed", { files: "" })}</strong> <span className="mono">{p.changed.join(", ")}</span>
        </p>
      )}
      {p.validation.map((v) => (
        <p key={v.command} className={v.ok ? "ok-text" : "bad-text"}>
          {v.ok ? "✓" : "✗"} <span className="mono">{v.command}</span>
        </p>
      ))}
      {d.diff && <DiffView diff={d.diff} />}
    </>
  );
}

export function InboxPage() {
  const t = useT();
  const route = useRoute();
  const list = useResource<InboxItem[]>("/api/inbox");
  const items = list.data;
  // The address keeps the item open (#/inbox/r12), so a reload or a shared link lands on it. One that is gone, or none,
  // opens the first item instead, in place of the address (no history entry).
  const selected = route.param && items?.some((i) => i.id === route.param) ? route.param : items ? items[0]?.id : route.param;
  useEffect(() => {
    if (items && selected !== route.param) navigate({ page: "inbox", param: selected, query: route.query }, { replace: true });
  }, [items, selected, route.param]);
  const detailKey = selected ? `/api/inbox/${selected}` : null;
  const detail = useResource<InboxDetail>(detailKey);
  const [discarding, setDiscarding] = useState<string | undefined>();

  const act = useAction(
    async (action: "approve" | "discard", acted: string) => {
      const before = (items ?? []).map((i) => i.id);
      const r = await api.post<any>(`/api/inbox/${acted}/${action}`);
      if (action === "approve" && r.kind === "failed") {
        const key = `/api/inbox/${acted}`;
        const current = cache.get<InboxDetail>(key).data;
        if (current?.kind === "fix") cache.set(key, { ...current, row: { ...current.row, error: r.error } });
      }
      const after = await list.reload();
      // The next one in line, not the top of the list: working down the inbox keeps your place.
      if (after) navigate({ page: "inbox", param: nextAfter(before, acted, after.map((i) => i.id)) }, { replace: true });
      return r;
    },
    {
      success: (r, action, acted) => {
        const unresolved = r.kind === "done" && r.unresolved ? ` ${t.tp("attend.unresolved", r.unresolved, { error: String(r.resolveError ?? "") })}` : "";
        if (action === "discard") return r.ok ? t.t("inbox.discarded", { id: acted }) : { tone: "bad", text: t.t("web.inbox.failed", { error: String(r.error ?? r.kind ?? "") }) };
        if (r.kind === "posted" || r.kind === "done") return { tone: unresolved ? "warn" : "ok", text: t.t("web.inbox.published") + unresolved };
        return { tone: "bad", text: r.kind === "stale" ? t.t("web.inbox.stale") : t.t("web.inbox.failed", { error: String(r.error ?? r.kind) }) };
      },
      error: (err) => t.t("web.inbox.failed", { error: errorText(t, err) }),
    },
  );

  const current = items?.find((i) => i.id === selected);
  const d = detail.data;
  return (
    <>
      <SectionHead title={t.t("web.nav.inbox")} />
      {list.error !== undefined && (
        <Card>
          <ErrorState error={list.error} onRetry={() => void list.reload()} />
        </Card>
      )}
      {list.error !== undefined && !items ? null : items && items.length === 0 ? (
        <Card>
          <Empty>{t.t("web.inbox.empty")}</Empty>
        </Card>
      ) : (
        <div className="split">
          <Card className="list">
            {!items ? (
              <Skeleton rows={4} />
            ) : (
              <ul className="items">
                {items.map((i) => (
                  <li key={i.id}>
                    <Link to={{ page: "inbox", param: i.id }} className={i.id === selected ? "item on" : "item"} current={i.id === selected}>
                      <span className="item-top">
                        <Pill tone={i.kind === "review" ? "accent" : "live"}>{i.kind === "review" ? t.t("inbox.kind.review") : t.t("inbox.kind.fix")}</Pill>
                        <span className="mono small">{i.repo}#{i.number}</span>
                      </span>
                      <span className="item-title">{i.title}</span>
                      <span className="muted small">
                        {i.kind === "review" ? `${i.event ? t.t(`verdict.${i.event}` as never) : ""} · ${t.tp("local.findingsCount", i.findings ?? 0)}` : t.t("inbox.fixSummary", { fixed: i.fixed ?? 0, replies: i.replies ?? 0 })} ·{" "}
                        <RelativeTime at={i.createdAt} />
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card
            className="detail"
            title={current ? `${current.repo}#${current.number} · ${current.title}` : undefined}
            actions={
              current && (
                <>
                  <ExternalLink href={current.url}>{t.t("web.openOnHost")}</ExternalLink>
                  <button className="btn ghost" disabled={act.busy || !!act.blocked} title={act.blocked} onClick={() => setDiscarding(current.id)}>
                    {t.t("web.discard")}
                  </button>
                  <button className="btn primary" disabled={act.busy || !!act.blocked || !d} title={act.blocked ?? (!d ? t.t("web.inbox.loadingDetail") : undefined)} onClick={() => act.run("approve", current.id)}>
                    {current.kind === "review" ? t.t("web.approveReview") : d?.kind === "fix" && d.row.error ? t.t("web.inbox.retryFix") : t.t("web.approveFix")}
                  </button>
                </>
              )
            }
          >
            {detail.error !== undefined && !d ? (
              <ErrorState error={detail.error} onRetry={() => void detail.reload()} />
            ) : !d ? (
              <Skeleton lines={5} />
            ) : d.kind === "review" ? (
              <ReviewDetail d={d} />
            ) : (
              <FixDetail d={d} />
            )}
          </Card>
        </div>
      )}
      {discarding && (
        <ConfirmDialog
          title={t.t("web.inbox.discardTitle")}
          confirm={t.t("web.discard")}
          keep={t.t("web.inbox.keep")}
          danger
          onConfirm={() => {
            const id = discarding;
            setDiscarding(undefined);
            void act.run("discard", id);
          }}
          onCancel={() => setDiscarding(undefined)}
        >
          <p>{t.t("web.inbox.discardBody")}</p>
        </ConfirmDialog>
      )}
    </>
  );
}
