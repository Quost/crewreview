import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { changesTo, repoDefaultState, repoResetBody, repoState } from "@crewreview/core/draft";
import { REQUEST_SELF } from "@crewreview/core/review-request";
import type { Translator } from "@crewreview/i18n";
import { api, ApiError, getDefaults, unreachable, type Defaults, type HostAccess, type Preview, type Repo } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { Segmented, Toggle } from "../components/controls.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { LabelsSettings } from "../components/labels-settings.tsx";
import { Pill } from "../components/pill.tsx";
import { PreviewBox } from "../components/preview-box.tsx";
import { ResetButton, ResetDialog, type ResetRow } from "../components/reset.tsx";
import { RepoStyle } from "../components/review-style.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useAction } from "../data/action.ts";
import { isOffline } from "../data/live.ts";
import { useResource } from "../data/resource.ts";
import { toast } from "../data/toasts.ts";
import { errorText } from "../errors.ts";
import { UnsavedBadge, useUnsavedGuard } from "../guard.tsx";
import { useT } from "../i18n.ts";
import { Link, useRoute } from "../router.tsx";

type Mode = Repo["review"]["mode"];

export function ReposPage() {
  const t = useT();
  const route = useRoute();
  const list = useResource<Repo[]>("/api/repos");
  const repos = list.data;
  const [url, setUrl] = useState("");
  // Repositories with a reset filled in and waiting to be saved: their settings are shown but not editable meanwhile.
  const [resetting, setResetting] = useState<Set<string>>(new Set());
  const setPending = (id: string, on: boolean) =>
    setResetting((s) => {
      if (s.has(id) === on) return s;
      const next = new Set(s);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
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
  const load = () => void list.reload();
  // The global criteria (what "follow global" means) and who the crew is on each host.
  const globals = useResource<{ values: Record<string, unknown> }>("/api/settings").data?.values ?? {};
  const hosts = useResource<HostAccess[]>("/api/hosts").data ?? [];

  // #/repos/<id> opens on one repository: it is scrolled to and marked.
  const focus = route.param;
  useEffect(() => {
    if (focus && repos?.some((r) => r.id === focus)) document.getElementById(`repo-${focus}`)?.scrollIntoView({ block: "start" });
  }, [focus, !!repos]);

  const modes = (label: (m: Mode) => string) => (["off", "inbox", "auto"] as Mode[]).map((m) => ({ value: m, label: label(m) }));
  // A switch shows its new place at once; if the daemon refuses, it goes back and says why.
  const patch = async (id: string, body: unknown) => {
    if (isOffline()) return void toast.warn(t.t("web.offline.action"));
    list.mutate((rs) => (rs ?? []).map((r) => (r.id === id ? deepMerge(r, body) : r)));
    try {
      await api.patch(`/api/repos/${id}`, body);
    } catch (err) {
      toast.bad(t.t("web.settings.failed", { error: errorText(t, err) }));
      load();
    }
  };
  const addRepo = useAction((link: string) => api.post("/api/repos", { url: link }), {
    success: () => t.t("web.repos.added"),
    error: (err) => {
      const code = err instanceof ApiError ? err.body?.error : "";
      if (unreachable(err)) return t.t("web.setup.unreachable");
      return code === "exists" ? t.t("web.repos.exists") : code === "no-token" ? t.t("web.log.noToken") : t.t("web.repos.addFailed", { error: err instanceof ApiError ? (err.body?.message ?? code) : String(err) });
    },
    invalidate: ["/api/repos"],
  });
  const add = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    if ((await addRepo.run(url.trim())) !== undefined) setUrl("");
  };
  // Removing asks first in a dialog; a removal that fails says why instead of leaving the repository there silently.
  const [removing, setRemoving] = useState<string | undefined>();
  const removeRepo = useAction((id: string) => api.del(`/api/repos/${id}`), {
    error: (err, id) => t.t("web.repos.removeFailed", { id, error: errorText(t, err) }),
    invalidate: ["/api/repos"],
  });
  const remove = (id: string) => {
    setRemoving(undefined);
    void removeRepo.run(id);
  };

  return (
    <>
      <SectionHead
        title={t.t("web.nav.repos")}
        actions={
          <Link className="btn ghost" to={{ page: "setup" }}>
            {t.t("web.repos.setup")}
          </Link>
        }
      />
      <Card title={t.t("web.repos.add")}>
        <form className="add" onSubmit={add}>
          <input type="url" required placeholder="https://github.com/owner/repo · https://github.com/org" value={url} onChange={(e) => setUrl(e.target.value)} aria-label={t.t("repo.col.url")} />
          <button className="btn primary" disabled={addRepo.busy || !!addRepo.blocked} title={addRepo.blocked}>
            {t.t("web.repos.addButton")}
          </button>
        </form>
        <p className="muted small">{t.t("web.repos.addHint")}</p>
      </Card>
      {list.error !== undefined && (
        <Card>
          <ErrorState error={list.error} onRetry={load} />
        </Card>
      )}
      {!repos && list.error === undefined && (
        <Card>
          <Skeleton lines={6} />
        </Card>
      )}
      {repos && repos.length === 0 && (
        <Card>
          <Empty>{t.t("repo.none")}</Empty>
        </Card>
      )}
      {(repos ?? []).map((r) => (
        <Card
          key={r.id}
          id={`repo-${r.id}`}
          className={r.id === focus ? "focus" : ""}
          title={
            <>
              <Link to={{ page: "repos", param: r.id }} className="card-link" current={r.id === focus}>
                {r.id}
              </Link>{" "}
              {r.scope === "org" && <Pill tone="accent">{t.t(r.kind === "gitlab" ? "repo.group" : "repo.org")}</Pill>} {r.paused && <Pill tone="warn">{t.t("web.repos.pausedPill")}</Pill>}{" "}
              <span className="muted small">{r.kind}</span>
            </>
          }
          actions={
            <>
              <button className="btn ghost" onClick={() => preview(r.id)} disabled={previews[r.id] === "loading"}>
                {t.t("web.repos.preview")}
              </button>
              <ExternalLink href={r.webUrl}>{t.t("web.openOnHost")}</ExternalLink>
              <button className="btn ghost danger" disabled={removeRepo.isBusy(r.id) || !!removeRepo.blocked} title={removeRepo.blocked} onClick={() => setRemoving(r.id)}>
                {t.t("web.remove")}
              </button>
            </>
          }
        >
          {previews[r.id] && <PreviewBox value={previews[r.id]!} />}
          <RepoReset repo={r} onPending={(on) => setPending(r.id, on)} save={async (body) => { await api.patch(`/api/repos/${r.id}`, body); await list.reload(); }} />
          {r.scope === "org" && (
            <p className="muted small">
              {t.t("web.repos.orgHint")}
              {r.include?.length ? ` ${t.t("web.repos.orgOnly", { list: r.include.join(", ") })}` : ""}
              {r.exclude?.length ? ` ${t.t("web.repos.orgExcept", { list: r.exclude.join(", ") })}` : ""}
            </p>
          )}
          <div className={`settings${resetting.has(r.id) ? " inert-pending" : ""}`} inert={resetting.has(r.id)}>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.active")}</strong>
                <p className="muted small">{t.t("web.repos.activeHint")}</p>
              </div>
              <Toggle name={t.t("web.repos.active")} label={r.paused ? t.t("web.off") : t.t("web.on")} checked={!r.paused} onChange={(on) => patch(r.id, { paused: !on })} />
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
            <RepoStyle repo={r} save={async (body) => { await api.patch(`/api/repos/${r.id}`, body); await list.reload(); }} />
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
                  {t.t("web.repos.accountHint")} <Link to={{ page: "account" }}>{t.t("web.account.setupLink")}</Link>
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
                <strong>{t.t("web.repos.attendAuthors")}</strong>
                <p className="muted small">{t.t("web.repos.attendAuthorsHint")}</p>
              </div>
              <Segmented
                label={t.t("web.repos.attendAuthors")}
                value={r.attend.authors ?? "mine"}
                options={(["mine", "all", "others"] as const).map((a) => ({ value: a, label: t.t(`web.attendAuthors.${a}`) }))}
                onChange={(authors) => patch(r.id, { attend: { authors } })}
              />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.polish")}</strong>
                <p className="muted small">{t.t("web.repos.polishHint", { rounds: r.attend.maxPolishRounds })}</p>
              </div>
              <Toggle name={t.t("web.repos.polish")} label={r.attend.fromCrew ? t.t("web.on") : t.t("web.off")} checked={r.attend.fromCrew} onChange={(fromCrew) => patch(r.id, { attend: { fromCrew } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.conflicts")}</strong>
                <p className="muted small">{t.t("web.repos.conflictsHint")}</p>
              </div>
              <Toggle name={t.t("web.repos.conflicts")} label={r.attend.conflicts ? t.t("web.on") : t.t("web.off")} checked={r.attend.conflicts} onChange={(conflicts) => patch(r.id, { attend: { conflicts } })} />
            </div>
            <div className="setting">
              <div>
                <strong>{t.t("web.repos.ci")}</strong>
                <p className="muted small">
                  {t.t("web.repos.ciHint")} {t.tp("web.repos.ciRoundsHint", r.attend.maxCiRounds)}
                </p>
              </div>
              <Toggle name={t.t("web.repos.ci")} label={r.attend.ci ? t.t("web.on") : t.t("web.off")} checked={r.attend.ci} onChange={(ci) => patch(r.id, { attend: { ci } })} />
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
              <Toggle name={t.t("web.repos.protected")}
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
              <Toggle name={t.t("web.repos.decide")}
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
              <Toggle name={t.t("web.repos.autonomy")}
                label={r.attend.autonomy === "full" ? t.t("web.on") : t.t("web.off")}
                checked={r.attend.autonomy === "full"}
                onChange={(on) => patch(r.id, { attend: { autonomy: on ? "full" : "standard" } })}
              />
            </div>
          </div>
          <details className="labels-details" inert={resetting.has(r.id)}>
            <summary>{t.t("web.labels.title")}</summary>
            <LabelsSettings scope={{ kind: "repo", id: r.id, language: r.review.commentLanguage }} />
          </details>
        </Card>
      ))}
      {removing && (
        <ConfirmDialog
          title={t.t("web.repos.removeTitle", { id: removing })}
          confirm={t.t("web.remove")}
          keep={t.t("web.keep")}
          danger
          onConfirm={() => remove(removing)}
          onCancel={() => setRemoving(undefined)}
        >
          {t.t("web.repos.confirmRemove")}
        </ConfirmDialog>
      )}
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
            {t.t("web.criteria.repoHint")} <Link to={{ page: "reviews" }}>{t.t("web.criteria.seeQueue")}</Link>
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
      {row(t.t("web.criteria.drafts"), t.t("web.criteria.drafts.hint"), <Toggle name={t.t("web.criteria.drafts")} label={rv.reviewDrafts ? t.t("web.on") : t.t("web.off")} checked={!!rv.reviewDrafts} onChange={(reviewDrafts) => patch({ review: { reviewDrafts } })} />)}
      {row(t.t("web.criteria.bots"), t.t("web.criteria.bots.hint"), <Toggle name={t.t("web.criteria.bots")} label={rv.reviewBots ? t.t("web.on") : t.t("web.off")} checked={!!rv.reviewBots} onChange={(reviewBots) => patch({ review: { reviewBots } })} />)}
      {row(
        t.t("web.criteria.bases"),
        t.t("web.criteria.bases.hint"),
        <input className="mono criteria-label-input" value={bases} placeholder="main, develop" onChange={(e) => setBases(e.target.value)} onBlur={saveBases} onKeyDown={(e) => e.key === "Enter" && saveBases()} aria-label={t.t("web.criteria.bases")} spellCheck={false} autoCapitalize="off" />,
      )}
    </>
  );
}

/** A repository's reset: the labels of its values in a reset list (key from repoState). */
function repoRows(t: Translator, r: Repo, d: Defaults): ResetRow[] {
  const follow = t.t("web.reset.follow");
  const on = (v: unknown) => (v ? t.t("web.on") : t.t("web.off"));
  const or = (v: unknown, f: (x: string) => string) => (v === null || v === undefined ? follow : f(String(v)));
  const own = (v: unknown) => (v === "own" ? t.t("web.reset.own") : follow);
  const rows: Record<string, [string, (v: unknown) => string]> = {
    "review.mode": [t.t("web.repos.review"), (v) => t.t(`web.mode.${String(v)}` as never)],
    "review.authors": [t.t("web.repos.authors"), (v) => t.t(`web.authors.${String(v)}` as never)],
    "review.trigger": [t.t("web.criteria.trigger"), (v) => or(v, (x) => t.t(`web.criteria.trigger.${x}` as never))],
    "review.askLabel": [t.t("web.criteria.askLabel"), (v) => or(v, String)],
    "review.ci": [t.t("web.criteria.ci"), (v) => or(v, (x) => t.t(`web.criteria.ci.${x}` as never))],
    "review.conflicts": [t.t("web.criteria.conflicts"), (v) => or(v, (x) => t.t(`web.criteria.conflicts.${x}` as never))],
    "review.reviewDrafts": [t.t("web.criteria.drafts"), on],
    "review.reviewBots": [t.t("web.criteria.bots"), on],
    "review.baseBranches": [t.t("web.criteria.bases"), (v) => ((v as string[]).length ? (v as string[]).join(", ") : t.t("web.reset.empty"))],
    "review.allowApprove": [t.t("web.repos.approve"), (v) => or(v, (x) => (x === "true" ? t.t("web.on") : t.t("web.off")))],
    "review.style": [t.t("web.goals.title"), own],
    "review.look": [t.t("web.labels.title"), own],
    "review.requestSelf": [t.t("web.repos.requestSelf"), (v) => or(v, (x) => t.t(`web.requestSelf.${x}` as never))],
    "attend.mode": [t.t("web.repos.attend"), (v) => t.t(`web.mode.${String(v)}` as never)],
    "attend.reReview": [t.t("web.repos.reReview"), (v) => t.t(`web.repos.reReview.${String(v)}` as never)],
    "attend.fromCrew": [t.t("web.repos.polish"), on],
    "attend.conflicts": [t.t("web.repos.conflicts"), on],
    "attend.ci": [t.t("web.repos.ci"), on],
    "attend.autoMerge": [t.t("web.repos.autoMerge"), (v) => or(v, (x) => t.t(`web.repos.autoMerge.${x}` as never))],
    "attend.protectedFiles": [t.t("web.repos.protected"), (v) => on(v === "auto")],
    "attend.decide": [t.t("web.repos.decide"), (v) => on(v === "own")],
    "attend.autonomy": [t.t("web.repos.autonomy"), (v) => on(v === "full")],
  };
  return changesTo(repoState(r), repoDefaultState(d.repo)).map((c) => ({ label: rows[c.key]![0], from: rows[c.key]![1](c.from), to: rows[c.key]![1](c.to) }));
}

/**
 * "Reset to recommended defaults" for one repository: a confirmation lists what changes, then the reset waits as a
 * draft (the settings below lock) until it is saved or undone. Account, pause and an organization's filters stay.
 */
function RepoReset({ repo, save, onPending }: { repo: Repo; save: (body: unknown) => Promise<void>; onPending: (on: boolean) => void }) {
  const t = useT();
  const [asking, setAsking] = useState<{ rows: ResetRow[]; defaults: Defaults } | undefined>();
  const [pending, setPendingBody] = useState<{ body: unknown; count: number } | undefined>();
  const [busy, setBusy] = useState(false);
  const set = (p: typeof pending) => (setPendingBody(p), onPending(!!p));
  useEffect(() => () => onPending(false), []);
  const commit = async (): Promise<boolean> => {
    if (!pending) return true;
    setBusy(true);
    try {
      await save(pending.body);
      set(undefined);
      return true;
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      toast.bad(unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.settings.failed", { error: b?.error ?? String(err) }));
      return false;
    } finally {
      setBusy(false);
    }
  };
  useUnsavedGuard(!!pending, { label: `${t.t("web.reset.button")} (${repo.id})`, save: commit, discard: () => set(undefined) });
  const ask = async () => {
    try {
      const defaults = await getDefaults();
      setAsking({ rows: repoRows(t, repo, defaults), defaults });
    } catch (err) {
      toast.bad(unreachable(err) ? t.t("web.setup.unreachable") : errorText(t, err));
    }
  };
  return (
    <div className="row">
      {pending ? (
        <>
          <span>{t.tp("web.reset.repoPending", pending.count)}</span>
          <button type="button" className="btn primary sm" disabled={busy} onClick={() => void commit()}>
            {t.t("web.settings.save")}
          </button>
          <button type="button" className="btn ghost sm" disabled={busy} onClick={() => set(undefined)}>
            {t.t("web.settings.undo")}
          </button>
        </>
      ) : (
        <ResetButton what={repo.id} onClick={ask} />
      )}
      <UnsavedBadge dirty={!!pending} />
      {asking && (
        <ResetDialog
          title={t.t("web.reset.titleRepo", { repo: repo.id })}
          rows={asking.rows}
          onConfirm={() => (set(asking.rows.length ? { body: repoResetBody(asking.defaults.repo), count: asking.rows.length } : undefined), setAsking(undefined))}
          onCancel={() => setAsking(undefined)}
        />
      )}
    </div>
  );
}

function AccountField({ repo }: { repo: Repo }) {
  const t = useT();
  const [value, setValue] = useState(repo.review.account ?? "");
  const [busy, setBusy] = useState(false);
  const [state, setState] = useState<{ ok?: string; bad?: string }>({});
  useEffect(() => setValue(repo.review.account ?? ""), [repo.review.account]);
  const dirty = value.trim() !== (repo.review.account ?? "");
  const save = async (): Promise<boolean> => {
    setBusy(true);
    setState({});
    try {
      const r = await api.patch<{ ok: boolean; user?: string }>(`/api/repos/${repo.id}`, { review: { account: value.trim() } });
      setState({ ok: r.user ? t.t("web.repos.accountAs", { user: r.user }) : undefined });
      return true;
    } catch (err) {
      const b = err instanceof ApiError ? err.body : undefined;
      setState({ bad: unreachable(err) ? t.t("web.setup.unreachable") : b?.problem ? t.t(`account.error.${b.problem}` as never, { name: b.name ?? value, message: b.message ?? "" }) : String(err) });
      return false;
    } finally {
      setBusy(false);
    }
  };
  useUnsavedGuard(dirty, { label: `${t.t("web.repos.account")} (${repo.id})`, save, discard: () => setValue(repo.review.account ?? "") });
  return (
    <form className="account" onSubmit={(e) => (e.preventDefault(), void save())}>
      <div className="add">
        <input value={value} onChange={(e) => setValue(e.target.value)} placeholder={t.t("web.repos.accountPlaceholder")} aria-label={t.t("web.repos.account")} spellCheck={false} autoCapitalize="off" />
        <button className="btn ghost" disabled={busy || !dirty}>
          {t.t("web.repos.accountSave")}
        </button>
        <UnsavedBadge dirty={dirty} />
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
