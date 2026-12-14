import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, connectEvents, takeToken, type LiveAgent, type LogEntry, type PullsRepo, type Repo, type Status, type TaskInfo } from "./api.ts";
import { createTranslator, I18n, initialLocale, LANGUAGE_NAMES, LOCALES, relative, saveLocale, type Locale } from "./i18n.ts";
import { errorText } from "./errors.ts";
import { useRouteGuard } from "./guard.tsx";
import { AccountPage } from "./pages/account.tsx";
import { HistoryPage } from "./pages/history.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { LimitsPage } from "./pages/limits.tsx";
import { StatsPage } from "./pages/stats.tsx";
import { TasksPage } from "./pages/tasks.tsx";
import { TeamPage } from "./pages/team.tsx";
import { NowPage } from "./pages/now.tsx";
import { PullsPage } from "./pages/pulls.tsx";
import { ReposPage } from "./pages/repos.tsx";
import { ReviewsPage } from "./pages/reviews.tsx";
import { SetupPage } from "./pages/setup.tsx";

const PAGES = ["setup", "now", "reviews", "pulls", "inbox", "tasks", "history", "stats", "repos", "team", "limits", "account"] as const;
type Page = (typeof PAGES)[number];

function pageFromHash(): Page {
  const p = location.hash.replace(/^#\/?/, "").split(/[?&]/)[0] as Page;
  return PAGES.includes(p) ? p : "now";
}

export interface Live {
  status?: Status;
  agents: LiveAgent[];
  log: LogEntry[];
  connected: boolean;
  /** Bumped when the daemon says a list changed. */
  version: { inbox: number; repos: number; history: number; settings: number; harnesses: number; tasks: number; pulls: number; reviews: number };
}

export function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const t = useMemo(() => createTranslator(locale), [locale]);
  const [token, setToken] = useState(() => takeToken());
  const [page, setPage] = useState<Page>(pageFromHash);
  const [live, setLive] = useState<Live>({ agents: [], log: [], connected: false, version: { inbox: 0, repos: 0, history: 0, settings: 0, harnesses: 0, tasks: 0, pulls: 0, reviews: 0 } });
  const [, tick] = useState(0);

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Leaving a page with unsaved changes asks first (Save, Discard or Stay).
  const guard = useRouteGuard((hash) => {
    location.hash = hash;
  });
  const pageNow = useRef(page);
  pageNow.current = page;
  const check = useRef(guard.check);
  check.current = guard.check;
  useEffect(() => {
    const on = (e: HashChangeEvent) => {
      // A link with a fresh token can arrive in a tab that's already open.
      if (location.hash.includes("token=")) setToken(takeToken());
      const next = pageFromHash();
      if (next !== pageNow.current && !check.current(e.oldURL, location.hash)) return;
      setPage(next);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  useEffect(() => {
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!token) return;
    return connectEvents(
      (m) =>
        setLive((s) => {
          if (m.type === "snapshot") return { ...s, status: m.status, agents: m.agents, log: m.log };
          if (m.type === "agents") return { ...s, agents: m.agents };
          if (m.type === "status") return { ...s, status: m.status };
          if (m.type === "log") return { ...s, log: [...s.log, m.entry].slice(-200) };
          if (m.type === "changed") return { ...s, version: { ...s.version, [m.what]: s.version[m.what as keyof Live["version"]] + 1 } };
          return s;
        }),
      (connected) => setLive((s) => ({ ...s, connected })),
    );
  }, [token]);

  // Nothing linked yet: the setup page leads, and opens by itself unless the address asked for another page.
  const [repoCount, setRepoCount] = useState<number | undefined>();
  useEffect(() => {
    if (!token) return;
    api.get<Repo[]>("/api/repos").then(
      (rs) => setRepoCount(rs.length),
      () => {},
    );
  }, [token, live.version.repos]);
  // Tasks waiting for you (a plan to approve, a pull request to open) show on the nav.
  const [tasksWaiting, setTasksWaiting] = useState(0);
  useEffect(() => {
    if (!token) return;
    api.get<TaskInfo[]>("/api/tasks").then(
      (ts) => setTasksWaiting(ts.filter((x) => x.stage === "approval" || x.stage === "ready").length),
      () => {},
    );
  }, [token, live.version.tasks]);
  // Your open pull requests and what waits on you there: loaded when it changes, and on the pull requests page.
  const [pulls, setPulls] = useState<PullsRepo[] | undefined>();
  const [pullsError, setPullsError] = useState<unknown>();
  // Only that page asks for each pull request's status: the host is called for it, and the badge doesn't need it.
  const onPulls = page === "pulls";
  const loadPulls = useCallback(() => {
    api.get<PullsRepo[]>(onPulls ? "/api/pulls?status=1" : "/api/pulls").then(
      (p) => (setPulls(p), setPullsError(undefined)),
      setPullsError,
    );
  }, [onPulls]);
  useEffect(() => {
    if (token) loadPulls();
  }, [token, live.version.pulls, live.version.repos, loadPulls]);
  const pullsWaiting = (pulls ?? []).reduce((n, r) => n + r.pulls.reduce((m, p) => m + p.blocked.filter((b) => b.status === "needs-human" || b.status === "gave-up").length, 0), 0);
  const [firstRun, setFirstRun] = useState(() => !location.hash.replace(/^#\/?/, ""));
  useEffect(() => {
    if (repoCount === undefined || !firstRun) return;
    setFirstRun(false);
    if (repoCount === 0) location.hash = "#/setup";
  }, [repoCount, firstRun]);

  // A check that didn't start says so on every page, until the next one starts.
  const [checkError, setCheckError] = useState<unknown>();
  const checkNow = useCallback(
    () =>
      api.post("/api/cycle").then(
        () => setCheckError(undefined),
        (err) => setCheckError(err ?? new Error()),
      ),
    [],
  );

  if (!token) {
    return (
      <I18n.Provider value={t}>
        <main className="locked">
          <div className="card">
            <h1>Crewreview</h1>
            <p>{t.t("web.noToken")}</p>
            <pre>crewreview ui</pre>
          </div>
        </main>
      </I18n.Provider>
    );
  }

  const st = live.status;
  const statusText = !live.connected
    ? t.t("web.status.offline")
    : st?.cycleRunning
      ? t.t("web.status.checking")
      : st?.nextCycleAt
        ? t.t("web.status.next", { when: relative(t, st.nextCycleAt) })
        : t.t("web.status.idle");

  // A number alone says nothing to a screen reader: each badge is read with what it counts.
  const nav: { id: Page; label: string; badge?: number; badgeKind?: "running" | "waiting" }[] = [
    ...(repoCount === 0 || page === "setup" ? [{ id: "setup" as const, label: t.t("web.nav.setup") }] : []),
    { id: "now", label: t.t("web.nav.now"), badge: live.agents.filter((a) => a.status === "running").length || undefined, badgeKind: "running" },
    { id: "reviews", label: t.t("web.nav.reviews") },
    { id: "pulls", label: t.t("web.nav.pulls"), badge: pullsWaiting || undefined, badgeKind: "waiting" },
    { id: "inbox", label: t.t("web.nav.inbox"), badge: st?.inbox || undefined, badgeKind: "waiting" },
    { id: "tasks", label: t.t("web.nav.tasks"), badge: tasksWaiting || undefined, badgeKind: "waiting" },
    { id: "history", label: t.t("web.nav.history") },
    { id: "stats", label: t.t("web.nav.stats") },
    { id: "repos", label: t.t("web.nav.repos") },
    { id: "team", label: t.t("web.nav.team") },
    { id: "limits", label: t.t("web.nav.limits") },
    ...(page === "account" ? [{ id: "account" as const, label: t.t("web.account.title") }] : []),
  ];

  return (
    <I18n.Provider value={t}>
      <div className="shell">
        <aside className="side">
          <div className="brand">
            <span className="logo" aria-hidden="true">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M9 17l4 4 10-10"/><circle cx="9" cy="17" r="1"/><circle cx="13" cy="21" r="1"/></svg>
            </span>
            <span>Crewreview</span>
          </div>
          <nav>
            {nav.map((n) => (
              <a key={n.id} href={`#/${n.id}`} className={page === n.id ? "active" : ""} aria-current={page === n.id ? "page" : undefined}>
                <span>{n.label}</span>
                {n.badge ? (
                  <>
                    <span className="badge" aria-hidden="true">
                      {n.badge}
                    </span>
                    <span className="sr">{n.badgeKind === "running" ? t.tp("web.nav.running", n.badge) : t.tp("web.pulls.waiting", n.badge)}</span>
                  </>
                ) : null}
              </a>
            ))}
          </nav>
          <div className="side-foot">
            <div className={`daemon ${live.connected ? "up" : "down"}`}>
              <span className="dot" aria-hidden="true" />
              <span>{statusText}</span>
            </div>
            <label className="lang">
              <span className="sr">{t.t("web.language")}</span>
              <select
                value={locale}
                onChange={(e) => {
                  const l = e.target.value as Locale;
                  saveLocale(l);
                  setLocale(l);
                }}
              >
                {LOCALES.map((l) => (
                  <option key={l} value={l}>
                    {LANGUAGE_NAMES[l]}
                  </option>
                ))}
              </select>
            </label>
            {st && <div className="version">v{st.version}</div>}
          </div>
        </aside>
        <main className="main">
          {checkError !== undefined && (
            <p className="notice bad" role="alert">
              {t.t("web.checkNowFailed", { error: errorText(t, checkError) })}{" "}
              <button type="button" className="btn ghost sm" onClick={() => setCheckError(undefined)}>
                {t.t("web.dismiss")}
              </button>
            </p>
          )}
          {page === "setup" && <SetupPage onCheckNow={checkNow} repos={repoCount} agentsVersion={live.version.harnesses} />}
          {page === "now" && <NowPage live={live} onCheckNow={checkNow} />}
          {page === "reviews" && <ReviewsPage version={live.version.reviews + live.version.repos + live.version.settings + live.version.pulls} />}
          {page === "pulls" && <PullsPage data={pulls} error={pullsError} reload={loadPulls} />}
          {page === "inbox" && <InboxPage version={live.version.inbox} />}
          {page === "history" && <HistoryPage version={live.version.history} />}
          {page === "stats" && <StatsPage version={live.version.history + live.version.repos} />}
          {page === "repos" && <ReposPage version={live.version.repos} />}
          {page === "limits" && <LimitsPage version={live.version.settings} agentsVersion={live.version.harnesses} />}
          {page === "account" && <AccountPage />}
          {page === "tasks" && <TasksPage version={live.version.tasks} />}
          {page === "team" && <TeamPage agentsVersion={live.agents.length + live.version.settings + live.version.harnesses} />}
        </main>
      </div>
      {guard.dialog}
    </I18n.Provider>
  );
}
