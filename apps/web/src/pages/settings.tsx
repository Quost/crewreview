import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { WORK_ORDERS } from "@crewreview/core/order";
import { CI_REQUIREMENTS, CONFLICT_POLICIES, REVIEW_TRIGGERS } from "@crewreview/core/eligibility";
import { REVIEW_PROFILES } from "@crewreview/core/profiles";
import { api, ApiError, unreachable, type HostAccess } from "../api.ts";
import { useT } from "../i18n.ts";
import { Card, Empty, Toggle, SectionHead } from "../ui.tsx";
import { REQUEST_SELF } from "@crewreview/core/review-request";
import { LabelsSettings } from "./labels.tsx";

type Values = Record<string, string | number | boolean | null>;
interface Settings {
  values: Values;
  harnesses: string[];
  configPath?: string;
  desktop: { autostart: boolean | null } | null;
}

type Kind = "ci" | "conflicts" | "trigger" | "label" | "duration" | "minutes" | "count" | "count?" | "hours" | "flag" | "flag?" | "text?" | "format?" | "harness" | "harness?" | "order" | "profile" | "requestSelf";
interface Field {
  key: string;
  kind: Kind;
  label: string;
  help?: string;
}

export function SettingsCard({ version }: { version: number }) {
  const t = useT();
  const [s, setS] = useState<Settings | undefined>();
  const [draft, setDraft] = useState<Values>({});
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok?: string; bad?: string; key?: string }>({});
  // Who the crew is on each host: that's the account a review request must name when it only reviews when asked.
  const [hosts, setHosts] = useState<HostAccess[]>([]);
  useEffect(() => {
    api.get<HostAccess[]>("/api/hosts").then(setHosts, () => {});
  }, []);

  const load = () =>
    api.get<Settings>("/api/settings").then(
      (x) => {
        setS(x);
        setDraft(x.values);
      },
      () => {},
    );
  useEffect(() => {
    load();
  }, [version]);

  if (!s) {
    return (
      <Card title={t.t("web.settings.title")}>
        <Empty>{t.t("web.loading")}</Empty>
      </Card>
    );
  }

    const accounts = hosts.filter((h) => h.user).map((h) => `@${h.user} (${h.host})`);
  // With "only when asked", say who to ask: the crew's account on each host.
  const askNote = draft["review.trigger"] === "asked" && accounts.length ? t.t("web.criteria.accounts", { list: accounts.join(", ") }) : "";
  const sections: { title: string; note?: string; fields: Field[] }[] = [
    {
      title: t.t("web.settings.schedule"),
      fields: [
        { key: "schedule.interval", kind: "duration", label: t.t("web.settings.interval"), help: t.t("web.settings.help.interval") },
        { key: "schedule.offHoursInterval", kind: "duration", label: t.t("web.settings.offHours"), help: t.t("web.settings.help.offHours") },
        { key: "schedule.peakHours", kind: "hours", label: t.t("web.limits.peak"), help: t.t("web.settings.help.peak") },
        { key: "schedule.maxReviewsPerCycle", kind: "count", label: t.t("web.settings.reviewsPerCycle"), help: t.t("web.settings.help.reviewsPerCycle") },
        { key: "attend.maxPerCycle", kind: "count", label: t.t("web.settings.answersPerCycle"), help: t.t("web.settings.help.answersPerCycle") },
        { key: "schedule.keepAwake", kind: "flag", label: t.t("web.settings.keepAwake"), help: t.t("web.settings.help.keepAwake") },
      ],
    },
    {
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
        { key: "schedule.parallelReviews", kind: "count", label: t.t("web.settings.parallelReviews"), help: t.t("web.settings.help.parallelReviews") },
      ],
    },
    {
      title: t.t("web.settings.limits"),
      fields: [
        { key: "limits.maxConcurrentAgents", kind: "count?", label: t.t("web.limits.agents"), help: t.t("web.settings.help.agents") },
        { key: "limits.dailyRuns", kind: "count?", label: t.t("web.settings.dailyRuns"), help: t.t("web.settings.help.dailyRuns") },
        { key: "limits.agentTimeout", kind: "duration", label: t.t("web.limits.agentTimeout"), help: t.t("web.settings.help.agentTimeout") },
        { key: "limits.stallTimeout", kind: "duration", label: t.t("web.limits.stall"), help: t.t("web.settings.help.stall") },
        { key: "limits.fullTimeout", kind: "duration", label: t.t("web.limits.full"), help: t.t("web.settings.help.full") },
        { key: "limits.maxDiffLines", kind: "count", label: t.t("web.limits.maxDiff"), help: t.t("web.settings.help.maxDiff") },
      ],
    },
    {
      title: t.t("web.settings.reviews"),
      fields: [
        { key: "harness.default", kind: "harness", label: t.t("web.settings.reviewer"), help: t.t("web.settings.help.reviewer") },
        { key: "harness.verifier", kind: "harness?", label: t.t("web.settings.verifier"), help: t.t("web.settings.help.verifier") },
        { key: "attend.quiet", kind: "duration", label: t.t("web.settings.quiet"), help: t.t("web.settings.help.quiet") },
        { key: "review.profile", kind: "profile", label: t.t("web.settings.profile"), help: t.t("web.settings.help.profile") },
        { key: "review.policy.allowApprove", kind: "flag", label: t.t("web.limits.approve"), help: t.t("web.settings.help.approve") },
        { key: "review.requestSelf", kind: "requestSelf", label: t.t("web.settings.requestSelf"), help: t.t("web.settings.help.requestSelf") },
      ],
    },
    {
      title: t.t("web.settings.stats"),
      fields: [
        { key: "stats.minutesPerReview", kind: "minutes", label: t.t("web.settings.minutesPerReview"), help: t.t("web.settings.help.minutesPerReview") },
        { key: "stats.minutesPerReply", kind: "minutes", label: t.t("web.settings.minutesPerReply"), help: t.t("web.settings.help.minutesPerReply") },
        { key: "stats.minutesPerFix", kind: "minutes", label: t.t("web.settings.minutesPerFix"), help: t.t("web.settings.help.minutesPerFix") },
        { key: "stats.minutesPerConflict", kind: "minutes", label: t.t("web.settings.minutesPerConflict"), help: t.t("web.settings.help.minutesPerConflict") },
      ],
    },
    {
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

  const changed = Object.fromEntries(Object.entries(draft).filter(([k, v]) => v !== s.values[k]));
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setResult({});
    try {
      await api.patch("/api/settings", { values: Object.fromEntries(Object.entries(changed).map(([k, v]) => [k, v === "" ? null : v])) });
      setResult({ ok: t.t("web.settings.saved", { path: s.configPath ?? "config.toml" }) });
      await load();
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setResult({ bad: unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: b?.error ?? String(err) }), key: b?.key });
    } finally {
      setBusy(false);
    }
  };
  const setApp = async (body: Record<string, unknown>) => {
    try {
      await api.patch("/api/settings", body);
      setTimeout(load, 600);
    } catch (err) {
      setResult({ bad: unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: String(err) }) });
    }
  };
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
    if (f.kind === "flag") return <Toggle label={v ? t.t("web.on") : t.t("web.off")} checked={!!v} onChange={(x) => set(f.key, x)} describedBy={hintId(f)} />;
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
    if (f.kind === "profile")
      return (
        <select value={(v as string) ?? "standard"} onChange={(e) => set(f.key, e.target.value)} aria-label={f.label} aria-describedby={hintId(f)}>
          {REVIEW_PROFILES.map((x) => (
            <option key={x} value={x}>
              {t.t(`web.profile.${x}` as never)}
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
        inputMode={f.kind.startsWith("count") || f.kind === "minutes" ? "numeric" : undefined}
        value={v === null || v === undefined ? "" : String(v)}
        placeholder={f.kind === "count?" ? (f.key === "limits.dailyRuns" ? t.t("web.settings.none") : t.t("web.limits.auto")) : undefined}
        onChange={(e) => set(f.key, (f.kind.startsWith("count") || f.kind === "minutes") && e.target.value.trim() !== "" && /^\d+$/.test(e.target.value.trim()) ? Number(e.target.value.trim()) : e.target.value)}
        aria-label={f.label}
        aria-describedby={hintId(f)}
        spellCheck={false}
      />
    );
  };

  return (
    <>
      <SectionHead title={t.t("web.settings.title")} />
      <Card>
        <form className="settings-form" onSubmit={save}>
          <p className="muted small" id="help-duration">{t.t("web.settings.durationHint")}</p>
          {sections.map((sec) => (
            <fieldset key={sec.title}>
              <legend>{sec.title}</legend>
              {sec.note && <p className="muted small">{sec.note}</p>}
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
            <button className="btn primary" disabled={busy || Object.keys(changed).length === 0}>
              {t.t("web.settings.save")}
            </button>
            {Object.keys(changed).length > 0 && (
              <button type="button" className="btn ghost" onClick={() => (setDraft(s.values), setResult({}))}>
                {t.t("web.settings.undo")}
              </button>
            )}
          </div>
          {result.ok && <p className="notice ok">{result.ok}</p>}
          {result.bad && <p className="notice bad">{result.bad}</p>}
        </form>
      </Card>
      <LabelsSettings scope={{ kind: "global" }} version={version} />
      <Card title={t.t("web.settings.app")}>
        <div className="settings">
          <div className="setting">
            <div>
              <strong>{t.t("web.settings.autostart")}</strong>
              <p className="muted small">{s.desktop ? t.t("web.settings.autostartHint") : t.t("web.settings.autostartOnlyApp")}</p>
            </div>
            {s.desktop && <Toggle label={s.desktop.autostart ? t.t("web.on") : t.t("web.off")} checked={!!s.desktop.autostart} onChange={(on) => setApp({ autostart: on })} />}
          </div>
          <div className="setting">
            <div>
              <strong>{t.t("web.settings.updates")}</strong>
              <p className="muted small">{t.t("web.settings.updatesHint")}</p>
            </div>
            <Toggle label={s.values["updates.check"] ? t.t("web.on") : t.t("web.off")} checked={!!s.values["updates.check"]} onChange={(on) => setApp({ values: { "updates.check": on } })} />
          </div>
        </div>
      </Card>
    </>
  );
}
