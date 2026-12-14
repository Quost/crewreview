import { useState, type FormEvent } from "react";
import { api, ApiError, unreachable, type HarnessInfo, type HostAccess, type Limits, type Preview } from "../api.ts";
import { SectionHead } from "../components/card.tsx";
import { ExternalLink } from "../components/external-link.tsx";
import { Badge } from "../components/pill.tsx";
import { PreviewBox } from "../components/preview-box.tsx";
import { ProveButton } from "../components/prove-button.tsx";
import { ErrorState, Skeleton } from "../components/states.tsx";
import { Step } from "../components/step.tsx";
import { invalidate, useResource } from "../data/resource.ts";
import { useT } from "../i18n.ts";
import { Link, navigate } from "../router.tsx";

type Readiness = "ready" | "signin" | "missing" | "unknown";

function readiness(h: HarnessInfo): Readiness {
  if (!h.installed) return "missing";
  if (h.signIn?.state === "no") return "signin";
  return h.signIn?.state === "yes" ? "ready" : "unknown";
}

const usable = (h?: HarnessInfo) => !!h && (readiness(h) === "ready" || readiness(h) === "unknown") && (h.review === undefined || h.review === "ok");

function hostLogin(h: HostAccess): string {
  const cli = h.kind === "github" ? "gh" : "glab";
  const usual = h.host === "github.com" || h.host === "gitlab.com";
  return `${cli} auth login${usual ? "" : ` --hostname ${h.host}`}`;
}

