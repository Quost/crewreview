import { useEffect, useMemo, useState } from "react";
import { groupLenses } from "@crewreview/core/lens-groups";
import type { ReviewProfile } from "@crewreview/core/profiles";
import { api, ApiError, type LensImportPreview, type LensInfo, type LensesView } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { Toggle } from "../components/controls.tsx";
import { ConfirmDialog, Dialog } from "../components/dialog.tsx";
import { Pill } from "../components/pill.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useAction } from "../data/action.ts";
import { toast } from "../data/toasts.ts";
import { useResource } from "../data/resource.ts";
import { errorText } from "../errors.ts";
import { UnsavedBadge, useUnsavedGuard } from "../guard.tsx";
import { useT } from "../i18n.ts";
import { navigate, useRoute } from "../router.tsx";
import { changed, copyId, diffLines, parseMarkdown, toggled, type Block, type Inline } from "../lens-view.ts";

/** The limit the daemon holds a rubric to. */
const MAX_CHARS = 20_000;

function Inlines({ items }: { items: Inline[] }) {
  return (
    <>
      {items.map((i, n) => (i.kind === "strong" ? <strong key={n}>{i.text}</strong> : i.kind === "em" ? <em key={n}>{i.text}</em> : i.kind === "code" ? <code key={n}>{i.text}</code> : <span key={n}>{i.text}</span>))}
    </>
  );
}

function Rendered({ text }: { text: string }) {
  const blocks = useMemo<Block[]>(() => parseMarkdown(text), [text]);
  return (
    <div className="lens-text">
      {blocks.map((b, n) => {
        if (b.kind === "heading") return b.level <= 2 ? <h3 key={n}><Inlines items={b.inline} /></h3> : <h4 key={n}><Inlines items={b.inline} /></h4>;
        if (b.kind === "paragraph") return <p key={n}><Inlines items={b.inline} /></p>;
        if (b.kind === "quote") return <blockquote key={n}><Inlines items={b.inline} /></blockquote>;
        if (b.kind === "code") return <pre key={n} className="mono small">{b.text}</pre>;
        if (b.kind === "rule") return <hr key={n} />;
        const Tag = b.ordered ? "ol" : "ul";
        return <Tag key={n}>{b.items.map((li, m) => <li key={m}><Inlines items={li} /></li>)}</Tag>;
      })}
    </div>
  );
}

function sourceLabel(t: ReturnType<typeof useT>, l: LensInfo) {
  return l.source === "user" ? t.t(l.modified ? "web.lenses.source.yourVersion" : "web.lenses.source.yours") : t.t("web.lenses.source.builtin");
}

/** The words for a daemon error: the ones this page can say in plain terms, else the generic line with the reason. */
function lensError(t: ReturnType<typeof useT>, e: unknown): string {
  const why = e instanceof ApiError ? e.message : "";
  switch (why) {
    case "too-long":
      return t.t("web.lenses.error.too-long");
    case "exists":
      return t.t("web.lenses.error.exists");
    case "not-found":
      return t.t("web.lenses.error.not-found");
    case "too-many":
      return t.t("web.lenses.error.too-many");
    case "builtin-unchanged":
      return t.t("web.lenses.error.builtin-unchanged");
    default:
      return errorText(t, e);
  }
}

