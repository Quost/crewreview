import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ALL_LENSES,
  customKnobIds,
  estimatePlan,
  GOAL_PRESETS,
  KNOB_IDS,
  KNOB_PATHS,
  PLAN_KEYS,
  planFromGoals,
  planKnobValues,
  presetOf,
  REPO_KNOB_IDS,
  resolveGoals,
  type Goals,
  type GoalSpec,
  type KnobId,
} from "@crewreview/core/goals";
import { REVIEW_PROFILES, resolveReview, type ReviewKnobs } from "@crewreview/core/profiles";
import { api, ApiError, unreachable, type Repo } from "../api.ts";
import { lensName, useT } from "../i18n.ts";
import { Card, Segmented, SectionHead, Toggle } from "../ui.tsx";

type Values = Partial<Record<KnobId, unknown>>;

const GROUPS: { id: "agents" | "checks" | "posting" | "speed"; knobs: KnobId[] }[] = [
  { id: "agents", knobs: ["profile", "lenses"] },
  { id: "checks", knobs: ["verifier", "verifierRaise", "verifyScope", "deltaFirst", "context"] },
  { id: "posting", knobs: ["maxNits", "threadsTotal", "threadsMajor", "threadsMinor"] },
  { id: "speed", knobs: ["parallelReviews", "maxReviewsPerCycle", "maxConcurrentAgents", "agentTimeout", "stallTimeout"] },
];

/** "25m" for 1_500_000: whole minutes when they are, else seconds. */
export function durationText(ms: number): string {
  return ms % 60_000 === 0 ? `${ms / 60_000}m` : `${Math.round(ms / 1000)}s`;
}

/** The goals a spec holds, or the preset's when a preset is all it holds. */
function specOf(goals: Goals): GoalSpec {
  const preset = presetOf(goals);
  return preset ? { preset } : { cost: goals.cost, quality: goals.quality, speed: goals.speed };
}

interface StyleProps {
  /** Where the style applies: the whole crew, or one repository (which has no queue or limits of its own). */
  scope: "global" | "repo";
  /** What is saved. */
  goals: GoalSpec;
  /** The value in effect for each knob. */
  values: Values;
  /** Knobs the user changed by hand, so they differ from the style's value. */
  custom: KnobId[];
  /** The plan of the saved style, which advanced mode starts from. */
  onApply: (spec: GoalSpec) => Promise<void>;
  onSet: (id: KnobId, value: unknown) => Promise<void>;
  error?: string;
}

/** A whole number box that saves when you leave it; empty means "no value" where the knob allows it. */
function NumberField({ value, optional, placeholder, label, describedBy, onCommit }: { value: unknown; optional: boolean; placeholder?: string; label: string; describedBy: string; onCommit: (v: number | null) => void }) {
  const [text, setText] = useState(value === null || value === undefined ? "" : String(value));
  useEffect(() => setText(value === null || value === undefined ? "" : String(value)), [value]);
  const commit = () => {
    const x = text.trim();
    if (x === "") return optional ? onCommit(null) : setText(String(value ?? ""));
    if (/^\d+$/.test(x) && Number(x) !== value) onCommit(Number(x));
    else if (!/^\d+$/.test(x)) setText(value === null || value === undefined ? "" : String(value));
  };
  return (
    <input className="mono" inputMode="numeric" value={text} placeholder={placeholder} aria-label={label} aria-describedby={describedBy} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />
  );
}

function DurationField({ value, label, describedBy, onCommit }: { value: unknown; label: string; describedBy: string; onCommit: (v: string) => void }) {
  const shown = typeof value === "number" ? durationText(value) : String(value ?? "");
  const [text, setText] = useState(shown);
  useEffect(() => setText(shown), [shown]);
  const commit = () => text.trim() !== "" && text.trim() !== shown && onCommit(text.trim());
  return <input className="mono" value={text} aria-label={label} aria-describedby={describedBy} spellCheck={false} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === "Enter" && commit()} />;
}

/**
 * Simple mode (a style and three sliders, with what to expect) and advanced mode (every knob, starting from the
 * style's values, marked when changed by hand). The mapping from goals to knobs is core's planFromGoals.
 */
