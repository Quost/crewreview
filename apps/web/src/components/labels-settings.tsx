import { useEffect, useMemo, useRef, useState } from "react";
import { SEVERITIES, type Severity } from "@crewreview/core/model";
import { SEVERITY_STYLES, cleanLabels, iconProblem, labelProblem, mergeLabels, type LabelEntry, type LabelOverrides, type SeverityStyle } from "@crewreview/core/labels";
import { flatten, sameDraft } from "@crewreview/core/draft";
import type { Translator } from "@crewreview/i18n";
import { api, ApiError, getDefaults, unreachable, type Repo } from "../api.ts";
import { useResource } from "../data/resource.ts";
import { errorText } from "../errors.ts";
import { UnsavedBadge, useUnsavedGuard } from "../guard.tsx";
import { lensName, useT } from "../i18n.ts";
import { Card } from "./card.tsx";
import { ResetButton, ResetDialog, type ResetRow } from "./reset.tsx";
import type { ResetSignal } from "./settings-card.tsx";
import { ErrorState, Skeleton } from "./states.tsx";

/** The lenses a finding can be filed under (a repository's own lens can be added by its id). */
export const CATEGORIES = ["correctness", "contracts", "security", "architecture", "tests", "ui", "docs"] as const;

interface Preview {
  summary: string;
  findings: { severity: Severity; heading: string }[];
}

type Scope = { kind: "global" } | { kind: "repo"; id: string; language?: string };

interface LabelState {
  style: string;
  labels: LabelOverrides;
}

/**
 * What going from `now` to `target` would change in "How comments look": the style, then each icon or name that is
 * set and would go back to the default (`unset` says what that reads as: "default", or "follow global" in a repository).
 */
export function labelChanges(t: Translator, now: LabelState, target: LabelState, unset = t.t("web.reset.byDefault")): ResetRow[] {
  const styleName = (x: string) => (x === "follow" ? t.t("web.reset.follow") : t.t(`web.labels.style.${x}` as never));
  const rows: ResetRow[] = [];
  if (now.style !== target.style) rows.push({ label: t.t("web.labels.style"), from: styleName(now.style), to: styleName(target.style) });
  const was = flatten(cleanLabels(now.labels));
  const want = flatten(cleanLabels(target.labels));
  for (const [key, value] of Object.entries(was)) {
    if (want[key] === value) continue;
    const [kind, id, field] = key.split(".") as ["severity" | "category", string, "icon" | "label"];
    const who = kind === "severity" ? t.t(`severity.${id}` as never) : lensName(t, id);
    rows.push({ label: `${who} · ${t.t(field === "icon" ? "web.labels.icon" : "web.labels.name")}`, from: String(value), to: want[key] === undefined ? unset : String(want[key]) });
  }
  return rows;
}

/** `**bold**` in a posted line, shown as bold text; nothing else is interpreted. */
function Bold({ text }: { text: string }) {
  return (
    <>
      {text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith("**") && part.endsWith("**") ? <strong key={i}>{part.slice(2, -2)}</strong> : <span key={i}>{part}</span>))}
    </>
  );
}

/**
 * "How comments look": the icon and name of each severity and category, with a live preview of what is posted.
 * Global (config.toml) or one repository's own, which follows the global ones where it says nothing.
 */