function Editor({ lens, taken, onDone }: { lens: LensInfo; taken: string[]; onDone: () => void }) {
  const t = useT();
  const [text, setText] = useState(lens.rubric);
  const [title, setTitle] = useState(lens.title);
  const [mode, setMode] = useState<"edit" | "read" | "diff">("read");
  const [confirmReset, setConfirmReset] = useState(false);
  useEffect(() => {
    setText(lens.rubric);
    setTitle(lens.title);
  }, [lens.id, lens.rubric, lens.title]);
  const dirty = text !== lens.rubric || title !== lens.title;
  const tooLong = text.length > MAX_CHARS;
  const save = useAction(
    async () => {
      await api.put(`/api/lenses/${encodeURIComponent(lens.id)}`, { rubric: text, title, applies: lens.applies === "ui" ? "ui" : "always", ...(lens.basedOn ? { basedOn: lens.basedOn } : {}) });
    },
    { success: t.t("web.lenses.saved"), error: (e) => lensError(t, e), invalidate: ["/api/lenses", "/api/skills"] },
  );
  const revert = useAction(
    async () => {
      await api.del(`/api/lenses/${encodeURIComponent(lens.id)}`);
    },
    { success: lens.builtin ? t.t("web.lenses.reverted") : t.t("web.lenses.deleted"), error: (e) => lensError(t, e), invalidate: ["/api/lenses", "/api/skills"] },
  );
  const copy = useAction(
    async () => {
      const to = copyId(lens.id, taken);
      await api.post(`/api/lenses/${encodeURIComponent(lens.id)}/duplicate`, { to });
      return to;
    },
    { success: t.t("web.lenses.duplicated"), error: (e) => lensError(t, e), invalidate: ["/api/lenses", "/api/skills"] },
  );
  const doSave = async () => (await save.run()) !== undefined;
  useUnsavedGuard(dirty, {
    label: t.t("web.nav.lenses"),
    save: doSave,
    discard: () => {
      setText(lens.rubric);
      setTitle(lens.title);
    },
  });
  const diff = useMemo(() => diffLines(lens.factory?.rubric ?? lens.rubric, text), [lens.factory, lens.rubric, text]);
  const exportFile = async () => {
    try {
      const r = await api.get<{ fileName: string; text: string }>(`/api/lenses/${encodeURIComponent(lens.id)}/export`);
      const url = URL.createObjectURL(new Blob([r.text], { type: "text/markdown" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = r.fileName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      toast.warn(lensError(t, e));
    }
  };
  return (
    <Card
      title={lens.title}
      actions={
        <span className="row">
          <UnsavedBadge dirty={dirty} />
          <Pill tone={lens.source === "user" ? "accent" : "neutral"}>{sourceLabel(t, lens)}</Pill>
        </span>
      }
    >
      <p className="muted small">{t.t(lens.applies === "ui" ? "web.lenses.appliesUi" : "web.lenses.appliesAlways")}</p>
      <div className="segmented" role="tablist" aria-label={t.t("web.lenses.view")}>
        {(["read", "edit", ...(lens.factory ? (["diff"] as const) : [])] as const).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} className={mode === m ? "on" : ""} onClick={() => setMode(m)}>
            {t.t(`web.lenses.mode.${m}`)}
          </button>
        ))}
      </div>
      {mode === "read" && <Rendered text={text} />}
      {mode === "edit" && (
        <div className="stack">
          <label>
            <span className="muted small">{t.t("web.lenses.titleField")}</span>
            <input value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label>
            <span className="muted small">{t.t("web.lenses.rubricField")}</span>
            <textarea className="mono" rows={18} value={text} aria-describedby={`count-${lens.id}`} onChange={(e) => setText(e.target.value)} />
          </label>
          <p id={`count-${lens.id}`} className={tooLong ? "bad small" : "muted small"} role="status">
            {t.t("web.lenses.counter", { count: text.length.toLocaleString(t.locale), max: MAX_CHARS.toLocaleString(t.locale) })}
          </p>
          {lens.builtin && <p className="muted small">{t.t("web.lenses.editBuiltinNote")}</p>}
        </div>
      )}
      {mode === "diff" && (
        <div>
          <p className="muted small">{t.t("web.lenses.diffIntro")}</p>
          {!changed(diff) ? (
            <Empty>{t.t("web.lenses.noDiff")}</Empty>
          ) : (
            <pre className="mono small diff">
              {diff.map((l, n) => (
                <div key={n} className={l.kind === "add" ? "diff-add" : l.kind === "del" ? "diff-del" : undefined}>
                  <span aria-hidden="true">{l.kind === "add" ? "+ " : l.kind === "del" ? "- " : "  "}</span>
                  <span className="sr">{t.t(`web.lenses.diff.${l.kind}`)}</span>
                  {l.text}
                </div>
              ))}
            </pre>
          )}
        </div>
      )}
      <div className="row dialog-actions">
        <button className="primary" disabled={!dirty || tooLong || text.trim() === "" || save.busy || !!save.blocked} title={save.blocked} onClick={() => void doSave()}>
          {t.t("web.lenses.save")}
        </button>
        {lens.source === "user" && (
          <button className={lens.builtin ? "" : "danger"} disabled={revert.busy} onClick={() => setConfirmReset(true)}>
            {lens.builtin ? t.t("web.lenses.backToFactory") : t.t("web.lenses.delete")}
          </button>
        )}
        <button disabled={copy.busy} onClick={async () => { const to = await copy.run(); if (to) navigate({ page: "lenses", param: to }); }}>
          {t.t("web.lenses.duplicate")}
        </button>
        {lens.source === "user" && <button onClick={() => void exportFile()}>{t.t("web.lenses.export")}</button>}
        {dirty && (
          <button
            onClick={() => {
              setText(lens.rubric);
              setTitle(lens.title);
              onDone();
            }}
          >
            {t.t("web.lenses.cancel")}
          </button>
        )}
      </div>
      {confirmReset && (
        <ConfirmDialog
          title={lens.builtin ? t.t("web.lenses.backToFactory") : t.t("web.lenses.delete")}
          confirm={lens.builtin ? t.t("web.lenses.backToFactory") : t.t("web.lenses.delete")}
          keep={t.t("web.lenses.keep")}
          danger={!lens.builtin}
          onConfirm={async () => {
            setConfirmReset(false);
            await revert.run();
          }}
          onCancel={() => setConfirmReset(false)}
        >
          <p>{lens.builtin ? t.t("web.lenses.backToFactoryBody") : t.t("web.lenses.deleteBody")}</p>
        </ConfirmDialog>
      )}
    </Card>
  );
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState<string | undefined>();
  const [preview, setPreview] = useState<LensImportPreview | undefined>();
  const [problem, setProblem] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);
  const check = async () => {
    setBusy(true);
    setProblem(undefined);
    setPreview(undefined);
    try {
      setPreview(await api.post<LensImportPreview>("/api/lenses/import", { text, ...(fileName ? { fileName } : {}) }));
    } catch (e) {
      setProblem(lensError(t, e));
    } finally {
      setBusy(false);
    }
  };
  const confirm = useAction(
    async () => {
      await api.post("/api/lenses/import", { text, ...(fileName ? { fileName } : {}), confirm: true });
    },
    { success: t.t("web.lenses.imported"), error: (e) => lensError(t, e), invalidate: ["/api/lenses", "/api/skills"] },
  );
  return (
    <Dialog
      title={t.t("web.lenses.import")}
      onClose={onClose}
      actions={
        <>
          {preview ? (
            <button
              className="primary"
              disabled={confirm.busy}
              onClick={async () => {
                if ((await confirm.run()) !== undefined) onClose();
              }}
            >
              {preview.replaces ? t.t("web.lenses.importReplace") : t.t("web.lenses.importCreate")}
            </button>
          ) : (
            <button className="primary" disabled={busy || text.trim() === ""} onClick={() => void check()}>
              {t.t("web.lenses.importCheck")}
            </button>
          )}
          <button onClick={onClose}>{t.t("web.lenses.cancel")}</button>
        </>
      }
    >
      <div className="stack">
        <label>
          <span className="muted small">{t.t("web.lenses.importFile")}</span>
          <input
            type="file"
            accept=".md,text/markdown,text/plain"
            onChange={async (e) => {
              const f = e.target.files?.[0];
              if (!f) return;
              if (f.size > MAX_CHARS * 4) return setProblem(t.t("web.lenses.error.too-long"));
              setFileName(f.name);
              setText(await f.text());
              setPreview(undefined);
              setProblem(undefined);
            }}
          />
        </label>
        <label>
          <span className="muted small">{t.t("web.lenses.importPaste")}</span>
          <textarea
            className="mono"
            rows={8}
            data-autofocus
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPreview(undefined);
            }}
          />
        </label>
        <div role="status">
          {problem && <p className="bad">{problem}</p>}
          {preview && (
            <div>
              <p>
                <strong>{preview.lens.title}</strong> <span className="mono small muted">{preview.id}</span>
              </p>
              <p className="muted small">{preview.replaces === "builtin" ? t.t("web.lenses.willReplaceBuiltin") : preview.replaces === "yours" ? t.t("web.lenses.willReplaceYours") : t.t("web.lenses.willCreate")}</p>
              <pre className="mono small">{preview.lens.rubric.split("\n").slice(0, 8).join("\n")}</pre>
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}

interface ResetPlanView {
  plan: { changes: { key: string; from: unknown; to: unknown }[] };
}

const said = (v: unknown) => (v === null || v === undefined ? "-" : Array.isArray(v) ? v.join(", ") : String(v));

/** Shows what "back to recommended" would change before it does anything, and says a copy is kept. */
function ResetLenses({ onClose }: { onClose: () => void }) {
  const t = useT();
  const [asked] = useState(() => `lenses-reset-plan-${Date.now()}`);
  const plan = useResource<ResetPlanView>(asked, () => api.post<ResetPlanView>("/api/reset", { scope: "lenses" }));
  const apply = useAction(
    async () => {
      await api.post("/api/reset", { scope: "lenses", confirm: true });
    },
    { success: t.t("web.lenses.resetDone"), error: (e) => lensError(t, e), invalidate: ["/api/settings", "/api/lenses", "/api/skills"] },
  );
  const changes = plan.data?.plan.changes;
  return (
    <ConfirmDialog
      title={t.t("web.lenses.resetTitle")}
      confirm={t.t("web.lenses.reset")}
      keep={t.t("web.lenses.keep")}
      onConfirm={async () => {
        if (!changes?.length) return onClose();
        if ((await apply.run()) !== undefined) onClose();
      }}
      onCancel={onClose}
    >
      {plan.error !== undefined && !changes ? (
        <ErrorState error={plan.error} onRetry={() => void plan.reload()} />
      ) : !changes ? (
        <Skeleton lines={2} />
      ) : changes.length === 0 ? (
        <p>{t.t("web.reset.none")}</p>
      ) : (
        <>
          <p>{t.t("web.lenses.resetBody")}</p>
          <ul className="reset-list">
            {changes.map((c) => (
              <li key={c.key}>{c.key.startsWith("lens:") ? t.t("web.lenses.resetRemoves", { id: c.key.slice(5) }) : t.t("web.reset.change", { name: c.key, from: said(c.from), to: said(c.to) })}</li>
            ))}
          </ul>
        </>
      )}
    </ConfirmDialog>
  );
}

export function LensesPage() {
  const t = useT();
  const route = useRoute();
  const view = useResource<LensesView>("/api/lenses");
  const settings = useResource<{ values: Record<string, unknown> }>("/api/settings");
  const [importing, setImporting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const data = view.data;
  const profile = (settings.data?.values["review.profile"] as ReviewProfile | undefined) ?? "standard";
  const selectedId = route.param ?? data?.lenses[0]?.id;
  const selected = data?.lenses.find((l) => l.id === selectedId);
  const agents = data ? groupLenses(data.enabled, profile).length : undefined;
  const setEnabled = useAction(
    async (next: string[]) => {
      await api.patch("/api/settings", { values: { "review.lenses": next } });
    },
    { success: t.t("web.lenses.switched"), error: (e) => lensError(t, e), invalidate: ["/api/settings", "/api/lenses"], key: () => "enabled" },
  );
  return (
    <>
      <SectionHead title={t.t("web.nav.lenses")} actions={
          <span className="row">
            <button onClick={() => setResetting(true)}>{t.t("web.lenses.reset")}</button>
            <button onClick={() => setImporting(true)}>{t.t("web.lenses.import")}</button>
          </span>
        } />
      <p className="muted">{t.t("web.lenses.intro")}</p>
      {view.error !== undefined && !data ? (
        <ErrorState error={view.error} onRetry={() => void view.reload()} />
      ) : !data ? (
        <Skeleton rows={6} />
      ) : (
        <>
          <p role="status" className="small">
            {agents === undefined ? "" : t.tp("web.lenses.cost", agents)} <span className="muted">{t.t(`web.lenses.profile.${profile}`)}</span>
          </p>
          {data.skipped.length > 0 && (
            <p className="warn small" role="alert">
              {t.t("web.lenses.skipped", { list: data.skipped.map((s) => `${s.id} (${s.error})`).join(", ") })}
            </p>
          )}
          <div className="split">
            <Card title={t.t("web.lenses.list")}>
              <ul className="plain" aria-label={t.t("web.lenses.list")}>
                {data.lenses.map((l) => {
                  const on = data.enabled.includes(l.id);
                  return (
                    <li key={l.id} className="row between">
                      <a href={`#/lenses/${encodeURIComponent(l.id)}`} aria-current={l.id === selectedId ? "page" : undefined}>
                        <strong>{l.title}</strong>
                        <span className="muted small"> · {sourceLabel(t, l)}</span>
                      </a>
                      <Toggle
                        checked={on}
                        label={t.t("web.lenses.runs", { name: l.title })}
                        onChange={(v) => {
                          const next = toggled(data.lenses.map((x) => x.id), data.enabled, l.id, v);
                          if (!next) return void toast.warn(t.t("web.lenses.lastOne"));
                          void setEnabled.run(next);
                        }}
                      />
                    </li>
                  );
                })}
              </ul>
            </Card>
            {selected ? <Editor key={selected.id} lens={selected} taken={data.lenses.map((l) => l.id)} onDone={() => void view.reload()} /> : <Empty>{t.t("web.lenses.none")}</Empty>}
          </div>
          <p className="muted small">{t.t("web.lenses.repoNote", { dir: data.dir })}</p>
        </>
      )}
      {resetting && <ResetLenses onClose={() => setResetting(false)} />}
      {importing && <ImportDialog onClose={() => setImporting(false)} />}
    </>
  );
}