export function StylePanel({ scope, goals, values, custom, onApply, onSet, error }: StyleProps) {
  const t = useT();
  const [mode, setMode] = useState<"simple" | "advanced">("simple");
  const saved = useMemo(() => resolveGoals(goals), [goals]);
  const [draft, setDraft] = useState<Goals>(saved);
  useEffect(() => setDraft(saved), [saved]);
  const dirty = draft.cost !== saved.cost || draft.quality !== saved.quality || draft.speed !== saved.speed;
  const plan = useMemo(() => planFromGoals(draft), [draft]);
  const ids = scope === "repo" ? REPO_KNOB_IDS : KNOB_IDS;
  // What is shown as the estimate: the style being picked, or what really runs when nothing is being picked.
  const estimate = useMemo(() => {
    if (dirty || custom.length === 0) return estimatePlan(plan);
    const p = planFromGoals(saved);
    const v = { ...planKnobValues(p), ...values };
    return estimatePlan({
      ...p,
      profile: v.profile as never,
      lenses: v.lenses as string[],
      verifier: !!v.verifier,
      verifyScope: v.verifyScope as never,
      deltaFirst: !!v.deltaFirst,
      context: v.context as never,
      parallelReviews: Number(v.parallelReviews),
      ...(typeof v.maxConcurrentAgents === "number" ? { maxConcurrentAgents: v.maxConcurrentAgents } : {}),
    });
  }, [plan, dirty, custom.length, saved, values]);
  const current = presetOf(draft);
  const name = custom.length ? t.t("web.goals.custom") : current ? t.t(`web.goals.preset.${current}` as never) : t.t("web.goals.mix");
  const plans = planKnobValues(planFromGoals(saved));

  const help = (id: KnobId) => `help-${scope}-${id}`;
  const knobInput = (id: KnobId): ReactNode => {
    const v = values[id];
    const label = t.t(`web.goals.knob.${id}` as never);
    switch (id) {
      case "profile":
        return (
          <select value={String(v)} aria-label={label} aria-describedby={help(id)} onChange={(e) => onSet(id, e.target.value)}>
            {REVIEW_PROFILES.map((x) => (
              <option key={x} value={x}>
                {t.t(`web.profile.${x}` as never)}
              </option>
            ))}
          </select>
        );
      case "lenses": {
        const on = (v as string[]) ?? [];
        const all = [...ALL_LENSES, ...on.filter((l) => !(ALL_LENSES as readonly string[]).includes(l))];
        return (
          <div className="row" role="group" aria-label={label} aria-describedby={help(id)}>
            {all.map((l) => (
              <Toggle key={l} label={lensName(t, l)} checked={on.includes(l)} onChange={(x) => onSet(id, all.filter((y) => (y === l ? x : on.includes(y))))} describedBy={help(id)} />
            ))}
          </div>
        );
      }
      case "verifier":
      case "verifierRaise":
      case "deltaFirst":
        return <Toggle label={v ? t.t("web.on") : t.t("web.off")} checked={!!v} onChange={(x) => onSet(id, x)} describedBy={help(id)} />;
      case "verifyScope":
        return (
          <select value={String(v)} aria-label={label} aria-describedby={help(id)} onChange={(e) => onSet(id, e.target.value)}>
            {(["all", "serious"] as const).map((x) => (
              <option key={x} value={x}>
                {t.t(`web.goals.scope.${x}`)}
              </option>
            ))}
          </select>
        );
      case "context":
        return (
          <select value={String(v)} aria-label={label} aria-describedby={help(id)} onChange={(e) => onSet(id, e.target.value)}>
            {(["full", "compact"] as const).map((x) => (
              <option key={x} value={x}>
                {t.t(`web.goals.context.${x}`)}
              </option>
            ))}
          </select>
        );
      case "agentTimeout":
      case "stallTimeout":
        return <DurationField value={v} label={label} describedBy={help(id)} onCommit={(x) => onSet(id, x)} />;
      default: {
        const optional = id.startsWith("threads") || id === "maxConcurrentAgents";
        return (
          <NumberField value={v} optional={optional} placeholder={id === "maxConcurrentAgents" ? t.t("web.goals.auto") : optional ? t.t("web.goals.noLimit") : undefined} label={label} describedBy={help(id)} onCommit={(x) => onSet(id, x)} />
        );
      }
    }
  };

  const slider = (key: keyof Goals) => (
    <div className="field-wrap" key={key}>
      <label className="field">
        <span>{t.t(`web.goals.${key}` as never)}</span>
        <span className="row">
          <span className="muted small">{t.t(`web.goals.${key}.low` as never)}</span>
          <input type="range" min={0} max={4} step={1} value={draft[key]} aria-describedby={`help-${scope}-goal-${key}`} aria-valuetext={t.t(`web.goals.${key}.${draft[key]}` as never)} onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) as never })} />
          <span className="muted small">{t.t(`web.goals.${key}.high` as never)}</span>
        </span>
      </label>
      <p id={`help-${scope}-goal-${key}`} className="muted small field-help">
        {t.t(`web.goals.${key}.${draft[key]}` as never)}
      </p>
    </div>
  );

  return (
    <div className="style-panel">
      <div className="row">
        <Segmented
          label={t.t("web.goals.title")}
          value={mode}
          options={[
            { value: "simple" as const, label: t.t("web.goals.simple") },
            { value: "advanced" as const, label: t.t("web.goals.advanced") },
          ]}
          onChange={setMode}
        />
        <strong>{t.t("web.goals.current", { name })}</strong>
      </div>
      {custom.length > 0 && (
        <p className="notice warn">
          {t.tp("web.goals.customNote", custom.length)}{" "}
          <button type="button" className="btn ghost" onClick={() => onApply(specOf(saved))}>
            {t.t("web.goals.backToPreset")}
          </button>
        </p>
      )}
      {mode === "simple" ? (
        <>
          <p className="muted small">{t.t("web.goals.presets")}</p>
          <div className="presets" role="radiogroup" aria-label={t.t("web.goals.presets")}>
            {GOAL_PRESETS.map((p) => (
              <button key={p} type="button" role="radio" aria-checked={current === p} className={`btn ${current === p ? "primary" : "ghost"}`} aria-describedby={`help-${scope}-preset-${p}`} onClick={() => setDraft(resolveGoals({ preset: p }))}>
                {t.t(`web.goals.preset.${p}` as never)}
              </button>
            ))}
          </div>
          {current && (
            <p id={`help-${scope}-preset-${current}`} className="muted small">
              {t.t(`web.goals.preset.${current}.help` as never)}
            </p>
          )}
          <p className="muted small">{t.t("web.goals.sliders")}</p>
          {(["cost", "quality", "speed"] as const).filter((k) => scope === "global" || k !== "speed").map(slider)}
          <div className="estimate" aria-live="polite">
            <strong>{t.t("web.goals.estimate")}</strong>
            <ul>
              <li>{t.t("web.goals.estimate.runs", { count: estimate.agentRuns })}</li>
              <li>{t.t("web.goals.estimate.cost", { percent: Math.round(estimate.relativeCost * 100) })}</li>
              <li>{t.t("web.goals.estimate.time", { minutes: Math.round(estimate.minutesPerPr) })}</li>
              {scope === "global" && <li>{t.t("web.goals.estimate.throughput", { count: estimate.prsPerHour })}</li>}
              <li>{t.t("web.goals.estimate.reReview", { percent: Math.round(estimate.reReviewCost * 100) })}</li>
            </ul>
            <p className="muted small">{t.t("web.goals.estimate.note")}</p>
          </div>
          <div className="row">
            <button type="button" className="btn primary" disabled={!dirty && custom.length === 0} onClick={() => onApply(specOf(draft))}>
              {t.t("web.goals.apply")}
            </button>
            <span className="muted small">{t.t("web.goals.applyNote")}</span>
          </div>
        </>
      ) : (
        GROUPS.map((g) => {
          const knobs = g.knobs.filter((k) => ids.includes(k));
          if (!knobs.length) return null;
          return (
            <fieldset key={g.id}>
              <legend>{t.t(`web.goals.group.${g.id}` as never)}</legend>
              {knobs.map((id) => (
                <div key={id} className="field-wrap">
                  <div className="field">
                    <span>
                      {t.t(`web.goals.knob.${id}` as never)}{" "}
                      {custom.includes(id) && <span className="pill warn">{t.t("web.goals.byHand")}</span>}
                    </span>
                    {knobInput(id)}
                  </div>
                  <p id={help(id)} className="muted small field-help">
                    {t.t(`web.goals.knob.${id}.help` as never)}
                  </p>
                  {custom.includes(id) && (
                    <button type="button" className="btn ghost" onClick={() => onSet(id, null)}>
                      {t.t("web.goals.useStyle")} ({describe(plans[id])})
                    </button>
                  )}
                </div>
              ))}
            </fieldset>
          );
        })
      )}
      {error && <p className="notice bad">{error}</p>}
    </div>
  );
}

