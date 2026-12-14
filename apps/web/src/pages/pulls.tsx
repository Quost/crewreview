import { Fragment, useState, type ReactNode } from "react";
import { api, type BlockedItem, type PullItem, type PullsRepo } from "../api.ts";
import { relative, useT } from "../i18n.ts";
import { statusChips } from "../pull-status.ts";
import { Card, Empty, ErrorState, ExternalLink, Pill, SectionHead } from "../ui.tsx";

/** Your open pull requests the attendant works on: what's waiting on you, and a way to send the crew again. */
export function PullsPage({ data, error, reload }: { data: PullsRepo[] | undefined; error?: unknown; reload: () => void }) {
  const t = useT();
  const [busy, setBusy] = useState<string | undefined>();
  const [note, setNote] = useState<string | undefined>();

  const act = async (id: string, path: string, body?: unknown) => {
    setBusy(id);
    setNote(undefined);
    try {
      await api.post(path, body);
    } catch (e: any) {
      setNote(t.t(`web.pulls.error.${e?.body?.error ?? "other"}` as never));
    } finally {
      setBusy(undefined);
      reload();
    }
  };

  const total = (data ?? []).reduce((n, r) => n + r.pulls.length, 0);
  return (
    <>
      <SectionHead title={t.t("web.nav.pulls")} actions={<button className="btn ghost" onClick={reload} title={t.t("web.pulls.refreshHint")}>{t.t("web.pulls.refresh")}</button>} />
      <p className="muted lead">{t.t("web.pulls.intro")}</p>
      <div className="live" role="status" aria-live="polite">
        {note && <p className="notice bad">{note}</p>}
      </div>
      {error !== undefined && (
        <Card>
          <ErrorState error={error} onRetry={reload} />
        </Card>
      )}
      {data === undefined && error === undefined && <Empty>{t.t("web.pulls.loading")}</Empty>}
      {data && error === undefined && total === 0 && !data.some((r) => r.error) && <Empty>{t.t("web.pulls.empty")}</Empty>}
      {(data ?? []).map((r) =>
        r.error ? (
          <Card key={r.repo} title={<span className="mono">{r.repo}</span>}>
            <p className="bad-text">{r.error === "no-token" ? t.t("web.pulls.noToken") : r.error}</p>
          </Card>
        ) : r.pulls.length === 0 ? null : (
          <Card key={r.repo} title={<ExternalLink href={r.repoUrl}><span className="mono">{r.repo}</span></ExternalLink>} actions={r.paused ? <Pill>{t.t("web.pulls.paused")}</Pill> : <Pill tone="accent" title={t.t(`web.pulls.mode.${r.mode}Hint` as never)}>{t.t(`web.pulls.mode.${r.mode}` as never)}</Pill>}>
            {r.paused && <p className="muted small">{t.t("web.pulls.pausedHint")}</p>}
            <div className="pulls">
              {groups(r.pulls).map((g) => {
                const row = (p: PullItem) => <Pull key={p.number} repo={r} p={p} busy={busy} act={act} />;
                return g.length > 1 ? <Stack key={`stack-${g[0]!.number}`} repo={r.repo} prs={g} row={row} /> : row(g[0]!);
              })}
            </div>
          </Card>
        ),
      )}
    </>
  );
}

/** The daemon lists each stack bottom first and in one piece: group the runs of the same stack. */
function groups(pulls: PullItem[]): PullItem[][] {
  const out: PullItem[][] = [];
  for (const p of pulls) {
    const last = out[out.length - 1];
    if (p.stack && last?.[0]?.stack?.id === p.stack.id) last.push(p);
    else out.push([p]);
  }
  return out;
}

const anchor = (repo: string, number: number) => `pull-${repo}-${number}`;

/** The page routes by the URL hash, so the chain scrolls to a pull request instead of linking to it. */
function jump(repo: string, number: number) {
  document.getElementById(anchor(repo, number))?.scrollIntoView({ behavior: "smooth", block: "center" });
}

