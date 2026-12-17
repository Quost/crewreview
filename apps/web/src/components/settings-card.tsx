import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Translator } from "@crewreview/i18n";
import { WORK_ORDERS } from "@crewreview/core/order";
import { CI_REQUIREMENTS, CONFLICT_POLICIES, REVIEW_TRIGGERS } from "@crewreview/core/eligibility";
import { changesTo, sameDraft } from "@crewreview/core/draft";
import { api, ApiError, getDefaults, unreachable, type Defaults, type HostAccess } from "../api.ts";
import { useResource } from "../data/resource.ts";
import { toast } from "../data/toasts.ts";
import { UnsavedBadge, useUnsavedGuard } from "../guard.tsx";
import { useT } from "../i18n.ts";
import { Card, SectionHead } from "./card.tsx";
import { Toggle } from "./controls.tsx";
import { ResetButton, ResetDialog, type ResetRow } from "./reset.tsx";
import { ErrorState, Skeleton } from "./states.tsx";
import { REQUEST_SELF } from "@crewreview/core/review-request";
import type { LabelOverrides } from "@crewreview/core/labels";
import { labelChanges, LabelsSettings } from "./labels-settings.tsx";
import { styleChanges } from "./review-style.tsx";

type Values = Record<string, string | number | boolean | null>;
interface Settings {
  values: Values;
  labels?: LabelOverrides;
  harnesses: string[];
  configPath?: string;
  desktop: { autostart: boolean | null } | null;
}

type Kind = "ci" | "conflicts" | "trigger" | "label" | "duration" | "minutes" | "count" | "count?" | "limit" | "hours" | "flag" | "flag?" | "text?" | "format?" | "harness" | "harness?" | "order" | "requestSelf";
interface Field {
  key: string;
  kind: Kind;
  label: string;
  help?: string;
}

