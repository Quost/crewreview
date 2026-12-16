import { ApiError, api, type LiveAgent } from "../api.ts";
import { Card, SectionHead } from "../components/card.tsx";
import { Pill } from "../components/pill.tsx";
import { Elapsed } from "../components/relative-time.tsx";
import { Empty } from "../components/states.tsx";
import { useAction } from "../data/action.ts";
import { useLive } from "../data/live.ts";
import { describeEntry, foldQuiet } from "../describe.ts";
import { errorText } from "../errors.ts";
import { clock, lensName, useT } from "../i18n.ts";

function roleLabel(t: ReturnType<typeof useT>, role: string): string {
  if (role === "verifier") return t.t("local.verifier");
  if (role === "attendant") return t.t("web.role.attendant");
  if (role === "plan") return t.t("web.role.planner");
  if (role.startsWith("build")) return `${t.t("web.role.builder")}${role.includes(":") ? ` · ${role.slice(6)}` : ""}`;
  return lensName(t, role);
}

export function NowPage({ onCheckNow }: { onCheckNow: () => void }) {
  const t = useT();
  const agents = useLive((s) => s.agents);
  const entries = useLive((s) => s.log);
  const connected = useLive((s) => s.connection === "open");
  const cycleRunning = useLive((s) => s.status?.cycleRunning);
  const jobs = new Map<string, LiveAgent[]>();
  for (const a of agents) {
    const k = a.job.task ? `${a.job.repo} · ${a.job.task}` : `${a.job.repo}#${a.job.number}`;
    jobs.set(k, [...(jobs.get(k) ?? []), a]);
  }
  // A job that ended meanwhile, or is already posting, can't be stopped: said in words, like any other failure.
  const cancel = useAction((repo: string, number: number) => api.post(`/api/jobs/${repo}/${number}/cancel`), {
    key: (repo, number) => `${repo}#${number}`,
    error: (err) => {
      const code = err instanceof ApiError ? err.body?.error : undefined;
      return code === "not-running" ? t.t("web.now.cancelGone") : code === "publishing" ? t.t("web.now.cancelPublishing") : t.t("web.action.failed", { error: errorText(t, err) });
    },
  });
  const log = foldQuiet(entries).reverse().slice(0, 60);
  return (
    <>
      <SectionHead title={t.t("web.nav.now")} actions={<button className="btn primary" onClick={onCheckNow} disabled={!connected || cycleRunning} title={!connected ? t.t("web.offline.action") : undefined}>{t.t("web.checkNow")}</button>} />
      <Card title={t.t("web.now.agents")}>
        {jobs.size === 0 ? (
          <Empty>{t.t("web.now.noAgents")}</Empty>
        ) : (
          <div className="jobs">
            {[...jobs.entries()].map(([k, agents]) => {
              const job = agents[0]!.job;
              return (
                <article key={k} className="job">
                  <header>
                    <strong>{k}</strong>
                    <span className="muted">{job.title}</span>
                    {(job.kind === "review" || job.kind === "attend") && agents.some((a) => a.status === "running") && (
                      <button className="btn ghost" disabled={cancel.isBusy(`${job.repo}#${job.number}`) || !!cancel.blocked} title={cancel.blocked ?? t.t("web.now.cancelHint")} onClick={() => cancel.run(job.repo, job.number)}>
                        {t.t("web.now.cancel")}
                      </button>
                    )}
                    <Pill tone={job.kind === "review" ? "accent" : "live"}>{job.kind === "review" ? t.t("inbox.kind.review") : job.kind === "task" ? t.t("web.tasks.kind") : t.t("inbox.kind.fix")}</Pill>
                  </header>
                  <ul className="agents">
                    {agents.map((a) => (
                      <li key={a.id} className={`agent ${a.status}`}>
                        <span className="state" role="img" aria-label={t.t(`web.now.agentState.${a.status}`)}>
                          {a.status === "running" ? <span className="spinner" /> : a.status === "ok" ? "✓" : "✗"}
                        </span>
                        <span className="role">{roleLabel(t, a.role)}</span>
                        <span className="muted">{a.seat && a.seat !== a.harness ? `${a.seat} (${a.harness})` : a.harness}</span>
                        <Elapsed className="mono time" from={a.startedAt} to={a.endedAt} />
                        <span className="mono tool" title={a.lastTool}>
                          {a.status === "running" ? (a.lastTool ?? t.t("web.now.thinking")) : a.detail && a.role !== "attendant" && /^\d+$/.test(a.detail) ? t.tp("local.findingsCount", Number(a.detail)) : (a.detail ?? "")}
                        </span>
                      </li>
                    ))}
                  </ul>
                </article>
              );
            })}
          </div>
        )}
      </Card>
      <Card title={t.t("web.now.activity")}>
        {log.length === 0 ? (
          <Empty>{t.t("web.now.noActivity")}</Empty>
        ) : (
          <ol className="log">
            {log.map((e, i) => {
              const d = describeEntry(t, e);
              return (
                <li key={`${e.at}-${i}`} className={`tone-${d.tone}`}>
                  <time className="mono muted">{clock(t, e.at)}</time>
                  <span>{d.text}</span>
                </li>
              );
            })}
          </ol>
        )}
      </Card>
    </>
  );
}