/** One stack: where it lands, the chain bottom first, and its pull requests in the order they merge. */
function Stack({ repo, prs, row }: { repo: string; prs: PullItem[]; row: (p: PullItem) => ReactNode }) {
  const t = useT();
  const s = prs[0]!.stack!;
  return (
    <section className="stack" aria-label={t.tp("web.pulls.stack.title", prs.length)}>
      <div className="stack-head">
        <span className="stack-title">{t.tp("web.pulls.stack.title", prs.length)}</span>
        {s.branched && <Pill tone="warn">{t.t("web.pulls.stack.branched")}</Pill>}
        {s.loop && <Pill tone="bad">{t.t("web.pulls.stack.loop")}</Pill>}
      </div>
      <p className="stack-chain mono small">
        <span className="stack-base">{s.base}</span>
        {prs.map((p) => (
          <Fragment key={p.number}>
            <span className="stack-arrow" aria-hidden="true">←</span>
            <button className="stack-link" title={p.title} onClick={() => jump(repo, p.number)}>
              #{p.number}
            </button>
          </Fragment>
        ))}
      </p>
      <p className="muted small">
        {s.loop ? t.t("web.pulls.stack.loopHint") : s.branched ? t.t("web.pulls.stack.branchedHint") : t.t("web.pulls.stack.hint", { first: `#${prs[0]!.number}`, base: s.base })}
      </p>
      <div className="stack-list">{prs.map(row)}</div>
    </section>
  );
}

