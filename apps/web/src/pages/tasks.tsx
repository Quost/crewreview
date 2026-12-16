import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, unreachable, type Repo, type SkillsCatalog, type TaskInfo } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { ConfirmDialog } from "../components/dialog.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { Pill } from "../components/pill.tsx";
import { RelativeTime } from "../components/relative-time.tsx";
import { Empty, ErrorState, Skeleton } from "../components/states.tsx";
import { useAction } from "../data/action.ts";
import { useResource } from "../data/resource.ts";
import { errorText } from "../errors.ts";
import { useT } from "../i18n.ts";
import { Link, navigate, useRoute } from "../router.tsx";

type Tone = "ok" | "warn" | "bad" | "live" | "accent" | undefined;

export function stageTone(stage: TaskInfo["stage"]): Tone {
  if (stage === "approval" || stage === "ready") return "warn";
  if (stage === "done") return "ok";
  if (stage === "failed") return "bad";
  if (stage === "cancelled") return undefined;
  return "live";
}

const MARK = { todo: "○", doing: "◐", done: "●", blocked: "!" } as const;

export function TasksPage() {
  const t = useT();
  const route = useRoute();
  const catalog = useResource<SkillsCatalog>("/api/skills");
  const list = useResource<TaskInfo[]>("/api/tasks");
  const tasks = list.data;
  // The address keeps the task open (#/tasks/<id>); without one, the newest opens, in place of the address.
  const selected = route.param ?? tasks?.[0]?.id;
  useEffect(() => {
    if (!route.param && selected) navigate({ page: "tasks", param: selected }, { replace: true });
  }, [route.param, selected]);
  const detail = useResource<TaskInfo>(selected ? `/api/tasks/${selected}` : null);
  const current = detail.data;
  const [asking, setAsking] = useState(false);

  const act = useAction(
    async (action: "approve" | "cancel" | "run", id: string) => {
      const next = await api.post<TaskInfo>(`/api/tasks/${id}/${action}`);
      detail.mutate(next);
      return next;
    },
    { error: (err) => (unreachable(err) ? t.t("web.setup.unreachable") : t.t("web.action.failed", { error: errorText(t, err) })), invalidate: ["/api/tasks"] },
  );
  const run = (action: "approve" | "cancel" | "run") => {
    setAsking(false);
    if (current) void act.run(action, current.id);
  };
  const busy = act.busy || !!act.blocked;

  const needsYou = (s: TaskInfo["stage"]) => s === "approval" || s === "ready";
  return (
    <>
      <SectionHead title={t.t("web.nav.tasks")} />
      <p className="muted lead">{t.t("web.tasks.intro")}</p>
      <NewTask onCreated={(id) => navigate({ page: "tasks", param: id })} />
      {catalog.data && <SkillsCard catalog={catalog.data} />}
      {catalog.error !== undefined && !catalog.data && (
        <Card title={t.t("web.skills.title")}>
          <ErrorState error={catalog.error} onRetry={() => void catalog.reload()} />
        </Card>
      )}
      {list.error !== undefined && (
        <Card>
          <ErrorState error={list.error} onRetry={() => void list.reload()} />
        </Card>
      )}
      {!tasks && list.error === undefined && (
        <Card>
          <Skeleton rows={3} />
        </Card>
      )}
      {tasks && tasks.length === 0 && list.error === undefined && (
        <Card>
          <Empty>{t.t("web.tasks.empty")}</Empty>
        </Card>
      )}
      {tasks && tasks.length > 0 && (
        <div className="split">
          <Card className="list">
            <ul className="items">
              {tasks.map((k) => {
                const steps = k.plan?.steps ?? [];
                return (
                  <li key={k.id}>
                    <Link to={{ page: "tasks", param: k.id }} className={k.id === selected ? "item on" : "item"} current={k.id === selected}>
                      <span className="item-top">
                        <Pill tone={stageTone(k.stage)}>{t.t(`task.stage.${k.stage}` as never)}</Pill>
                        <span className="mono small">{k.repo}</span>
                      </span>
                      <span className="item-title">{k.plan?.title ?? k.text.split("\n")[0]}</span>
                      <span className="muted small">
                        {steps.length ? `${t.t("web.tasks.steps", { done: steps.filter((s) => s.status === "done").length, total: steps.length })} · ` : ""}
                        <RelativeTime at={k.updatedAt} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </Card>
          <Card
            className="detail"
            title={current ? (current.plan?.title ?? current.text.split("\n")[0]) : undefined}
            actions={
              current && (
                <>
                  {current.pr && <ExternalLink href={current.pr.url}>{t.t("web.tasks.openPr")}</ExternalLink>}
                  {!["done", "cancelled"].includes(current.stage) && (
                    <button className="btn ghost danger" disabled={busy} title={act.blocked} onClick={() => setAsking(true)}>
                      {t.t("web.tasks.cancel")}
                    </button>
                  )}
                  {["planning", "building", "reviewing", "opening"].includes(current.stage) && (
                    <button className="btn ghost" disabled={busy} title={act.blocked} onClick={() => run("run")}>
                      {t.t("web.tasks.run")}
                    </button>
                  )}
                  {needsYou(current.stage) && (
                    <button className="btn primary" disabled={busy} title={act.blocked} onClick={() => run("approve")}>
                      {current.stage === "approval" ? t.t("web.tasks.approvePlan") : t.t("web.tasks.approveOpen")}
                    </button>
                  )}
                </>
              )
            }
          >
            {detail.error !== undefined && !current ? (
              <ErrorState error={detail.error} onRetry={() => void detail.reload()} />
            ) : !current ? (
              <Skeleton lines={5} />
            ) : (
              <TaskDetail k={current} catalog={catalog.data} />
            )}
          </Card>
        </div>
      )}
      {asking && current && (
        <ConfirmDialog
          title={t.t("web.tasks.cancelTitle")}
          confirm={t.t("web.tasks.cancelConfirm")}
          keep={t.t("web.keep")}
          danger
          onConfirm={() => run("cancel")}
          onCancel={() => setAsking(false)}
        >
          {t.t("web.tasks.confirmCancel")}
        </ConfirmDialog>
      )}
    </>
  );
}

function TaskDetail({ k, catalog }: { k: TaskInfo; catalog?: SkillsCatalog }) {
  const t = useT();
  const used = catalog?.tasks.map((id) => catalog.skills.find((s) => s.id === id)?.title).filter(Boolean);
  return (
    <div className="task">
      <p>{k.text}</p>
      <p className="muted small mono">
        {k.repo} · {k.branch} → {k.base} · {t.t(`web.tasks.as.${k.as ?? "you"}` as never)} · {t.t(`web.tasks.mode.${k.mode}` as never)}
      </p>
      <p>
        <Pill tone={stageTone(k.stage)}>{t.t(`task.stage.${k.stage}` as never)}</Pill>
        {k.waitingUntil && k.waitingUntil > Date.now() && <span className="muted small"> {t.t("web.tasks.waiting", { when: new Date(k.waitingUntil).toLocaleTimeString(t.locale, { hour: "2-digit", minute: "2-digit" }) })}</span>}
      </p>
      {used && used.length > 0 && <p className="muted small">{t.t("web.tasks.skills", { names: used.join(" · ") })}</p>}
      {k.error && <p className="notice bad">{k.error}</p>}
      {k.stage === "approval" && <p className="notice warn">{t.t("web.tasks.approvalHint")}</p>}
      {k.stage === "ready" && <p className="notice warn">{t.t("web.tasks.readyHint", { branch: k.branch })}</p>}
      {k.plan && (
        <>
          <h3>{t.t("web.tasks.plan")}</h3>
          <p>{k.plan.summary}</p>
          <ul className="steps">
            {k.plan.steps.map((s) => (
              <li key={s.id} className={`step-${s.status}`}>
                <span className="mark" aria-label={t.t(`web.tasks.step.${s.status}` as never)}>{MARK[s.status]}</span>
                <div>
                  <strong>{s.title}</strong>
                  {s.detail && <p className="small">{s.detail}</p>}
                  {s.files.length > 0 && <p className="muted small mono">{s.files.join(", ")}</p>}
                </div>
              </li>
            ))}
          </ul>
          {k.plan.risks.length > 0 && (
            <>
              <h3>{t.t("web.tasks.risks")}</h3>
              <ul className="small">
                {k.plan.risks.map((r) => (
                  <li key={r}>{r}</li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
      {k.lastReview && (
        <>
          <h3>{t.t("web.tasks.selfReview")}</h3>
          <p className="small">{t.t("web.tasks.reviewSummary", { findings: k.lastReview.findings, blocking: k.lastReview.blocking, rounds: k.reviewRounds })}</p>
          {k.lastReview.items && k.lastReview.items.length > 0 && (
            <ul className="small">
              {k.lastReview.items.map((f) => (
                <li key={`${f.path}:${f.line}:${f.title}`}>
                  <Pill>{t.t(`severity.${f.severity}` as never)}</Pill> <span className="mono">{`${f.path}:${f.line}`}</span> {f.title}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {k.handoffs.length > 0 && (
        <>
          <h3>{t.t("web.tasks.handoffs")}</h3>
          <ol className="handoffs">
            {[...k.handoffs].reverse().map((h) => (
              <li key={h.n}>
                <span className="muted small mono">
                  #{h.n} · {t.t(`task.role.${h.role}` as never)} · {h.seat} · <RelativeTime at={h.at} />
                </span>
                {h.cut && <p className="notice warn small">{t.t("web.tasks.cut", { reason: h.cut })}</p>}
                {h.done.length > 0 && <p className="small">{t.t("web.tasks.handoffDone", { steps: h.done.join(", ") })}</p>}
                {h.next && <p className="small">{t.t("web.tasks.handoffNext", { next: h.next })}</p>}
                {h.blockers.length > 0 && <p className="small bad-text">{t.t("web.tasks.handoffBlocked", { blockers: h.blockers.join("; ") })}</p>}
              </li>
            ))}
          </ol>
        </>
      )}
      <p className="muted small">{t.t("web.tasks.ledger", { id: k.id })}</p>
    </div>
  );
}

/** The skills catalog: what each agent role is told to do, in full. Lenses come after the rest. */
function SkillsCard({ catalog }: { catalog: SkillsCatalog }) {
  const t = useT();
  const ordered = [...catalog.skills.filter((s) => s.kind !== "lens"), ...catalog.skills.filter((s) => s.kind === "lens")];
  return (
    <Card title={t.t("web.skills.title")}>
      <p className="muted small">
        {t.t("web.skills.intro")} <Link to={{ page: "lenses" }}>{t.t("web.lenses.openStudio")}</Link>
      </p>
      <div className="skills">
        {ordered.map((s) => {
          const used = catalog.tasks.includes(s.id) || (s.kind === "lens" && catalog.tasks.includes("review"));
          return (
            <details key={s.id} className="skill">
              <summary>
                <strong>{s.title}</strong> <Pill>{t.t(`web.skills.kind.${s.kind}` as never)}</Pill>
                {used && (
                  <>
                    {" "}
                    <Pill tone="accent">{t.t("web.skills.usedByTasks")}</Pill>
                  </>
                )}
                <span className="muted small skill-desc">{s.description}</span>
              </summary>
              <p className="muted small">{t.t("web.skills.roles", { roles: s.roles.map((r) => t.t(`web.team.role.${r}` as never)).join(", ") })}</p>
              <pre className="skill-body">{s.body}</pre>
            </details>
          );
        })}
      </div>
    </Card>
  );
}

function NewTask({ onCreated }: { onCreated: (id: string) => void }) {
  const t = useT();
  // The same list as the nav and the Repositories page: read once.
  const all = useResource<Repo[]>("/api/repos");
  const repos = (all.data ?? []).filter((r) => r.scope !== "org");
  const [picked, setRepo] = useState("");
  const repo = picked || repos[0]?.id || "";
  const [text, setText] = useState("");
  const [as, setAs] = useState<"you" | "crew">("you");
  const [auto, setAuto] = useState(false);
  const chosen = repos.find((r) => r.id === repo);
  useEffect(() => setAs(chosen?.review.account ? "crew" : "you"), [chosen?.review.account]);
  const create = useAction((body: { repo: string; text: string; mode: string; as: string }) => api.post<{ id: string }>("/api/tasks", body), {
    success: () => t.t("web.tasks.started"),
    error: (err) => {
      const code = err instanceof ApiError ? err.body?.error : "";
      return unreachable(err) ? t.t("web.setup.unreachable") : code === "no-token" ? t.t("web.log.noToken") : t.t(`web.tasks.err.${code || "failed"}` as never);
    },
    invalidate: ["/api/tasks"],
  });
  const start = async (e: FormEvent) => {
    e.preventDefault();
    if (!repo || !text.trim()) return;
    const r = await create.run({ repo, text: text.trim(), mode: auto ? "auto" : "inbox", as });
    if (!r) return;
    setText("");
    onCreated(r.id);
  };
  if (all.error !== undefined && !all.data)
    return (
      <Card title={t.t("web.tasks.new")}>
        <ErrorState error={all.error} onRetry={() => void all.reload()} />
      </Card>
    );
  if (!all.data)
    return (
      <Card title={t.t("web.tasks.new")}>
        <Skeleton lines={2} />
      </Card>
    );
  if (repos.length === 0)
    return (
      <Card title={t.t("web.tasks.new")}>
        <p className="muted small">
          {t.t("web.tasks.noRepos")} <Link to={{ page: "repos" }}>{t.t("web.nav.repos")}</Link>
        </p>
      </Card>
    );
  return (
    <Card title={t.t("web.tasks.new")}>
      <form className="new-task" onSubmit={start}>
        <label>
          <span className="small muted">{t.t("web.tasks.repo")}</span>
          <select value={repo} onChange={(e) => setRepo(e.target.value)}>
            {repos.map((r) => (
              <option key={r.id} value={r.id}>{r.id}</option>
            ))}
          </select>
        </label>
        <label>
          <span className="small muted">{t.t("web.tasks.what")}</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={3} placeholder={t.t("web.tasks.placeholder")} />
        </label>
        <fieldset>
          <legend className="small muted">{t.t("web.tasks.who")}</legend>
          <label className="pick">
            <input type="radio" name="as" checked={as === "you"} onChange={() => setAs("you")} />
            {t.t("web.tasks.asYou")}
          </label>
          <label className="pick">
            <input type="radio" name="as" checked={as === "crew"} disabled={!chosen?.review.account} onChange={() => setAs("crew")} />
            {chosen?.review.account ? t.t("web.tasks.asCrew", { account: chosen.review.account.replace(/^keychain:[^/]+\//, "") }) : t.t("web.tasks.asCrewNone")}
          </label>
          {!chosen?.review.account && (
            <p className="muted small">
              {t.t("web.tasks.asCrewHint")} <Link to={{ page: "account" }}>{t.t("web.account.setupLink")}</Link>
            </p>
          )}
        </fieldset>
        <label className="pick">
          <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
          {t.t("web.tasks.auto")}
        </label>
        <div className="row">
          <button className="btn primary" disabled={create.busy || !!create.blocked || !text.trim()} title={create.blocked}>
            {t.t("web.tasks.start")}
          </button>
        </div>
      </form>
    </Card>
  );
}
