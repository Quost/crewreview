import { useEffect, useRef, useState, type FormEvent } from "react";
import { sameDraft } from "@crewreview/core/draft";
import { EFFORT_LEVELS } from "@crewreview/core/seat-choices";
import { api, ApiError, unreachable, type TeamRole, type TeamView } from "../api.ts";
import { UnsavedBadge, useUnsavedGuard } from "../guard.tsx";
import { Avatar } from "../components/avatar.tsx";
import { Card, SectionHead } from "../components/card.tsx";
import { Pill } from "../components/pill.tsx";
import { ErrorState, Skeleton } from "../components/states.tsx";
import { useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";

const ROLES: TeamRole[] = ["review", "verify", "attend", "plan", "build"];
const BALANCES = ["order", "spread", "cheapest"] as const;
type Balance = (typeof BALANCES)[number];
/** A seat name, or a harness id: lowercase letters, digits and single hyphens. */
const SEAT = /^[a-z0-9][a-z0-9-]*$/;

/** The option that turns a list back into a text field, for a name the harness's list doesn't have. */
const CUSTOM = "\u0000custom";

/**
 * One of the names a harness takes, picked from a list, with "other…" for a name it doesn't list: a select, so nothing
 * is typed by hand unless it has to be. A harness with no known names gets the text field alone.
 */
function Choice({
  label,
  value,
  options,
  labels,
  custom,
  onChange,
}: {
  label: string;
  value: string;
  options: string[];
  labels?: Record<string, string>;
  custom: string;
  onChange: (value: string) => void;
}) {
  const t = useT();
  const [typing, setTyping] = useState(false);
  const typed = typing || options.length === 0 || (value !== "" && !options.includes(value));
  if (typed) {
    return (
      <span className="picker">
        <input value={value} placeholder={t.t("web.team.optional")} aria-label={label} spellCheck={false} onChange={(e) => onChange(e.target.value)} />
        {options.length > 0 && (
          <button
            type="button"
            className="btn ghost sm"
            aria-label={t.t("web.team.list")}
            title={t.t("web.team.list")}
            onClick={() => {
              setTyping(false);
              onChange("");
            }}
          >
            ↩
          </button>
        )}
      </span>
    );
  }
  return (
    <select
      value={value}
      aria-label={label}
      onChange={(e) => {
        if (e.target.value === CUSTOM) {
          setTyping(true);
          onChange("");
        } else onChange(e.target.value);
      }}
    >
      <option value="">{t.t("web.team.default")}</option>
      {options.map((o) => (
        <option key={o} value={o}>
          {labels?.[o] ?? o}
        </option>
      ))}
      <option value={CUSTOM}>{custom}</option>
    </select>
  );
}

interface SeatRow {
  /** Stable while the row is edited, so renaming doesn't remount its fields. */
  key: number;
  id: string;
  harness: string;
  model: string;
  effort: string;
  dailyRuns: string;
  /** The name the jobs know this seat by while its field is empty, so typing a new one renames it there too. */
  jobName?: string;
}

interface JobRow {
  seats: string[];
  balance: Balance;
}

interface Draft {
  seats: SeatRow[];
  roles: Record<TeamRole, JobRow>;
}

let nextKey = 1;

/** What the page shows: the named seats (a harness alone isn't a seat you edit) and the jobs actually routed. */
function draftOf(team: TeamView): Draft {
  const roles = Object.fromEntries(
    ROLES.map((role) => {
      const job = team.roles.find((r) => r.role === role);
      return [role, { seats: job?.configured ? [...job.seats] : [], balance: (job?.balance ?? "order") as Balance }];
    }),
  ) as Record<TeamRole, JobRow>;
  const seats = team.seats
    .filter((s) => s.named)
    .map((s) => ({ key: nextKey++, id: s.id, harness: s.harness, model: s.model ?? "", effort: s.effort ?? "", dailyRuns: s.dailyRuns ? String(s.dailyRuns) : "" }));
  return { seats, roles };
}

export function TeamPage() {
  const t = useT();
  /** Every effort word a harness takes, in the reader's language; a word of your own stays as you typed it. */
  const effortLabels: Record<string, string> = Object.fromEntries(EFFORT_LEVELS.map((e) => [e, t.t(`web.team.effortValue.${e}` as never)]));
  // Read again when the settings or the agents change, and when a seat starts or stops working (see data/live.ts).
  const resource = useResource<TeamView>("/api/team");
  const team = resource.data;
  const [draft, setDraft] = useState<Draft>();
  const [baseline, setBaseline] = useState("");
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok?: string; bad?: string }>({});

  // The live board wakes this page often; it must not wipe what you're editing.
  const editing = useRef(false);
  editing.current = draft !== undefined && JSON.stringify(draft) !== baseline;
  useEffect(() => {
    if (!team || editing.current) return;
    const d = draftOf(team);
    setDraft(d);
    setBaseline(JSON.stringify(d));
  }, [team]);

  const when = (at: number) => new Date(at).toLocaleString(t.locale, { weekday: "short", hour: "2-digit", minute: "2-digit" });
  const avatarTone = (s: { working: unknown[]; pausedUntil?: number }) => (s.working.length ? "accent" : s.pausedUntil ? "warn" : "accent");

  const setSeat = (key: number, patch: Partial<SeatRow>) =>
    setDraft((d) => d && { ...d, seats: d.seats.map((s) => (s.key === key ? { ...s, ...patch } : s)) });

  /**
   * A seat's name is how a job names it, so renaming one renames it in every job too. While the field is empty the
   * jobs keep the last name, so clearing it to type a new one doesn't take the seat out of its jobs.
   */
  const renameSeat = (key: number, id: string) =>
    setDraft((d) => {
      if (!d) return d;
      const seat = d.seats.find((s) => s.key === key);
      const old = seat?.jobName ?? seat?.id ?? "";
      if (id === "") return { ...d, seats: d.seats.map((s) => (s.key === key ? { ...s, id, jobName: old } : s)) };
      const seats = d.seats.map((s) => (s.key === key ? { key: s.key, id, harness: s.harness, model: s.model, effort: s.effort, dailyRuns: s.dailyRuns } : s));
      if (!old || old === id) return { ...d, seats };
      const roles = Object.fromEntries(ROLES.map((role) => [role, { ...d.roles[role], seats: d.roles[role].seats.map((x) => (x === old ? id : x)) }])) as Record<TeamRole, JobRow>;
      return { ...d, seats, roles };
    });

  /** A new seat starts named (`seat-1`, `seat-2`…), so it's valid to save as it is: the name is yours to change. */
  const addSeat = () =>
    setDraft((d) => {
      if (!d) return d;
      const taken = new Set(d.seats.map((s) => s.id));
      let n = d.seats.length + 1;
      while (taken.has(`seat-${n}`)) n++;
      return { ...d, seats: [...d.seats, { key: nextKey++, id: `seat-${n}`, harness: team?.harnesses[0] ?? "claude", model: "", effort: "", dailyRuns: "" }] };
    });

  const removeSeat = (key: number) =>
    setDraft((d) => {
      if (!d) return d;
      const gone = d.seats.find((s) => s.key === key)?.id;
      const roles = Object.fromEntries(ROLES.map((role) => [role, { ...d.roles[role], seats: d.roles[role].seats.filter((x) => x !== gone) }])) as Record<TeamRole, JobRow>;
      return { ...d, seats: d.seats.filter((s) => s.key !== key), roles };
    });

  const toggleInJob = (role: TeamRole, id: string) =>
    setDraft(
      (d) =>
        d && {
          ...d,
          roles: { ...d.roles, [role]: { ...d.roles[role], seats: d.roles[role].seats.includes(id) ? d.roles[role].seats.filter((x) => x !== id) : [...d.roles[role].seats, id] } },
        },
    );

  /** A model or effort named for one harness means nothing to another: the ones the new one doesn't list are cleared. */
  const setHarness = (key: number, harness: string) =>
    setDraft(
      (d) =>
        d && {
          ...d,
          seats: d.seats.map((s) => {
            if (s.key !== key) return s;
            const known = team?.choices?.[harness];
            const model = known?.models.includes(s.model) ? s.model : "";
            const effort = known?.efforts.includes(s.effort) ? s.effort : "";
            return { ...s, harness, model, effort };
          }),
        },
    );

  const setBalance = (role: TeamRole, balance: Balance) => setDraft((d) => d && { ...d, roles: { ...d.roles, [role]: { ...d.roles[role], balance } } });

  // What is typed and what is saved: the guard asks before the page is left with the difference.
  const dirty = draft !== undefined && baseline !== "" && !sameDraft(draft, JSON.parse(baseline));
  const saveNow = useRef<() => Promise<boolean>>(async () => false);
  useUnsavedGuard(dirty, {
    label: t.t("web.nav.team"),
    save: () => saveNow.current(),
    discard: () => team && (setDraft(draftOf(team)), setBaseline(JSON.stringify(draftOf(team)))),
  });

  if (!team || !draft) {
    return (
      <>
        <SectionHead title={t.t("web.nav.team")} />
        <p className="muted lead">{t.t("web.team.intro")}</p>
        <Card>{resource.error !== undefined ? <ErrorState error={resource.error} onRetry={() => void resource.reload()} /> : <Skeleton rows={3} />}</Card>
      </>
    );
  }

  // A job can also name a harness the crew knows; it's offered like a seat, so editing another part keeps it.
  const offered = [...new Set([...draft.seats.map((s) => s.id).filter(Boolean), ...ROLES.flatMap((r) => draft.roles[r].seats)])];
  const harnesses = [...new Set([...team.harnesses, ...draft.seats.map((s) => s.harness)])].filter(Boolean);
  /** What the crew knows for this harness, plus the models and efforts already typed for it. */
  const suggest = (harness: string, field: "models" | "efforts") => {
    const known = team.choices?.[harness]?.[field] ?? [];
    const used = draft.seats.filter((s) => s.harness === harness).map((s) => (field === "models" ? s.model : s.effort).trim()).filter(Boolean);
    return [...new Set([...used, ...known])];
  };
  const routed = ROLES.some((r) => draft.roles[r].seats.length > 0);

  const ids = draft.seats.map((s) => s.id.trim());
  const problem = ids.some((id) => !SEAT.test(id))
    ? t.t("web.team.badName")
    : new Set(ids).size !== ids.length
      ? t.t("web.team.duplicate")
      : draft.seats.some((s) => s.dailyRuns.trim() !== "" && !/^\d+$/.test(s.dailyRuns.trim()))
        ? t.t("web.team.badRuns")
        : undefined;

  const saveTeam = async (): Promise<boolean> => {
    if (problem) {
      setNotice({ bad: problem });
      return false;
    }
    setBusy(true);
    setNotice({});
    try {
      const r = await api.patch<{ team: TeamView }>("/api/team", {
        seats: Object.fromEntries(
          draft.seats.map((s) => [
            s.id.trim(),
            {
              harness: s.harness,
              ...(s.model.trim() ? { model: s.model.trim() } : {}),
              ...(s.effort.trim() ? { effort: s.effort.trim() } : {}),
              ...(s.dailyRuns.trim() ? { dailyRuns: Number(s.dailyRuns.trim()) } : {}),
            },
          ]),
        ),
        roles: Object.fromEntries(ROLES.filter((r) => draft.roles[r].seats.length).map((r) => [r, { seats: draft.roles[r].seats, balance: draft.roles[r].balance }])),
      });
      const saved = draftOf(r.team);
      resource.mutate(r.team);
      setDraft(saved);
      setBaseline(JSON.stringify(saved));
      setNotice({ ok: t.t("web.team.saved", { path: r.team.configPath ?? "config.toml" }) });
      return true;
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setNotice({ bad: unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.team.failed", { error: b?.error ?? String(err) }) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  saveNow.current = saveTeam;
  const save = async (e: FormEvent) => {
    e.preventDefault();
    // Enter picks an option in a select, and the browser also submits the form with it: choosing a model or effort
    // must not save the whole team. Only the Save button (or Enter in a text field) saves.
    if (!(e.nativeEvent as SubmitEvent).submitter && document.activeElement instanceof HTMLSelectElement) return;
    await saveTeam();
  };

  return (
    <>
      <SectionHead title={t.t("web.nav.team")} />
      <p className="muted lead">{t.t("web.team.intro")}</p>
      <div className="team">
        {team.seats.map((s) => (
          <Card key={s.id} className="member" title={
            <>
              <Avatar label={s.id} size={32} tone={avatarTone(s)} />
              {s.id}
            </>
          }>
            <p className="mono small">
              {s.harness}
              {s.model ? ` · ${s.model}` : ""}
              {s.effort ? ` · ${effortLabels[s.effort] ?? s.effort}` : ""}
            </p>
            <div className="row">
              {s.roles.map((r) => (
                <Pill key={r} tone="accent">
                  {t.t(`web.team.role.${r}` as never)}
                </Pill>
              ))}
            </div>
            <p className="small">
              {s.working.length ? (
                <Pill tone="live">{t.t("web.team.working", { what: s.working.map((w) => `${t.t(`web.team.role.${w.role}` as never)} · ${w.repo}#${w.number}`).join(", ") })}</Pill>
              ) : s.pausedUntil ? (
                <Pill tone="warn">{t.t("web.limits.pausedUntil", { when: when(s.pausedUntil) })}</Pill>
              ) : (
                <span className="muted">{t.t("web.team.idle")}</span>
              )}
            </p>
            <p className="muted small">{s.dailyRuns ? t.t("web.team.runsOf", { runs: s.runsToday, limit: s.dailyRuns }) : t.tp("web.team.runs", s.runsToday)}</p>
          </Card>
        ))}
      </div>

      <Card title={t.t("web.team.configure")}>
        <p className="muted small">{t.t("web.team.configureHint", { path: team.configPath ?? "config.toml" })}</p>
        <form className="settings-form team-form" onSubmit={save}>
          <fieldset>
            <legend>{t.t("web.team.seats")}</legend>
            <p className="muted small">{t.t("web.team.seatsHint")}</p>
            {draft.seats.length === 0 ? (
              <p className="muted small">{t.t("web.team.noSeats")}</p>
            ) : (
              <div className="seats-list">
                <div className="seat-row head muted small" aria-hidden="true">
                  <span>{t.t("web.team.seatName")}</span>
                  <span>{t.t("web.team.harness")}</span>
                  <span>{t.t("web.team.model")}</span>
                  <span>{t.t("web.team.effort")}</span>
                  <span>{t.t("web.team.dailyRuns")}</span>
                  <span />
                </div>
                {draft.seats.map((s) => (
                  <div className="seat-row" key={s.key}>
                    <label className="seat-cell">
                      <span className="seat-label muted small">{t.t("web.team.seatName")}</span>
                      <input
                        className={`mono ${ids.filter((id) => id === s.id.trim()).length > 1 ? "invalid" : ""}`}
                        value={s.id}
                        placeholder={t.t("web.team.seatExample")}
                        aria-label={t.t("web.team.seatName")}
                        spellCheck={false}
                        onChange={(e) => renameSeat(s.key, e.target.value)}
                      />
                    </label>
                    <label className="seat-cell">
                      <span className="seat-label muted small">{t.t("web.team.harness")}</span>
                      <select value={s.harness} aria-label={t.t("web.team.harness")} onChange={(e) => setHarness(s.key, e.target.value)}>
                        {harnesses.map((h) => (
                          <option key={h} value={h}>
                            {h === "auto" ? t.t("web.limits.auto") : h}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="seat-cell">
                      <span className="seat-label muted small">{t.t("web.team.model")}</span>
                      <Choice
                        label={t.t("web.team.model")}
                        value={s.model}
                        options={suggest(s.harness, "models")}
                        custom={t.t("web.team.custom")}
                        onChange={(model) => setSeat(s.key, { model })}
                      />
                    </label>
                    <label className="seat-cell">
                      <span className="seat-label muted small">{t.t("web.team.effort")}</span>
                      <Choice
                        label={t.t("web.team.effort")}
                        value={s.effort}
                        options={suggest(s.harness, "efforts")}
                        labels={effortLabels}
                        custom={t.t("web.team.custom")}
                        onChange={(effort) => setSeat(s.key, { effort })}
                      />
                    </label>
                    <label className="seat-cell">
                      <span className="seat-label muted small">{t.t("web.team.dailyRuns")}</span>
                      <input
                        value={s.dailyRuns}
                        placeholder={t.t("web.team.noLimit")}
                        aria-label={t.t("web.team.dailyRuns")}
                        inputMode="numeric"
                        onChange={(e) => setSeat(s.key, { dailyRuns: e.target.value })}
                      />
                    </label>
                    <span className="seat-cell">
                      <button type="button" className="btn ghost sm" aria-label={t.t("web.team.removeSeat", { seat: s.id || s.harness || "?" })} onClick={() => removeSeat(s.key)}>
                        {t.t("web.remove")}
                      </button>
                    </span>
                  </div>
                ))}
              </div>
            )}
            <button type="button" className="btn ghost sm" onClick={addSeat}>
              {t.t("web.team.addSeat")}
            </button>
          </fieldset>

          <fieldset>
            <legend>{t.t("web.team.jobs")}</legend>
            {ROLES.map((role) => {
              const job = draft.roles[role];
              const inherited = team.roles.find((r) => r.role === role)?.inheritedFrom;
              return (
                <div className="field" key={role}>
                  <span>
                    <strong>{t.t(`web.team.role.${role}` as never)}</strong> <small className="muted">{t.t(`web.team.roleHint.${role}` as never)}</small>
                  </span>
                  <div className="row job-seats">
                    {offered.map((id) => (
                      <label key={id} className={`chip ${job.seats.includes(id) ? "on" : ""}`}>
                        <input type="checkbox" checked={job.seats.includes(id)} onChange={() => toggleInJob(role, id)} />
                        <span>{id}</span>
                      </label>
                    ))}
                    {job.seats.length > 1 && (
                      <select value={job.balance} aria-label={t.t("web.team.balance")} onChange={(e) => setBalance(role, e.target.value as Balance)}>
                        {BALANCES.map((b) => (
                          <option key={b} value={b}>
                            {t.t(`web.team.balance.${b}` as never)}
                          </option>
                        ))}
                      </select>
                    )}
                    {job.seats.length === 0 && (
                      <span className="muted small">
                        {inherited ? t.t("web.team.inherits", { role: t.t(`web.team.role.${inherited}` as never) }) : t.t("web.team.notRouted")}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
            <p className="muted small">{routed ? t.t("web.team.howRouted") : t.t("web.team.howLegacy")}</p>
            <p className="muted small">{t.t("web.team.balanceHint")}</p>
          </fieldset>

          <p className="muted small">{t.t("web.team.rewrites", { path: team.configPath ?? "config.toml" })}</p>
          <div className="row">
            <button className="btn primary" disabled={busy || !dirty || !!problem}>
              {t.t("web.settings.save")}
            </button>
            <UnsavedBadge dirty={dirty} />
            {dirty && (
              <button
                type="button"
                className="btn ghost"
                onClick={() => {
                  const d = draftOf(team);
                  setDraft(d);
                  setBaseline(JSON.stringify(d));
                  setNotice({});
                }}
              >
                {t.t("web.settings.undo")}
              </button>
            )}
            {problem && <span className="muted small">{problem}</span>}
          </div>
          {notice.ok && <p className="notice ok">{notice.ok}</p>}
          {notice.bad && <p className="notice bad">{notice.bad}</p>}
        </form>
      </Card>
    </>
  );
}