/** First run: the agents, access to the host, one link, and what happens next. */
export function SetupPage({ onCheckNow, repos }: { onCheckNow: () => void; repos?: number }) {
  const t = useT();
  const agents = useResource<HarnessInfo[]>("/api/harnesses");
  const harnesses = agents.data;
  const hostList = useResource<HostAccess[]>("/api/hosts");
  const hosts = hostList.data;
  const limits = useResource<Limits>("/api/limits").data;
  const [url, setUrl] = useState("");
  const [preview, setPreview] = useState<Preview | "loading" | { failed: string } | undefined>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [linked, setLinked] = useState<string | undefined>();

  const agentsError = harnesses ? undefined : agents.error;
  const hostsError = hosts ? undefined : hostList.error;
  const loadAgents = () => void agents.reload();
  const loadHosts = () => void hostList.reload();

  const failure = (err: unknown, what: "preview" | "link") => {
    if (unreachable(err)) return t.t("web.setup.unreachable");
    const code = err instanceof ApiError ? err.body?.error : "";
    if (code === "exists") return t.t("web.repos.exists");
    if (code === "no-token") return t.t("web.log.noToken");
    const error = err instanceof ApiError ? (err.body?.message ?? code) : String(err);
    return what === "preview" ? t.t("web.setup.previewFailed", { error }) : t.t("web.repos.addFailed", { error });
  };
  const showPreview = async () => {
    if (!url.trim()) return;
    setError(undefined);
    setPreview("loading");
    try {
      setPreview(await api.post<Preview>("/api/preview", { url: url.trim() }));
    } catch (err) {
      setPreview({ failed: failure(err, "preview") });
    }
  };
  const link = async (e: FormEvent) => {
    e.preventDefault();
    if (!url.trim()) return;
    setBusy(true);
    setError(undefined);
    if (preview && preview !== "loading" && "failed" in preview) setPreview(undefined);
    try {
      const r = await api.post<{ id: string }>("/api/repos", { url: url.trim(), mode: "inbox" });
      setLinked(r.id);
      setUrl("");
      setPreview(undefined);
      invalidate("/api/repos", "/api/hosts");
    } catch (err) {
      setError(failure(err, "link"));
    } finally {
      setBusy(false);
    }
  };

  const chosenInfo = harnesses?.find((h) => h.chosen);
  const choose = async (id: string) => {
    setBusy(true);
    try {
      await api.patch("/api/settings", { values: { "harness.default": id } });
      invalidate("/api/harnesses", "/api/limits");
    } catch (err) {
      setError(failure(err, "link"));
    } finally {
      setBusy(false);
    }
  };
  const agentsDone = harnesses ? usable(chosenInfo) : undefined;
  const hostsDone = hosts ? hosts.some((h) => h.user) : undefined;
  // A check again keeps the last answer on screen; the button says it is busy until the new one is in.
  const recheck = (onClick: () => void, loading: boolean) => (
    <button className="btn ghost sm" onClick={onClick} disabled={loading} aria-busy={loading}>
      {t.t("web.setup.recheck")}
    </button>
  );

  const harnessStatus = (h: HarnessInfo) => {
    const r = readiness(h);
    if (r === "ready") return <Badge tone="ok">{t.t("web.setup.ready")}</Badge>;
    if (r === "unknown") return <Badge>{t.t("web.setup.installed")}</Badge>;
    if (r === "signin") return <Badge tone="warn">{t.t("web.setup.signIn")}</Badge>;
    // Not installed: how to get it, the same command and link the Harnesses & limits page shows.
    return (
      <>
        <span className="muted small">{t.t("web.setup.missing")}</span>
        {h.installCommand && <code className="small mono">{h.installCommand}</code>}
        {h.signupUrl && <ExternalLink href={h.signupUrl}>{t.t("web.limits.getHarness")}</ExternalLink>}
      </>
    );
  };

  return (
    <>
      <SectionHead title={t.t("web.nav.setup")} />
      <p className="muted lead">{t.t("web.setup.intro")}</p>

      <Step n={1} title={t.t("web.setup.agents")} done={agentsDone} badge actions={recheck(loadAgents, agents.loading)}>
        <p className="muted small">{t.t("web.setup.agentsHint")}</p>
        {agentsError !== undefined ? (
          <ErrorState error={agentsError} onRetry={loadAgents} />
        ) : !harnesses ? (
          <Skeleton rows={3} />
        ) : (
          <ul className="checklist">
            {harnesses.map((h) => {
              const r = readiness(h);
              return (
                <li key={h.id}>
                  <span>
                    <strong>{h.name}</strong> <code>{h.id}</code> {h.chosen && <Badge tone="accent">{t.t("web.setup.default")}</Badge>}
                  </span>
                  <span className="check-state">
                    {usable(h) && !h.chosen && (
                      <button className="btn ghost sm" onClick={() => choose(h.id)} disabled={busy}>
                        {t.t("web.setup.useForReviews")}
                      </button>
                    )}
                    <ProveButton h={h} />
                    {harnessStatus(h)}
                    {r === "ready" && h.signIn?.expiresAt && <span className="muted small">{t.t("doctor.until", { date: new Date(h.signIn.expiresAt).toLocaleDateString(t.locale, { month: "short", day: "numeric" }) })}</span>}
                    {r === "signin" && <code className="small mono">{h.loginCommand}</code>}
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        {harnesses &&
          (agentsDone ? (
            <p className="notice ok">{t.t("web.setup.agentsOk", { name: chosenInfo!.name })}</p>
          ) : chosenInfo || (limits && limits.harness.default !== "auto") ? (
            <p className="notice warn">{t.t("web.setup.agentsDefaultMissing", { name: chosenInfo?.name ?? limits?.harness.default ?? "?", path: limits?.configPath ?? "config.toml" })}</p>
          ) : (
            <p className="notice warn">{t.t("web.setup.agentsNone")}</p>
          ))}
      </Step>

      <Step n={2} title={t.t("web.setup.hosts")} done={hostsDone} badge actions={recheck(loadHosts, hostList.loading)}>
        <p className="muted small">{t.t("web.setup.hostsHint")}</p>
        {hostsError !== undefined ? (
          <ErrorState error={hostsError} onRetry={loadHosts} />
        ) : !hosts ? (
          <Skeleton rows={3} />
        ) : hosts.length === 0 ? (
          <div className="notice warn">
            <p>{t.t("web.setup.hostsEmpty")}</p>
            <p>
              <code>gh auth login</code> <span className="small">{t.t("web.setup.hostsEmptyGitHub")}</span>
            </p>
            <p>
              <code>glab auth login</code> <span className="small">{t.t("web.setup.hostsEmptyGitLab")}</span>
            </p>
          </div>
        ) : (
          <ul className="checklist">
            {hosts.map((h) => (
              <li key={`${h.kind}:${h.host}`}>
                <span>
                  <strong>{h.host}</strong> <span className="muted small">{h.kind}</span>
                </span>
                <span className="check-state">
                  {h.user ? (
                    <Badge tone="ok">{t.t("web.setup.hostAs", { user: h.user })}</Badge>
                  ) : h.source ? (
                    <Badge tone="bad">{t.t("web.setup.hostError", { error: h.error ?? "" })}</Badge>
                  ) : (
                    <>
                      <span className="muted small">{t.t("web.setup.hostNone")}</span>
                      <code className="small mono">{hostLogin(h)}</code>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        )}
        <p className="muted small">{t.t("web.setup.hostsOk")}</p>
      </Step>

      <Step n={3} title={t.t("web.repos.add")} done={linked ? true : undefined} badge>
        <p className="muted small">{t.t("web.setup.linkHint")}</p>
        <form className="add" onSubmit={link}>
          <input
            type="url"
            required
            placeholder="https://github.com/owner/repo · https://github.com/org"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
              setPreview(undefined);
            }}
            aria-label={t.t("repo.col.url")}
          />
          <button type="button" className="btn ghost" onClick={showPreview} disabled={!url.trim() || preview === "loading"}>
            {t.t("web.setup.previewButton")}
          </button>
          <button className="btn primary" disabled={busy}>
            {t.t("web.setup.linkButton")}
          </button>
        </form>
        {preview && <PreviewBox value={preview} />}
        {error && <p className="notice bad">{error}</p>}
        {linked && <p className="notice ok">{t.t("web.setup.linked", { id: linked })}</p>}
      </Step>

      <Step n={4} title={t.t("web.setup.next")}>
        <ul className="next">
          <li>{t.t("web.setup.next1")}</li>
          <li>{t.t("web.setup.next2")}</li>
          <li>{t.t("web.setup.next3")}</li>
          <li>
            {t.t("web.setup.next4")} <Link to={{ page: "account" }}>{t.t("web.account.setupLink")}</Link>
          </li>
        </ul>
        <div className="row">
          <button
            className="btn primary"
            onClick={() => {
              onCheckNow();
              navigate({ page: "now" });
            }}
            disabled={!linked && !repos}
          >
            {t.t("web.checkNow")}
          </button>
          <Link className="btn ghost" to={{ page: "repos" }}>
            {t.t("web.setup.openRepos")}
          </Link>
        </div>
      </Step>
    </>
  );
}