export function LabelsSettings({ scope, resetAll }: { scope: Scope; resetAll?: ResetSignal }) {
  const t = useT();
  const repo = scope.kind === "repo";
  // What is saved, to know whether there is anything to save, and (for a repository) what the global settings say.
  const settings = useResource<{ values: Record<string, unknown>; labels: LabelOverrides }>("/api/settings");
  const repos = useResource<Repo[]>(repo ? "/api/repos" : null);
  const global = useMemo(() => ({ style: String(settings.data?.values["review.severityStyle"] ?? "crewreview") as SeverityStyle, labels: settings.data?.labels ?? {} }), [settings.data]);
  const mine = scope.kind === "repo" ? repos.data?.find((x) => x.id === scope.id) : undefined;
  const saved = useMemo<{ style: SeverityStyle | "follow"; labels: LabelOverrides } | undefined>(
    () => (!settings.data ? undefined : scope.kind === "global" ? global : !repos.data ? undefined : { style: (mine?.review.severityStyle ?? "follow") as SeverityStyle | "follow", labels: mine?.review.labels ?? {} }),
    [settings.data, repos.data, global, mine, scope.kind],
  );
  const savedKey = JSON.stringify(saved ?? null);
  const [style, setStyle] = useState<SeverityStyle | "follow">(repo ? "follow" : "crewreview");
  const [draft, setDraft] = useState<LabelOverrides>({});
  const [preview, setPreview] = useState<Preview | { failed: unknown } | undefined>();
  const [state, setState] = useState<{ ok?: string; bad?: string }>({});
  const [busy, setBusy] = useState(false);
  const [extra, setExtra] = useState("");
  const [asking, setAsking] = useState<{ rows: ResetRow[]; to: LabelState } | undefined>();

  /** Puts the form back to what is saved. */
  const load = () => {
    if (!saved) return;
    setStyle(saved.style);
    setDraft(saved.labels);
  };
  // The form follows what is saved (a change made elsewhere shows here) unless you are editing it.
  const base = useRef<typeof saved>(undefined);
  useEffect(() => {
    if (!saved) return;
    const was = base.current;
    base.current = saved;
    if (!was || sameDraft({ style, labels: cleanLabels(draft) }, { style: was.style, labels: cleanLabels(was.labels) })) load();
  }, [savedKey]);

  const effectiveStyle: SeverityStyle = style === "follow" ? global.style : style;
  const effective = useMemo(() => (repo ? mergeLabels(global.labels, cleanLabels(draft)) : cleanLabels(draft)), [repo, global, draft]);

  // What is typed, checked the way the daemon checks it, so a wrong icon is said before it is saved.
  const problem = (id: string, field: "icon" | "label", value: string | undefined): string | undefined => {
    if (!value?.trim()) return undefined;
    const p = field === "icon" ? iconProblem(value) : labelProblem(value);
    return p ? t.t(`web.labels.problem.${p}` as never, { max: field === "icon" ? 8 : 40 }) : undefined;
  };
  const entries: [string, string, "icon" | "label", string | undefined][] = [
    ...SEVERITIES.flatMap((s) => (["icon", "label"] as const).map((f) => [`severity.${s}`, s, f, draft.severity?.[s]?.[f]] as [string, string, "icon" | "label", string | undefined])),
    ...Object.entries(draft.category ?? {}).flatMap(([id, e]) => (["icon", "label"] as const).map((f) => [`category.${id}`, id, f, e[f]] as [string, string, "icon" | "label", string | undefined])),
  ];
  const invalid = entries.some(([, id, f, v]) => problem(id, f, v));

  // A live preview: the daemon renders it with the same code that writes the comments.
  useEffect(() => {
    if (invalid) return;
    const handle = setTimeout(() => {
      api.post<Preview>("/api/labels/preview", { style: effectiveStyle, labels: effective, language: scope.kind === "repo" ? scope.language : undefined }).then(setPreview, (failed: unknown) => setPreview({ failed }));
    }, 200);
    return () => clearTimeout(handle);
  }, [effectiveStyle, JSON.stringify(effective), invalid]);

  const set = (kind: "severity" | "category", id: string, field: "icon" | "label", value: string) =>
    setDraft((d) => {
      const bucket = { ...(d[kind] as Record<string, LabelEntry> | undefined) };
      bucket[id] = { ...bucket[id], [field]: value };
      return { ...d, [kind]: bucket } as LabelOverrides;
    });

  const changed = !!saved && !sameDraft({ style, labels: cleanLabels(draft) }, { style: saved.style, labels: cleanLabels(saved.labels) });
  const save = async (): Promise<boolean> => {
    setBusy(true);
    setState({});
    const clean = cleanLabels(draft);
    try {
      if (scope.kind === "repo") {
        await api.patch(`/api/repos/${scope.id}`, { review: { severityStyle: style === "follow" ? null : style, labels: Object.keys(clean).length ? clean : null } });
      } else {
        // One line per icon and name; the ones left empty (or reset) go back to their default.
        const values: Record<string, string | null> = { "review.severityStyle": style };
        const cats = new Set<string>([...CATEGORIES, ...Object.keys(saved?.labels.category ?? {}), ...Object.keys(draft.category ?? {})]);
        for (const s of SEVERITIES) for (const f of ["icon", "label"] as const) values[`review.labels.severity.${s}.${f}`] = clean.severity?.[s]?.[f] ?? null;
        for (const c of cats) for (const f of ["icon", "label"] as const) values[`review.labels.category.${c}.${f}`] = clean.category?.[c]?.[f] ?? null;
        await api.patch("/api/settings", { values });
      }
      setState({ ok: t.t("web.labels.saved") });
      await Promise.all([settings.reload(), repo ? repos.reload() : undefined]);
      return true;
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setState({ bad: unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: b?.error ?? String(err) }) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  useUnsavedGuard(changed, { label: repo ? `${t.t("web.labels.title")} (${scope.id})` : t.t("web.labels.title"), save, discard: load });
  /** What the recommended defaults are here: the style and labels the settings start with, or (for a repository) following the global ones. */
  const target = (d: { values: Record<string, unknown>; labels: LabelOverrides }): LabelState => (repo ? { style: "follow", labels: {} } : { style: String(d.values["review.severityStyle"]), labels: d.labels });
  const fill = (to: LabelState) => {
    setStyle(to.style as SeverityStyle | "follow");
    setDraft(to.labels);
    setState({});
  };
  useEffect(() => {
    if (resetAll && !repo) fill(target(resetAll.defaults));
  }, [resetAll?.n]);
  const askReset = async () => {
    try {
      const to = target(await getDefaults());
      setAsking({ rows: labelChanges(t, { style, labels: draft }, to, repo ? t.t("web.reset.follow") : undefined), to });
    } catch {
      setState({ bad: t.t("web.setup.unreachable") });
    }
  };
  const addCategory = () => {
    const id = extra.trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)) return;
    set("category", id, "label", draft.category?.[id]?.label ?? "");
    setExtra("");
  };
  const customCategories = Object.keys(draft.category ?? {}).filter((id) => !(CATEGORIES as readonly string[]).includes(id));

  const field = (kind: "severity" | "category", id: string, f: "icon" | "label", placeholder: string, disabled = false) => {
    const value = (draft[kind] as Record<string, LabelEntry> | undefined)?.[id]?.[f] ?? "";
    const bad = problem(id, f, value);
    const name = `${kind === "severity" ? t.t(`severity.${id}` as never) : lensName(t, id)} · ${t.t(f === "icon" ? "web.labels.icon" : "web.labels.name")}`;
    return (
      <input
        className={`mono ${bad ? "invalid" : ""}`}
        style={{ width: f === "icon" ? "6em" : "14em" }}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={name}
        aria-invalid={bad ? true : undefined}
        title={bad}
        spellCheck={false}
        onChange={(e) => set(kind, id, f, e.target.value)}
      />
    );
  };
  const styleLabel = (x: SeverityStyle | "follow") => (x === "follow" ? t.t("web.criteria.follow", { value: t.t(`web.labels.style.${global.style}`) }) : t.t(`web.labels.style.${x}`));
  const icons = (s: Severity) => ({ crewreview: { blocker: "🔴", major: "🟠", minor: "🟡", nit: "⚪" }, signs: { blocker: "⛔", major: "⚠", minor: "⚠", nit: "💅" } })[effectiveStyle === "custom" ? "crewreview" : effectiveStyle][s];
  const custom = effectiveStyle === "custom";

  const loadError = settings.error ?? repos.error;
  if (!saved) {
    return (
      <Card title={t.t("web.labels.title")}>
        {loadError !== undefined ? <ErrorState error={loadError} onRetry={() => void Promise.all([settings.reload(), repo ? repos.reload() : undefined])} /> : <Skeleton lines={4} />}
      </Card>
    );
  }

  return (
    <Card title={t.t("web.labels.title")}>
      <div className="settings-form">
        <p className="muted small">{t.t(repo ? "web.labels.repoHint" : "web.labels.hint")}</p>
        <div className="field-wrap">
          <label className="field">
            <span>{t.t("web.labels.style")}</span>
            <select value={style} onChange={(e) => setStyle(e.target.value as SeverityStyle | "follow")} aria-describedby="help-label-style">
              {[...(repo ? (["follow"] as const) : []), ...SEVERITY_STYLES].map((x) => (
                <option key={x} value={x}>
                  {styleLabel(x)}
                </option>
              ))}
            </select>
          </label>
          <p id="help-label-style" className="muted small field-help">
            {t.t("web.labels.styleHelp")}
          </p>
        </div>
        <fieldset>
          <legend>{t.t("web.labels.severities")}</legend>
          <p className="muted small">{custom ? t.t("web.labels.severitiesHelp") : t.t("web.labels.severitiesOff")}</p>
          {SEVERITIES.map((s) => (
            <div key={s} className="field-wrap">
              <div className="field">
                <span>{t.t(`severity.${s}`)}</span>
                <span className="row">
                  {field("severity", s, "icon", icons(s), !custom)}
                  {field("severity", s, "label", t.t(`severity.${s}`), !custom)}
                </span>
              </div>
            </div>
          ))}
        </fieldset>
        <fieldset>
          <legend>{t.t("web.labels.categories")}</legend>
          <p className="muted small">{t.t("web.labels.categoriesHelp")}</p>
          {[...CATEGORIES, ...customCategories].map((c) => (
            <div key={c} className="field-wrap">
              <div className="field">
                <span>{lensName(t, c)}</span>
                <span className="row">
                  {field("category", c, "icon", t.t("web.labels.noIcon"))}
                  {field("category", c, "label", lensName(t, c))}
                </span>
              </div>
            </div>
          ))}
          <div className="add">
            <input className="mono" value={extra} onChange={(e) => setExtra(e.target.value)} placeholder={t.t("web.labels.addPlaceholder")} aria-label={t.t("web.labels.add")} spellCheck={false} autoCapitalize="off" onKeyDown={(e) => e.key === "Enter" && (e.preventDefault(), addCategory())} />
            <button type="button" className="btn ghost" onClick={addCategory} disabled={!/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(extra.trim())}>
              {t.t("web.labels.add")}
            </button>
          </div>
        </fieldset>
        <fieldset aria-live="polite">
          <legend>{t.t("web.labels.preview")}</legend>
          {invalid ? (
            <p className="notice warn">{t.t("web.labels.fix")}</p>
          ) : preview && "failed" in preview ? (
            <p className="notice warn">{t.t("web.labels.previewFailed", { error: errorText(t, preview.failed) })}</p>
          ) : preview ? (
            <>
              <p className="muted small">{t.t("web.labels.previewFinding")}</p>
              {preview.findings.map((f) => (
                <p key={f.severity}>
                  <Bold text={f.heading} />
                </p>
              ))}
              <p className="muted small">{t.t("web.labels.previewSummary")}</p>
              <p>
                <Bold text={preview.summary} />
              </p>
            </>
          ) : (
            <p className="muted small">{t.t("web.loading")}</p>
          )}
          <p className="muted small">{t.t("web.labels.markersNote")}</p>
        </fieldset>
        <div className="row">
          <button type="button" className="btn primary" disabled={busy || invalid || !changed} onClick={() => void save()}>
            {t.t("web.settings.save")}
          </button>
          <UnsavedBadge dirty={changed} />
          <ResetButton what={t.t("web.labels.title")} onClick={askReset} />
          {changed && (
            <button type="button" className="btn ghost" onClick={load}>
              {t.t("web.settings.undo")}
            </button>
          )}
        </div>
        {state.ok && <p className="notice ok">{state.ok}</p>}
        {state.bad && <p className="notice bad">{state.bad}</p>}
      </div>
      {asking && (
        <ResetDialog
          title={t.t("web.reset.titleSection", { section: t.t("web.labels.title") })}
          rows={asking.rows}
          onConfirm={() => (fill(asking.to), setAsking(undefined))}
          onCancel={() => setAsking(undefined)}
        />
      )}
    </Card>
  );
}
