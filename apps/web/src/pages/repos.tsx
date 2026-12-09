import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { REVIEW_PROFILES } from "@crewreview/core/profiles";
import { api, ApiError, unreachable, type HostAccess, type Preview, type Repo } from "../api.ts";
import { useT } from "../i18n.ts";
import { REQUEST_SELF } from "@crewreview/core/review-request";
import { LabelsSettings } from "./labels.tsx";
import { Card, Empty, ExternalLink, Segmented, Toggle, Pill, SectionHead } from "../ui.tsx";

type Mode = Repo["review"]["mode"];

export function ReposPage({ version }: { version: number }) {
  const t = useT();
  const [repos, setRepos] = useState<Repo[] | undefined>();
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [previews, setPreviews] = useState<Record<string, Preview | "loading" | { failed: string }>>({});
  const preview = async (id: string) => {
    setPreviews((p) => ({ ...p, [id]: "loading" }));
    try {
      const pv = await api.get<Preview>(`/api/repos/${id}/preview`);
      setPreviews((p) => ({ ...p, [id]: pv }));
    } catch (err) {
      setPreviews((p) => ({ ...p, [id]: { failed: unreachable(err) ? t.t("web.setup.unreachable") : err instanceof ApiError ? (err.body?.message ?? err.message) : String(err) } }));
    }
  };
  const load = () => api.get<Repo[]>("/api/repos").then(setRepos, () => setRepos([]));
  // The global criteria (what "follow global" means) and who the crew is on each host.
  const [globals, setGlobals] = useState<Record<string, unknown>>({});
  const [hosts, setHosts] = useState<HostAccess[]>([]);
  useEffect(() => {
    load();
    api.get<{ values: Record<string, unknown> }>("/api/settings").then((s) => setGlobals(s.values), () => {});
    api.get<HostAccess[]>("/api/hosts").then(setHosts, () => {});
  }, [version]);

  const modes = (label: (m: Mode) => string) => (["off", "inbox", "auto"] as Mode[]).map((m) => ({ value: m, label: label(m) }));
  const patch = async (id: string, body: unknown) => {
    setRepos((rs) => rs?.map((r) => (r.id === id ? deepMerge(r, body) : r)));
    try {
      await api.patch(`/api/repos/${id}`, body);
    } catch {
      load();
    }
  };
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError(undefined);
    try {
      await api.post("/api/repos", { url: url.trim() });
      setUrl("");
      load();
    } catch (err) {
      const code = err instanceof ApiError ? err.body?.error : "";
      if (unreachable(err)) return setError(t.t("web.setup.unreachable"));
      setError(code === "exists" ? t.t("web.repos.exists") : code === "no-token" ? t.t("web.log.noToken") : t.t("web.repos.addFailed", { error: err instanceof ApiError ? (err.body?.message ?? code) : String(err) }));
    } finally {
      setBusy(false);
    }
  };
  const remove = async (id: string) => {
    if (!confirm(t.t("web.repos.confirmRemove", { id }))) return;
    await api.del(`/api/repos/${id}`).catch(() => {});
    load();
  };

  return (
    <>
      <SectionHead title={t.t("web.nav.repos")} actions={<a className="btn ghost" href="#/setup">{t.t("web.repos.setup")}</a>} />
      <Card title={t.t("web.repos.add")}>
        <form className="add" onSubmit={add}>
          <input type="url" required placeholder="https://github.com/owner/repo · https://github.com/org" value={url} onChange={(e) => setUrl(e.target.value)} aria-label={t.t("repo.col.url")} />
          <button className="btn primary" disabled={busy}>{t.t("web.repos.addButton")}</button>
        </form>
        <p className="muted small">{t.t("web.repos.addHint")}</p>
        {error && <p className="notice bad">{error}</p>}
      </Card>
      {repos && repos.length === 0 && (
        <Card>
          <Empty>{t.t("repo.none")}</Empty>
        </Card>
      )}
      {(repos ?? []).map((r) => (
        <Card
          key={r.id}
          title={
            <>
              {r.id} {r.scope === "org" && <Pill tone="accent">{t.t(r.kind === "gitlab" ? "repo.group" : "repo.org")}</Pill>} {r.paused && <Pill tone="warn">{t.t("web.repos.pausedPill")}</Pill>}{" "}
              <span className="muted small">{r.kind}</span>
            </>
          }
          actions={
            <>
              <button className="btn ghost" onClick={() => preview(r.id)} disabled={previews[r.id] === "loading"}>
                {t.t("web.repos.preview")}
              </button>
              <ExternalLink href={r.webUrl}>{t.t("web.openOnHost")}</ExternalLink>
              <button className="btn ghost danger" onClick={() => remove(r.id)}>
                {t.t("web.remove")}
              </button>
            </>
          }
        >
          {previews[r.id] && <PreviewBox value={previews[r.id]!} />}
          {r.scope === "org" && (
            <p className="muted small">
              {t.t("web.repos.orgHint")}
              {r.include?.length ? ` ${t.t("web.repos.orgOnly", { list: r.include.join(", ") })}` : ""}
              {r.exclude?.length ? ` ${t.t("web.repos.orgExcept", { list: r.exclude.join(", ") })}` : ""}
            </p>
          )}
          <div className="settings">
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.active")}</strong>
                <p className="muted small">{t.t("web.repos.activeHint")}</p>
              </div>
              <Toggle label={r.paused ? t.t("web.off") : t.t("web.on")} checked={!r.paused} onChange={(on) => patch(r.id, { paused: !on })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.review")}</strong>
                <p className="muted small">{t.t("web.repos.reviewHint")}</p>
              </div>
              <Segmented label={t.t("web.repos.review")} value={r.review.mode} options={modes((m) => t.t(`web.mode.${m}`))} onChange={(mode) => patch(r.id, { review: { mode } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.authors")}</strong>
              </div>
              <Segmented
                label={t.t("web.repos.authors")}
                value={r.review.authors}
                options={(["others", "all", "mine"] as const).map((a) => ({ value: a, label: t.t(`web.authors.${a}`) }))}
                onChange={(authors) => patch(r.id, { review: { authors } })}
              />
            </div>
            <CriteriaSettings repo={r} globals={globals} user={hosts.find((h) => h.kind === r.kind && h.host === r.host)?.user} patch={(body) => patch(r.id, body)} />
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.approve")}</strong>
                <p className="muted small">{t.t("web.repos.approveHint")}</p>
              </div>
              <Segmented
                label={t.t("web.repos.approve")}
                value={r.review.allowApprove === undefined ? "default" : r.review.allowApprove ? "on" : "off"}
                options={[
                  { value: "default" as const, label: t.t("web.repos.approveDefault") },
                  { value: "on" as const, label: t.t("web.on") },
                  { value: "off" as const, label: t.t("web.off") },
                ]}
                onChange={(v) => patch(r.id, { review: { allowApprove: v === "default" ? null : v === "on" } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.profile")}</strong>
                <p className="muted small">{t.t("web.repos.profileHint")}</p>
              </div>
              <select
                value={r.review.profile ?? ""}
                aria-label={t.t("web.repos.profile")}
                onChange={(e) => patch(r.id, { review: { profile: e.target.value === "" ? null : e.target.value } })}
              >
                <option value="">{t.t("web.repos.profileDefault")}</option>
                {REVIEW_PROFILES.map((x) => (
                  <option key={x} value={x}>
                    {t.t(`web.profile.${x}` as never)}
                  </option>
                ))}
              </select>
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.requestSelf")}</strong>
                <p className="muted small">{t.t("web.repos.requestSelfHint")}</p>
              </div>
              <Segmented
                label={t.t("web.repos.requestSelf")}
                value={(r.review.requestSelf ?? "follow") as "follow" | (typeof REQUEST_SELF)[number]}
                options={[
                  { value: "follow" as const, label: t.t("web.criteria.follow", { value: t.t(`web.requestSelf.${String(globals["review.requestSelf"] ?? "off")}` as never) }) },
                  ...REQUEST_SELF.map((v) => ({ value: v, label: t.t(`web.requestSelf.${v}` as never) })),
                ]}
                onChange={(v) => patch(r.id, { review: { requestSelf: v === "follow" ? null : v } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.account")}</strong>
                <p className="muted small">
                  {t.t("web.repos.accountHint")} <a href="#/account">{t.t("web.account.setupLink")}</a>
                </p>
              </div>
              <AccountField repo={r} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.attend")}</strong>
                <p className="muted small">{t.t("web.repos.attendHint")}</p>
              </div>
              <Segmented label={t.t("web.repos.attend")} value={r.attend.mode} options={modes((m) => t.t(`web.mode.${m}`))} onChange={(mode) => patch(r.id, { attend: { mode } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.reReview")}</strong>
                <p className="muted small">{t.t("web.repos.reReviewHint")}</p>
              </div>
              <Segmented
                label={t.t("web.repos.reReview")}
                value={r.attend.reReview === false ? "off" : r.attend.reReviewWho === "all" ? "all" : "commented"}
                options={(["commented", "all", "off"] as const).map((v) => ({ value: v, label: t.t(`web.repos.reReview.${v}`) }))}
                onChange={(v) => patch(r.id, { attend: v === "off" ? { reReview: false } : { reReview: true, reReviewWho: v } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.polish")}</strong>
                <p className="muted small">{t.t("web.repos.polishHint", { rounds: r.attend.maxPolishRounds })}</p>
              </div>
              <Toggle label={r.attend.fromCrew ? t.t("web.on") : t.t("web.off")} checked={r.attend.fromCrew} onChange={(fromCrew) => patch(r.id, { attend: { fromCrew } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.conflicts")}</strong>
                <p className="muted small">{t.t("web.repos.conflictsHint")}</p>
              </div>
              <Toggle label={r.attend.conflicts ? t.t("web.on") : t.t("web.off")} checked={r.attend.conflicts} onChange={(conflicts) => patch(r.id, { attend: { conflicts } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.ci")}</strong>
                <p className="muted small">
                  {t.t("web.repos.ciHint")} {t.tp("web.repos.ciRoundsHint", r.attend.maxCiRounds)}
                </p>
              </div>
              <Toggle label={r.attend.ci ? t.t("web.on") : t.t("web.off")} checked={r.attend.ci} onChange={(ci) => patch(r.id, { attend: { ci } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.autoMerge")}</strong>
                <p className="muted small">{t.t("web.repos.autoMergeHint")}</p>
              </div>
              <Segmented
                label={t.t("web.repos.autoMerge")}
                value={r.attend.autoMerge ?? "default"}
                options={(["default", "off", "squash", "merge", "rebase"] as const).map((v) => ({ value: v, label: t.t(`web.repos.autoMerge.${v}`) }))}
                onChange={(v) => patch(r.id, { attend: { autoMerge: v === "default" ? null : v } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.protected")}</strong>
                <p className="muted small">{t.t("web.repos.protectedHint")}</p>
              </div>
              <Toggle
                label={r.attend.protectedFiles === "auto" ? t.t("web.on") : t.t("web.off")}
                checked={r.attend.protectedFiles === "auto"}
                onChange={(on) => patch(r.id, { attend: { protectedFiles: on ? "auto" : "approve" } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.decide")}</strong>
                <p className="muted small">{t.t("web.repos.decideHint")}</p>
              </div>
              <Toggle
                label={r.attend.decide === "own" ? t.t("web.on") : t.t("web.off")}
                checked={r.attend.decide === "own"}
                onChange={(on) => patch(r.id, { attend: { decide: on ? "own" : "ask" } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.autonomy")}</strong>
                <p className="muted small">{t.t("web.repos.autonomyHint")}</p>
              </div>
              <Toggle
                label={r.attend.autonomy === "full" ? t.t("web.on") : t.t("web.off")}
                checked={r.attend.autonomy === "full"}
                onChange={(on) => patch(r.id, { attend: { autonomy: on ? "full" : "standard" } })}
              />
            </div>
          </div>
          <details className="labels-details">
            <summary>{t.t("web.labels.title")}</summary>
            <LabelsSettings scope={{ kind: "repo", id: r.id, language: r.review.commentLanguage }} version={version} />
          </details>
        </Card>
      ))}
    </>
  );
}

type Follow<T extends string> = T | "follow";

/** What the crew needs from a pull request before it reviews it here; the first four may follow the global setting. */
function CriteriaSettings({ repo: r, globals, user, patch }: { repo: Repo; globals: Record<string, unknown>; user?: string; patch: (body: unknown) => void }) {
  const t = useT();
  const rv = r.review;
  const [bases, setBases] = useState((rv.baseBranches ?? []).join(", "));
  useEffect(() => setBases((rv.baseBranches ?? []).join(", ")), [rv.baseBranches?.join(",")]);
  const [label, setLabel] = useState(rv.askLabel ?? "");
  useEffect(() => setLabel(rv.askLabel ?? ""), [rv.askLabel]);

  const gCi = String(globals["review.ci"] ?? "any") as "any" | "not-failing" | "passing";
  const gConflicts = String(globals["review.conflicts"] ?? "review") as "review" | "skip";
  const gTrigger = String(globals["review.trigger"] ?? "all") as "all" | "asked";
  const gLabel = String(globals["review.askLabel"] ?? "crewreview");
  const trigger = rv.trigger ?? gTrigger;
  const askLabel = rv.askLabel ?? gLabel;
  const follow = (value: string) => t.t("web.criteria.follow", { value });
  // One choice per row: its own, or "follow global", which is saved as null.
  const options = <T extends string>(list: readonly T[], key: "ci" | "conflicts" | "trigger", global: T) => [
    { value: "follow" as Follow<T>, label: follow(t.t(`web.criteria.${key}.${global}` as never)) },
    ...list.map((v) => ({ value: v as Follow<T>, label: t.t(`web.criteria.${key}.${v}` as never) })),
  ];
  const row = (title: string, hint: string, control: ReactNode) => (
    <div className="setting">
      <div>
        <strong>{title}</strong>
        <p className="muted small">{hint}</p>
      </div>
      {control}
    </div>
  );
  const saveBases = () => {
    const list = bases.split(",").map((x) => x.trim()).filter(Boolean);
    if (list.join(",") !== (rv.baseBranches ?? []).join(",")) patch({ review: { baseBranches: list } });
  };
  const saveLabel = () => {
    if (label.trim() !== (rv.askLabel ?? "")) patch({ review: { askLabel: label.trim() === "" ? null : label.trim() } });
  };
  return (
    <>
      <div className="setting">
        <div>
          <strong>{t.t("web.criteria.title")}</strong>
          <p className="muted small">
            {t.t("web.criteria.repoHint")} <a href="#/reviews">{t.t("web.criteria.seeQueue")}</a>
          </p>
        </div>
      </div>
      {row(
        t.t("web.criteria.trigger"),
        trigger === "asked" ? (user ? t.t("web.criteria.trigger.hint.asked", { user, label: askLabel }) : t.t("web.criteria.trigger.hint.askedAnon", { label: askLabel })) : t.t("web.criteria.trigger.hint.all"),
        <Segmented label={t.t("web.criteria.trigger")} value={(rv.trigger ?? "follow") as Follow<"all" | "asked">} options={options(["all", "asked"] as const, "trigger", gTrigger)} onChange={(v) => patch({ review: { trigger: v === "follow" ? null : v } })} />,
      )}
      {trigger === "asked" &&
        row(
          t.t("web.criteria.askLabel"),
          t.t("web.criteria.askLabel.hint"),
          <input className="mono criteria-label-input" value={label} placeholder={gLabel} onChange={(e) => setLabel(e.target.value)} onBlur={saveLabel} onKeyDown={(e) => e.key === "Enter" && saveLabel()} aria-label={t.t("web.criteria.askLabel")} spellCheck={false} autoCapitalize="off" />,
        )}
      {row(
        t.t("web.criteria.ci"),
        t.t("web.criteria.ci.hint"),
        <Segmented label={t.t("web.criteria.ci")} value={(rv.ci ?? "follow") as Follow<"any" | "not-failing" | "passing">} options={options(["any", "not-failing", "passing"] as const, "ci", gCi)} onChange={(v) => patch({ review: { ci: v === "follow" ? null : v } })} />,
      )}
      {row(
        t.t("web.criteria.conflicts"),
        t.t("web.criteria.conflicts.hint"),
        <Segmented label={t.t("web.criteria.conflicts")} value={(rv.conflicts ?? "follow") as Follow<"review" | "skip">} options={options(["review", "skip"] as const, "conflicts", gConflicts)} onChange={(v) => patch({ review: { conflicts: v === "follow" ? null : v } })} />,
      )}
      {row(t.t("web.criteria.drafts"), t.t("web.criteria.drafts.hint"), <Toggle label={rv.reviewDrafts ? t.t("web.on") : t.t("web.off")} checked={!!rv.reviewDrafts} onChange={(reviewDrafts) => patch({ review: { reviewDrafts } })} />)}
      {row(t.t("web.criteria.bots"), t.t("web.criteria.bots.hint"), <Toggle label={rv.reviewBots ? t.t("web.on") : t.t("web.off")} checked={!!rv.reviewBots} onChange={(reviewBots) => patch({ review: { reviewBots } })} />)}
      {row(
        t.t("web.criteria.bases"),
        t.t("web.criteria.bases.hint"),
        <input className="mono criteria-label-input" value={bases} placeholder="main, develop" onChange={(e) => setBases(e.target.value)} onBlur={saveBases} onKeyDown={(e) => e.key === "Enter" && saveBases()} aria-label={t.t("web.criteria.bases")} spellCheck={false} autoCapitalize="off" />,
      )}
    </>
  );
}

function AccountField({ repo }: { repo: Repo }) {
  const t = useT();
  const [value, setValue] = useState(repo.review.account ?? "");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ ok?: string; bad?: string }>({});
  useEffect(() => setValue(repo.review.account ?? ""), [repo.review.account]);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setState({});
    try {
      const r = await api.patch<{ ok: boolean; user?: string }>(`/api/repos/${repo.id}`, { review: { account: value.trim() } });
      setState({ ok: r.user ? t.t("web.repos.accountAs", { user: r.user }) : undefined });
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setState({ bad: unreachable(err) ? t.t("web.setup.unreachable") : b?.problem ? t.t(`account.error.${b.problem}` as never, { name: b.name ?? value, message: b.message ?? "" }) : String(err) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <form className="account" onSubmit={save}>
      <div className="add">
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={t.t("web.repos.accountPlaceholder")} aria-label={t.t("web.repos.account")} spellCheck={false} autoCapitalize="off" />
        <button className="btn ghost" disabled={busy || value.trim() === (repo.review.account ?? "")}>
          {t.t("web.repos.accountSave")}
        </button>
      </div>
      {state.ok && <p className="ok-text small">{state.ok}</p>}
      {state.bad && <p className="bad-text small">{state.bad}</p>}
    </form>
  );
}

function deepMerge<T>(a: T, b: any): T {
  const out: any = Array.isArray(a) ? [...(a as any)] : { ...(a as any) };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = v && typeof v === "object" && !Array.isArray(v) ? deepMerge(out[k] ?? {}, v) : v;
  return out;
}

export function PreviewBox({ value }: { value: Preview | "loading" | { failed: string } }) {
  const t = useT();
  if (value === "loading") return <p className="notice">{t.t("web.loading")}</p>;
  if ("failed" in value) return <p className="notice warn">{value.failed}</p>;
  const p = value;
  const skipped = Object.entries(p.skipped).map(([reason, n]) => `${t.t(`skip.${reason}` as never)} (${n})`);
  return (
    <div className="notice preview">
      <strong>{t.t("preview.title", { link: p.link, prs: p.pullRequests, repos: p.repos })}</strong>
      {p.totalRepos !== undefined && <p>{t.t("preview.inOrg", { total: p.totalRepos, open: p.repos })}</p>}
      {p.org && p.repoNames.length > 0 && <p className="muted small">{t.t("preview.names", { list: p.repoNames.slice(0, 12).join(", ") + (p.repoNames.length > 12 ? "…" : "") })}</p>}
      <p>{p.wouldReview.length ? t.t("preview.would", { count: p.wouldReview.length, perCycle: p.perCycle, runs: p.agentRuns }) : t.t("preview.none")}</p>
      {p.wouldReview.length > 0 && (
        <ul className="small">
          {p.wouldReview.slice(0, 10).map((w) => (
            <li key={w.url}>
              <ExternalLink href={w.url} className="mono">
                {w.repo}#{w.number}
              </ExternalLink>{" "}
              <span className="muted">{w.title}</span>
            </li>
          ))}
        </ul>
      )}
      {skipped.length > 0 && <p className="muted small">{t.t("preview.skipped", { list: skipped.join(", ") })}</p>}
      {p.ownOpen > 0 && <p className="muted small">{t.t("preview.own", { count: p.ownOpen })}</p>}
      {(p.skipped.own ?? 0) > 0 && p.wouldReview.length === 0 && (
        <p className="small">
          {t.t("web.preview.solo")} <a href="#/account">{t.t("web.account.setupLink")}</a>
        </p>
      )}
      {p.budget && <p className="muted small">{t.t("preview.budget", { used: p.budget.used, limit: p.budget.limit })}</p>}
      {p.errors.map((e) => (
        <p key={e.repo} className="bad-text small">
          {t.t("preview.error", { repo: e.repo, error: e.error === "no-token" ? t.t("web.log.noToken") : e.error })}
        </p>
      ))}
      <p className="muted small">{t.t("preview.note")}</p>
    </div>
  );
}