/** The sections of the form, each with the settings it holds. */
function sectionsOf(t: Translator, askNote: string): { id: string; title: string; note?: string; fields: Field[] }[] {
  return [
    {
      id: "schedule",
      title: t.t("web.settings.schedule"),
      fields: [
        { key: "schedule.interval", kind: "duration", label: t.t("web.settings.interval"), help: t.t("web.settings.help.interval") },
        { key: "schedule.offHoursInterval", kind: "duration", label: t.t("web.settings.offHours"), help: t.t("web.settings.help.offHours") },
        { key: "schedule.peakHours", kind: "hours", label: t.t("web.limits.peak"), help: t.t("web.settings.help.peak") },
        { key: "attend.maxPerCycle", kind: "count", label: t.t("web.settings.answersPerCycle"), help: t.t("web.settings.help.answersPerCycle") },
        { key: "schedule.keepAwake", kind: "flag", label: t.t("web.settings.keepAwake"), help: t.t("web.settings.help.keepAwake") },
      ],
    },
    {
      id: "criteria",
      title: t.t("web.criteria.title"),
      note: [t.t("web.settings.criteriaHint"), t.t("web.criteria.perRepoNote"), askNote].filter(Boolean).join(" "),
      fields: [
        { key: "review.trigger", kind: "trigger", label: t.t("web.criteria.trigger"), help: t.t("web.settings.help.trigger") },
        { key: "review.askLabel", kind: "label", label: t.t("web.criteria.askLabel"), help: t.t("web.settings.help.askLabel") },
        { key: "review.ci", kind: "ci", label: t.t("web.criteria.ci"), help: t.t("web.settings.help.ci") },
        { key: "review.conflicts", kind: "conflicts", label: t.t("web.criteria.conflicts"), help: t.t("web.settings.help.conflicts") },
        { key: "review.settle", kind: "duration", label: t.t("web.settings.settle"), help: t.t("web.settings.help.settle") },
        { key: "review.ciMaxWait", kind: "duration", label: t.t("web.limits.ciWait"), help: t.t("web.settings.help.ciWait") },
        { key: "review.maxFailures", kind: "count", label: t.t("web.settings.maxFailures"), help: t.t("web.settings.help.maxFailures") },
        { key: "schedule.order", kind: "order", label: t.t("web.settings.order"), help: t.t("web.settings.help.order") },
      ],
    },
    {
      id: "limits",
      title: t.t("web.settings.limits"),
      fields: [
        { key: "limits.dailyRuns", kind: "count?", label: t.t("web.settings.dailyRuns"), help: t.t("web.settings.help.dailyRuns") },
        { key: "limits.fullTimeout", kind: "duration", label: t.t("web.limits.full"), help: t.t("web.settings.help.full") },
        { key: "limits.maxDiffLines", kind: "count", label: t.t("web.limits.maxDiff"), help: t.t("web.settings.help.maxDiff") },
        { key: "task.maxTurns", kind: "count", label: t.t("web.settings.taskTurns"), help: t.t("web.settings.help.taskTurns") },
        { key: "task.maxReviewRounds", kind: "limit", label: t.t("web.settings.taskRounds"), help: t.t("web.settings.help.taskRounds") },
      ],
    },
    {
      id: "reviews",
      title: t.t("web.settings.reviews"),
      fields: [
        { key: "harness.default", kind: "harness", label: t.t("web.settings.reviewer"), help: t.t("web.settings.help.reviewer") },
        { key: "harness.verifier", kind: "harness?", label: t.t("web.settings.verifier"), help: t.t("web.settings.help.verifier") },
        { key: "attend.quiet", kind: "duration", label: t.t("web.settings.quiet"), help: t.t("web.settings.help.quiet") },
        { key: "attend.stackPatience", kind: "duration", label: t.t("web.settings.stackPatience"), help: t.t("web.settings.help.stackPatience") },
        { key: "review.policy.allowApprove", kind: "flag", label: t.t("web.limits.approve"), help: t.t("web.settings.help.approve") },
        { key: "review.policy.requireTrusted", kind: "flag", label: t.t("web.settings.requireTrusted"), help: t.t("web.settings.help.requireTrusted") },
        { key: "review.policy.requireVerifier", kind: "flag", label: t.t("web.settings.requireVerifier"), help: t.t("web.settings.help.requireVerifier") },
        { key: "review.policy.approveMaxChangedLines", kind: "count", label: t.t("web.settings.approveMaxLines"), help: t.t("web.settings.help.approveMaxLines") },
        { key: "review.askUnconfirmed", kind: "flag", label: t.t("web.settings.askUnconfirmed"), help: t.t("web.settings.help.askUnconfirmed") },
        { key: "attend.validateTimeout", kind: "duration", label: t.t("web.settings.validateTimeout"), help: t.t("web.settings.help.validateTimeout") },
        { key: "review.requestSelf", kind: "requestSelf", label: t.t("web.settings.requestSelf"), help: t.t("web.settings.help.requestSelf") },
      ],
    },
    {
      id: "stats",
      title: t.t("web.settings.stats"),
      fields: [
        { key: "stats.minutesPerReview", kind: "minutes", label: t.t("web.settings.minutesPerReview"), help: t.t("web.settings.help.minutesPerReview") },
        { key: "stats.minutesPerReply", kind: "minutes", label: t.t("web.settings.minutesPerReply"), help: t.t("web.settings.help.minutesPerReply") },
        { key: "stats.minutesPerFix", kind: "minutes", label: t.t("web.settings.minutesPerFix"), help: t.t("web.settings.help.minutesPerFix") },
        { key: "stats.minutesPerConflict", kind: "minutes", label: t.t("web.settings.minutesPerConflict"), help: t.t("web.settings.help.minutesPerConflict") },
      ],
    },
    {
      id: "git",
      title: t.t("web.settings.git"),
      fields: [
        { key: "git.name", kind: "text?", label: t.t("web.settings.gitName"), help: t.t("web.settings.help.gitName") },
        { key: "git.email", kind: "text?", label: t.t("web.settings.gitEmail"), help: t.t("web.settings.help.gitEmail") },
        { key: "git.signingKey", kind: "text?", label: t.t("web.settings.gitSigningKey"), help: t.t("web.settings.help.gitSigningKey") },
        { key: "git.gpgFormat", kind: "format?", label: t.t("web.settings.gitFormat"), help: t.t("web.settings.help.gitFormat") },
        { key: "git.sign", kind: "flag?", label: t.t("web.settings.gitSign"), help: t.t("web.settings.help.gitSign") },
        { key: "git.gpgProgram", kind: "text?", label: t.t("web.settings.gitProgram"), help: t.t("web.settings.help.gitProgram") },
      ],
    },
  ];
}

/** A reset of every setting on the page at once: the defaults to fill in, and which reset this is (so each part reacts once). */
export interface ResetSignal {
  n: number;
  defaults: Defaults;
}

/** What is typed and what is saved are the same setting when only an empty box differs from "not set". */
const same = (a: unknown, b: unknown) => sameDraft(a === "" ? null : a, b === "" ? null : b);