function describe(v: unknown): string {
  if (v === null || v === undefined) return "–";
  if (typeof v === "boolean") return v ? "✓" : "✗";
  if (Array.isArray(v)) return v.join(", ");
  return typeof v === "number" && v >= 60_000 ? durationText(v) : String(v);
}

interface SettingsBody {
  values: Record<string, unknown>;
}

/** Settings for the whole crew: the style, and every knob, on the Limits page. */
export function GlobalStyle({ version }: { version: number }) {
  const t = useT();
  const [values, setValues] = useState<Record<string, unknown> | undefined>();
  const [error, setError] = useState<string | undefined>();
  const load = () => api.get<SettingsBody>("/api/settings").then((s) => setValues(s.values), () => {});
  useEffect(() => void load(), [version]);
  if (!values) return null;

  const goals: GoalSpec = {
    ...(values["review.goals.preset"] ? { preset: values["review.goals.preset"] as never } : {}),
    ...Object.fromEntries((["cost", "quality", "speed"] as const).filter((k) => typeof values[`review.goals.${k}`] === "number").map((k) => [k, values[`review.goals.${k}`]])),
  };
  const eff: Values = Object.fromEntries(KNOB_IDS.map((id) => [id, values[KNOB_PATHS[id]] ?? null]));
  const custom = customKnobIds(planFromGoals(goals), eff);
  const save = async (patch: Record<string, unknown>) => {
    setError(undefined);
    try {
      await api.patch("/api/settings", { values: patch });
      await load();
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setError(unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: b?.error ?? String(err) }));
    }
  };
  return (
    <>
      <SectionHead title={t.t("web.goals.title")} />
      <Card>
        <p className="muted small">{t.t("web.goals.intro")}</p>
        <StylePanel
          scope="global"
          goals={goals}
          values={eff}
          custom={custom}
          error={error}
          onApply={(spec) =>
            // The style replaces what was set by hand: every knob it sets goes back to its value.
            save({
              ...Object.fromEntries(PLAN_KEYS.map((k) => [k, null])),
              "review.goals.preset": spec.preset ?? null,
              "review.goals.cost": spec.cost ?? null,
              "review.goals.quality": spec.quality ?? null,
              "review.goals.speed": spec.speed ?? null,
            })
          }
          onSet={(id, v) => save({ [KNOB_PATHS[id]]: v })}
        />
      </Card>
    </>
  );
}