function Pull({ repo: r, p, busy, act }: { repo: PullsRepo; p: PullItem; busy: string | undefined; act: (id: string, path: string, body?: unknown) => void }) {
  const t = useT();
  const id = `${r.repo}#${p.number}`;
  const waiting = p.blocked.filter((b) => b.status !== "trying");
  return (
    <div id={anchor(r.repo, p.number)} className={`pull${p.stack ? " in-stack" : ""}`}>
      <div className="pull-head">
        {p.stack && <span className="stack-pos mono" title={t.t("web.pulls.stack.positionHint")}>{t.t("web.pulls.stack.position", { position: p.stack.position, total: p.stack.total })}</span>}
        <ExternalLink href={p.url}>
          <span className="mono">#{p.number}</span> {p.title}
        </ExternalLink>
        <div className="pull-tags">
          {p.stack?.position === 1 && !p.stack.loop && <Pill tone="ok">{t.t("web.pulls.stack.next")}</Pill>}
          {p.stack?.parent !== undefined && <span className="muted small mono">{t.t("web.pulls.stack.on", { parent: `#${p.stack.parent}` })}</span>}
          {p.draft && <Pill>{t.t("web.pulls.draft")}</Pill>}
          {p.conflicts && <Pill tone="warn">{t.t("web.pulls.conflicts")}</Pill>}
          {p.handsOff && (
            <span title={t.t(p.handsOff === "label" ? "web.pulls.handsOffLabelHint" : "web.pulls.handsOffHint")}>
              <Pill tone="warn">{t.t(p.handsOff === "label" ? "web.pulls.handsOffLabel" : "web.pulls.handsOff")}</Pill>
            </span>
          )}
          {p.busy && <Pill tone="live">{t.t("web.pulls.busy")}</Pill>}
          {waiting.length > 0 && <Pill tone="bad">{t.tp("web.pulls.waiting", waiting.length)}</Pill>}
          {p.last && <span className="muted small">{t.t("web.pulls.last", { when: relative(t, p.last.at), status: t.t(`web.status.${p.last.status}` as never) })}</span>}
        </div>
        <div className="pull-actions">
          {waiting.length > 1 && (
            <button className="btn ghost" disabled={busy === id} title={t.t("web.pulls.retryAllHint")} onClick={() => act(id, `/api/repos/${r.repo}/attend/${p.number}/reset-items`)}>
              {t.t("web.pulls.retryAll")}
            </button>
          )}
          {p.handsOff !== "label" && (
            <button
              className="btn ghost"
              disabled={busy === id}
              title={t.t(p.handsOff ? "web.pulls.resumeActingHint" : "web.pulls.stopActingHint")}
              onClick={() => act(id, `/api/pulls/${r.repo}/${p.number}/hands-off`, { on: !p.handsOff })}
            >
              {t.t(p.handsOff ? "web.pulls.resumeActing" : "web.pulls.stopActing")}
            </button>
          )}
          <button className="btn primary" disabled={busy === id || p.busy || p.draft || r.paused} title={r.paused ? t.t("web.pulls.pausedHint") : p.draft ? t.t("web.pulls.draftHint") : p.busy ? t.t("web.pulls.busy") : t.t("web.pulls.attendNowHint")} onClick={() => act(id, `/api/pulls/${r.repo}/${p.number}/attend`)}>
            {t.t("web.pulls.attendNow")}
          </button>
        </div>
      </div>
      <StatusStrip p={p} />
      {p.draft && <p className="muted small">{t.t("web.pulls.draftHint")}</p>}
      {waiting.length > 0 && (
        <ul className="blocked">
          {waiting.map((b) => (
            <BlockedRow key={b.key} b={b} disabled={busy === `${id}:${b.key}`} onRetry={() => act(`${id}:${b.key}`, `/api/pulls/${r.repo}/${p.number}/retry`, { key: b.key })} onDismiss={() => act(`${id}:${b.key}`, `/api/pulls/${r.repo}/${p.number}/dismiss`, { key: b.key })} />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One line of badges: review, CI, open threads, auto-merge; then the base branch and when it last moved. */
function StatusStrip({ p }: { p: PullItem }) {
  const t = useT();
  const chips = statusChips(t, p);
  return (
    <ul className="pull-status" aria-label={t.t("web.pulls.status.strip")} aria-busy={p.status.loading}>
      {chips.map((c) => (
        <li key={c.id}>
          <Pill tone={c.tone} title={c.title}>
            <span aria-hidden="true">{c.icon}</span> {c.text}
            {c.old && <span className="muted small"> ({t.t("web.pulls.status.outdated")})</span>}
            {c.title && <span className="sr"> ({c.title})</span>}
          </Pill>
        </li>
      ))}
      <li className="muted small mono">{t.t("web.pulls.status.into", { base: p.baseRef })}</li>
      {p.updatedAt !== undefined && <li className="muted small">{t.t("web.pulls.status.updated", { when: relative(t, p.updatedAt) })}</li>}
    </ul>
  );
}

const STATUS_TONE: Record<string, "warn" | "bad" | "neutral"> = { "needs-human": "warn", "gave-up": "bad", ignored: "neutral" };

function BlockedRow({ b, disabled, onRetry, onDismiss }: { b: BlockedItem; disabled: boolean; onRetry: () => void; onDismiss: () => void }) {
  const t = useT();
  const where = b.path ? `${b.path}${b.line ? `:${b.line}` : ""}` : t.t(`attend.leftKind.${b.kind}` as never);
  return (
    <li className="blocked-item">
      <div className="blocked-main">
        <div>
          <Pill tone={STATUS_TONE[b.status] ?? "neutral"}>{b.status === "gave-up" ? t.tp("web.pulls.status.gave-up", b.attempts) : t.t(`web.pulls.status.${b.status}` as never)}</Pill> <span className={b.path ? "mono small" : "small"}>{where}</span>
          {b.author && <span className="muted small"> · @{b.author}</span>}
          <span className="muted small"> · {relative(t, b.at)}</span>
        </div>
        {b.text && <p className="small quote">{b.text.replace(/^[^:\n]{1,60}: /, "").slice(0, 280)}</p>}
        <p className="small muted">{b.reason ? t.t("web.pulls.reason", { reason: b.reason }) : b.ciCapped !== undefined ? t.tp("web.pulls.why.ciCapped", b.ciCapped) : t.t(`web.pulls.why.${b.status}` as never)}</p>
      </div>
      <div className="blocked-actions">
        <button className="btn ghost" disabled={disabled} onClick={onDismiss} title={t.t("web.pulls.dismissHint")}>
          {t.t("web.pulls.dismiss")}
        </button>
        <button className="btn" disabled={disabled} onClick={onRetry} title={t.t("web.pulls.retryHint")}>
          {t.t("web.pulls.retry")}
        </button>
      </div>
    </li>
  );
}