export function SettingsCard({ resetAll, onResetAll }: { resetAll?: ResetSignal; onResetAll?: (defaults: Defaults) => void }) {
  const t = useT();
  const settings = useResource<Settings>("/api/settings");
  const s = settings.data;
  const [draft, setDraft] = useState<Values>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok?: string; bad?: string; key?: string }>({});
  // The reset being asked about: what it would change, and what to do when it is confirmed.
  const [asking, setAsking] = useState<{ title: string; rows: ResetRow[]; apply: () => void } | undefined>();
  // Who the crew is on each host: that's the account a review request must name when it only reviews when asked.
  const hosts = useResource<HostAccess[]>("/api/hosts").data ?? [];

  // The form follows what is saved (a change made elsewhere shows here) unless you are editing it.
  const base = useRef<Values | undefined>(undefined);
  useEffect(() => {
    if (!s) return;
    const was = base.current;
    base.current = s.values;
    if (!was || !Object.keys(draft).some((k) => !same(draft[k], was[k]))) setDraft(s.values);
  }, [s]);

  const accounts = hosts.filter((h) => h.user).map((h) => `@${h.user} (${h.host})`);
  // With "only when asked", say who to ask: the crew's account on each host.
  const askNote = draft["review.trigger"] === "asked" && accounts.length ? t.t("web.criteria.accounts", { list: accounts.join(", ") }) : "";
  const sections = sectionsOf(t, askNote);

  // A reset of the whole page (the button above, or the one on the Limits page) fills this form too.
  useEffect(() => {
    if (!resetAll) return;
    setDraft((d) => ({ ...d, ...(Object.fromEntries(sections.flatMap((sec) => sec.fields.map((f) => [f.key, resetAll.defaults.values[f.key]] as const))) as Values) }));
    setResult({});
  }, [resetAll?.n]);

  const changedKeys = s ? Object.keys(draft).filter((k) => !same(draft[k], s.values[k])) : [];
  const dirty = changedKeys.length > 0;
  const changed = Object.fromEntries(changedKeys.map((k) => [k, draft[k]]));
  const save = async (): Promise<boolean> => {
    if (!s) return false;
    setBusy(true);
    setResult({});
    try {
      await api.patch("/api/settings", { values: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v === "" ? null : v])) });
      setResult({ ok: t.t("web.settings.saved", { path: s.configPath ?? "config.toml" }) });
      const fresh = await settings.reload();
      if (fresh) setDraft(fresh.values);
      return true;
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setResult({ bad: unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: b?.error ?? String(err) }), key: b?.key });
      return false;
    } finally {
      setBusy(false);
    }
  };
  useUnsavedGuard(dirty, { label: t.t("web.settings.title"), save, discard: () => s && setDraft(s.values) });

  if (!s) {
    return (
      <Card title={t.t("web.settings.title")}>
        {settings.error !== undefined ? <ErrorState error={settings.error} onRetry={() => void settings.reload()} /> : <Skeleton lines={6} />}
      </Card>
    );
  }

  const setApp = async (body: Record<string, unknown>) => {
    try {
      await api.patch("/api/settings", body);
      setTimeout(() => void settings.reload(), 600);
    } catch (err) {
      toast.bad(unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: String(err) }));
    }
  };
  /** A value as the page shows it, for the list a reset shows. */
  const show = (f: Field, v: unknown): string => {
    const none = t.t("web.reset.empty");
    if (f.kind === "flag") return v ? t.t("web.on") : t.t("web.off");
    if (f.kind === "flag?") return v === true ? t.t("web.on") : v === false ? t.t("web.off") : t.t("web.settings.gitSignAuto");
    if (f.kind === "ci" || f.kind === "conflicts" || f.kind === "trigger") return t.t(`web.criteria.${f.kind}.${String(v)}` as never);
    if (f.kind === "order") return t.t(`web.settings.order.${String(v)}` as never);
    if (f.kind === "requestSelf") return t.t(`web.requestSelf.${String(v)}` as never);
    if (f.kind === "format?") return v === null || v === undefined || v === "" ? t.t("web.settings.gitFormatDefault") : String(v);
    if (f.kind === "harness") return v === "auto" ? t.t("web.limits.auto") : String(v ?? none);
    if (f.kind === "harness?") return v === null || v === undefined || v === "" ? t.t("web.settings.sameAsReviewer") : String(v);
    if (f.kind === "count?") return v === null || v === undefined || v === "" ? (f.key === "limits.dailyRuns" ? t.t("web.settings.none") : t.t("web.limits.auto")) : String(v);
    return v === null || v === undefined || v === "" ? none : String(v);
  };
  /** What resetting these fields to the recommended defaults would change in the form as it is now. */
  const rowsFor = (fields: Field[], defaults: Defaults): ResetRow[] =>
    changesTo(Object.fromEntries(fields.map((f) => [f.key, draft[f.key] === "" ? null : draft[f.key]])), Object.fromEntries(fields.map((f) => [f.key, defaults.values[f.key]])))
      .map((c) => ({ f: fields.find((x) => x.key === c.key)!, from: c.from, to: c.to }))
      .map(({ f, from, to }) => ({ label: f.label, from: show(f, from), to: show(f, to) }));
  const ask = async (title: string, rows: (d: Defaults) => ResetRow[], apply: (d: Defaults) => void) => {
    try {
      const d = await getDefaults();
      setAsking({ title, rows: rows(d), apply: () => apply(d) });
    } catch (err) {
      setResult({ bad: unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: String(err) }) });
    }
  };
  const resetSection = (sec: { title: string; fields: Field[] }) =>
    ask(
      t.t("web.reset.titleSection", { section: sec.title }),
      (d) => rowsFor(sec.fields, d),
      (d) => (setDraft((x) => ({ ...x, ...(Object.fromEntries(sec.fields.map((f) => [f.key, d.values[f.key]])) as Values) })), setResult({})),
    );
  const resetEverything = () =>
    ask(
      t.t("web.reset.titleAll"),
      (d) => [
        ...sections.flatMap((sec) => rowsFor(sec.fields, d)),
        ...styleChanges(t, s.values, d),
        ...labelChanges(t, { style: String(s.values["review.severityStyle"] ?? "crewreview"), labels: s.labels ?? {} }, { style: String(d.values["review.severityStyle"]), labels: d.labels }),
      ],
      (d) => onResetAll?.(d),
    );
  const set = (key: string, v: string | number | boolean | null) => setDraft((d) => ({ ...d, [key]: v }));

  // Durations also point at the note on how to write them.
  const hintId = (f: Field) => [f.help ? `help-${f.key}` : "", f.kind === "duration" ? "help-duration" : ""].filter(Boolean).join(" ") || undefined;
  const input = (f: Field): ReactNode => {
    const v = draft[f.key];
    if (f.kind === "ci" || f.kind === "conflicts" || f.kind === "trigger") {
      const choices = f.kind === "ci" ? CI_REQUIREMENTS : f.kind === "conflicts" ? CONFLICT_POLICIES : REVIEW_TRIGGERS;
      return (
        <select value={(v as string) ?? choices[0]} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} aria-describedby={hintId(f)}>
          {choices.map((c) => (
            <option key={c} value={c}>
              {t.t(`web.criteria.${f.kind}.${c}` as never)}
            </option>
          ))}
        </select>
      );
    }
    if (f.kind === "flag") return <Toggle name={f.label} label={v ? t.t("web.on") : t.t("web.off")} checked={!!v} onChange={(x) => set(f.key, x)} describedBy={hintId(f)} />;
    if (f.kind === "order")
      return (
        <select value={(v as string) ?? "oldest"} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} aria-describedby={hintId(f)}>
          {WORK_ORDERS.map((o) => (
            <option key={o} value={o}>
              {t.t(`web.settings.order.${o}` as never)}
            </option>
          ))}
        </select>
      );
    if (f.kind === "requestSelf")
      return (
        <select value={(v as string) ?? "off"} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} aria-describedby={hintId(f)}>
          {REQUEST_SELF.map((x) => (
            <option key={x} value={x}>
              {t.t(`web.requestSelf.${x}` as never)}
            </option>
          ))}
        </select>
      );
    if (f.kind === "format?")
      return (
        <select value={(v as string) ?? ""} onChange={(e) => set(f.key, e.target.value === "" ? null : e.target.value)} aria-label={f.label} aria-describedby={hintId(f)}>
          <option value="">{t.t("web.settings.gitFormatDefault")}</option>
          {["openpgp", "ssh", "x509"].map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
      );
    if (f.kind === "flag?")
      return (
        <select value={v === true ? "on" : v === false ? "off" : ""} onChange={(e) => set(f.key, e.target.value === "" ? null : e.target.value === "on")} aria-label={f.label} aria-describedby={hintId(f)}>
          <option value="">{t.t("web.settings.gitSignAuto")}</option>
          <option value="on">{t.t("web.on")}</option>
          <option value="off">{t.t("web.off")}</option>
        </select>
      );
    if (f.kind === "harness" || f.kind === "harness?")
      return (
        <select value={(v as string) ?? ""} onChange={(e) => set(f.key, e.target.value === "" ? null : e.target.value)} aria-label={f.label} aria-describedby={hintId(f)}>
          {f.kind === "harness?" && <option value="">{t.t("web.settings.sameAsReviewer")}</option>}
          {s.harnesses.map((h) => (
            <option key={h} value={h}>
              {h === "auto" ? t.t("web.limits.auto") : h}
            </option>
          ))}
        </select>
      );
    return (
      <input
        className={`mono ${result.key === f.key ? "invalid" : ""}`}
        inputMode={f.kind.startsWith("count") || f.kind === "minutes" || f.kind === "limit" ? "numeric" : undefined}
        value={v === null || v === undefined ? "" : String(v)}
        placeholder={f.kind === "count?" ? (f.key === "limits.dailyRuns" ? t.t("web.settings.none") : t.t("web.limits.auto")) : undefined}
        onChange={(e) => set(f.key, (f.kind.startsWith("count") || f.kind === "minutes" || f.kind === "limit") && e.target.value.trim() !== "" && /^\d+$/.test(e.target.value.trim()) ? Number(e.target.value.trim()) : e.target.value)}
        aria-label={f.label}
        aria-describedby={hintId(f)}
        spellCheck={false}
      />
    );
  };

  return (
    <>
      <SectionHead title={t.t("web.settings.title")} actions={onResetAll && <button type="button" className="btn ghost" onClick={resetEverything}>{t.t("web.reset.all")}</button>} />
      <Card>
        <form className="settings-form" onSubmit={(e) => (e.preventDefault(), void save())}>
          <p className="muted small" id="help-duration">{t.t("web.settings.durationHint")}</p>
          {sections.map((sec) => (
            <fieldset key={sec.title}>
              <legend>{sec.title}</legend>
              {sec.note && <p className="muted small">{sec.note}</p>}
              <p>
                <ResetButton what={sec.title} onClick={() => resetSection(sec)} />
              </p>
              {sec.fields.map((f) => (
                <div key={f.key} className="field-wrap">
                  <label className="field">
                    <span>{f.label}</span>
                    {input(f)}
                  </label>
                  {f.help && (
                    <p id={hintId(f)} className="muted small field-help">
                      {f.help}
                    </p>
                  )}
                </div>
              ))}
            </fieldset>
          ))}
          <div className="row">
            <button className="btn primary" disabled={busy || !dirty}>
              {t.t("web.settings.save")}
            </button>
            <UnsavedBadge dirty={dirty} />
            {dirty && (
              <button type="button" className="btn ghost" onClick={() => (setDraft(s.values), setResult({}))}>
                {t.t("web.settings.undo")}
              </button>
            )}
          </div>
          {result.ok && <p className="notice ok">{result.ok}</p>}
          {result.bad && <p className="notice bad">{result.bad}</p>}
        </form>
      </Card>
      <LabelsSettings scope={{ kind: "global" }} resetAll={resetAll} />
      <Card title={t.t("web.settings.app")}>
        <div className="settings">
          <div className="setting">
            <div>
              <strong>{t.t("web.settings.autostart")}</strong>
              <p className="muted small">{s.desktop ? t.t("web.settings.autostartHint") : t.t("web.settings.autostartOnlyApp")}</p>
            </div>
            {s.desktop && <Toggle name={t.t("web.settings.autostart")} label={s.desktop.autostart ? t.t("web.on") : t.t("web.off")} checked={!!s.desktop.autostart} onChange={(on) => setApp({ autostart: on })} />}
          </div>
          <div className="setting">
            <div>
              <strong>{t.t("web.settings.updates")}</strong>
              <p className="muted small">{t.t("web.settings.updatesHint")}</p>
            </div>
            <Toggle name={t.t("web.settings.updates")} label={s.values["updates.check"] ? t.t("web.on") : t.t("web.off")} checked={!!s.values["updates.check"]} onChange={(on) => setApp({ values: { "updates.check": on } })} />
          </div>
          <div className="setting">
            <div>
              <strong>{t.t("web.settings.updatesAuto")}</strong>
              <p className="muted small">{t.t("web.settings.updatesAutoHint")}</p>
            </div>
            <Toggle name={t.t("web.settings.updatesAuto")} label={s.values["updates.auto"] ? t.t("web.on") : t.t("web.off")} checked={!!s.values["updates.auto"]} onChange={(on) => setApp({ values: { "updates.auto": on } })} />
          </div>
        </div>
      </Card>
      {asking && (
        <ResetDialog
          title={asking.title}
          rows={asking.rows}
          onConfirm={() => {
            asking.apply();
            setAsking(undefined);
          }}
          onCancel={() => setAsking(undefined)}
        />
      )}
    </>
  );
}