const TUNE_OF: Partial<Record<KnobId, string>> = { verifier: "verify" };

/** One repository: follow the global style, or its own style and knobs. */
export function RepoStyle({ repo, save }: { repo: Repo; save: (body: unknown) => Promise<void> }) {
  const t = useT();
  const [global, setGlobal] = useState<Record<string, unknown> | undefined>();
  useEffect(() => {
    api.get<SettingsBody>("/api/settings").then((s) => setGlobal(s.values), () => {});
  }, []);
  if (!global) return null;
  const r = repo.review;
  const own = !!r.goals;
  const globalGoals: GoalSpec = {
    ...(global["review.goals.preset"] ? { preset: global["review.goals.preset"] as never } : {}),
    ...Object.fromEntries((["cost", "quality", "speed"] as const).filter((k) => typeof global[`review.goals.${k}`] === "number").map((k) => [k, global[`review.goals.${k}`]])),
  };
  const gv = (id: KnobId) => global[KNOB_PATHS[id]] ?? null;
  const globalKnobs: ReviewKnobs = {
    profile: gv("profile") as never,
    lenses: gv("lenses") as string[],
    verifierRaise: !!gv("verifierRaise"),
    policy: {} as never,
    severityStyle: "crewreview",
    labels: {},
    maxNits: Number(gv("maxNits")),
    verifier: !!gv("verifier"),
    verifyScope: gv("verifyScope") as never,
    deltaFirst: !!gv("deltaFirst"),
    context: gv("context") as never,
    threads: { ...(gv("threadsTotal") !== null ? { total: Number(gv("threadsTotal")) } : {}), ...(gv("threadsMajor") !== null ? { major: Number(gv("threadsMajor")) } : {}), ...(gv("threadsMinor") !== null ? { minor: Number(gv("threadsMinor")) } : {}) },
  };
  const knobs = resolveReview(globalKnobs, {
    profile: r.profile,
    lenses: r.lenses,
    maxNits: r.maxNits,
    verify: r.verify,
    verifierRaise: r.verifierRaise,
    verifyScope: r.verifyScope,
    deltaFirst: r.deltaFirst,
    context: r.context,
    threads: r.threads,
    goals: r.goals,
  });
  const eff: Values = {
    profile: knobs.profile,
    lenses: knobs.lenses,
    verifier: knobs.verifier,
    verifierRaise: knobs.verifierRaise,
    verifyScope: knobs.verifyScope,
    deltaFirst: knobs.deltaFirst,
    context: knobs.context,
    maxNits: knobs.maxNits,
    threadsTotal: knobs.threads.total ?? null,
    threadsMajor: knobs.threads.major ?? null,
    threadsMinor: knobs.threads.minor ?? null,
  };
  // Only what this repository itself set can differ from its style.
  const explicit = REPO_KNOB_IDS.filter((id) => (id.startsWith("threads") ? r.threads?.[id.slice(7).toLowerCase() as "total"] !== undefined : (r as Record<string, unknown>)[TUNE_OF[id] ?? id] !== undefined));
  const custom = customKnobIds(planFromGoals(r.goals ?? {}), eff, explicit);
  const clear = Object.fromEntries(["profile", "lenses", "verify", "verifierRaise", "verifyScope", "deltaFirst", "context", "maxNits", "threads"].map((k) => [k, null]));
  const tune = (body: Record<string, unknown>) => save({ review: { tune: body } });
  return (
    <div className="setting">
      <div>
        <strong>{t.t("web.goals.title")}</strong>
        <p className="muted small">{t.t("web.goals.repo.hint")}</p>
        <Segmented
          label={t.t("web.goals.title")}
          value={own ? "own" : "follow"}
          options={[
            { value: "follow" as const, label: t.t("web.goals.repo.follow") },
            { value: "own" as const, label: t.t("web.goals.repo.own") },
          ]}
          onChange={(v) => tune(v === "follow" ? { ...clear, goals: null } : { ...clear, goals: Object.keys(globalGoals).length ? globalGoals : { preset: "thorough" } })}
        />
        {own && (
          <StylePanel
            scope="repo"
            goals={r.goals ?? {}}
            values={eff}
            custom={custom}
            onApply={(spec) => tune({ ...clear, goals: spec })}
            onSet={(id, v) => {
              const k = TUNE_OF[id] ?? id;
              if (id.startsWith("threads")) {
                const key = id.slice(7).toLowerCase();
                const next = { ...(r.threads ?? {}), ...(v === null ? {} : { [key]: v }) } as Record<string, unknown>;
                if (v === null) delete next[key];
                return tune({ threads: Object.keys(next).length ? next : null });
              }
              return tune({ [k]: v });
            }}
          />
        )}
      </div>
    </div>
  );
}
