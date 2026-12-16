import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { api, takeToken, type PullsRepo, type Repo, type TaskInfo } from "./api.ts";
import { RelativeTime } from "./components/relative-time.tsx";
import { OfflineBanner } from "./components/states.tsx";
import { Toaster } from "./components/toaster.tsx";
import { useAction } from "./data/action.ts";
import { startLive, useLive } from "./data/live.ts";
import { cache, useResource } from "./data/resource.ts";
import { errorText } from "./errors.ts";
import { useRouteGuard } from "./guard.tsx";
import { createTranslator, I18n, initialLocale, LANGUAGE_NAMES, LOCALES, saveLocale, useT, type Locale } from "./i18n.ts";
import { AccountPage } from "./pages/account.tsx";
import { HistoryPage } from "./pages/history.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { LensesPage } from "./pages/lenses.tsx";
import { LimitsPage } from "./pages/limits.tsx";
import { NowPage } from "./pages/now.tsx";
import { PullsPage } from "./pages/pulls.tsx";
import { ReposPage } from "./pages/repos.tsx";
import { ReviewsPage } from "./pages/reviews.tsx";
import { SetupPage } from "./pages/setup.tsx";
import { StatsPage } from "./pages/stats.tsx";
import { TasksPage } from "./pages/tasks.tsx";
import { TeamPage } from "./pages/team.tsx";
import { Link, navigate, setNavigationGuard, syncRoute, useRoute } from "./router.tsx";
import type { Page } from "./routes.ts";

/** What the app gives the pages that need more than their address. */
interface Shell {
  checkNow: () => void;
  repoCount?: number;
}

/** Each page by its route. A page reads its parameter and query with useRoute(). */
const PAGE: Record<Page, (shell: Shell) => ReactNode> = {
  setup: (s) => <SetupPage onCheckNow={s.checkNow} repos={s.repoCount} />,
  now: (s) => <NowPage onCheckNow={s.checkNow} />,
  reviews: () => <ReviewsPage />,
  pulls: () => <PullsPage />,
  inbox: () => <InboxPage />,
  tasks: () => <TasksPage />,
  history: () => <HistoryPage />,
  stats: () => <StatsPage />,
  repos: () => <ReposPage />,
  team: () => <TeamPage />,
  lenses: () => <LensesPage />,
  limits: () => <LimitsPage />,
  account: () => <AccountPage />,
};

export function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const t = useMemo(() => createTranslator(locale), [locale]);
  const [token, setToken] = useState(() => takeToken());
  const route = useRoute();

  useEffect(() => {
    document.documentElement.lang = locale;
  }, [locale]);

  // Leaving a page with unsaved changes asks first (Save, Discard or Stay).
  const guard = useRouteGuard((hash) => navigate(hash as `#${string}`));
  const check = useRef(guard.check);
  check.current = guard.check;
  useEffect(() => {
    setNavigationGuard((oldURL, newHash) => check.current(oldURL, newHash));
    return () => setNavigationGuard(undefined);
  }, []);

  // A link with a fresh token can arrive in a tab that's already open.
  useEffect(() => {
    const on = () => {
      if (!location.hash.includes("token=")) return;
      setToken(takeToken());
      cache.clear();
      syncRoute();
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);

  useEffect(() => (token ? startLive() : undefined), [token]);

  // Nothing linked yet: the setup page leads, and opens by itself unless the address asked for another page.
  const repos = useResource<Repo[]>(token ? "/api/repos" : null);
  const repoCount = repos.data?.length;
  const [firstRun, setFirstRun] = useState(() => !location.hash.replace(/^#\/?/, ""));
  useEffect(() => {
    if (repoCount === undefined || !firstRun) return;
    setFirstRun(false);
    if (repoCount === 0) navigate({ page: "setup" }, { replace: true });
  }, [repoCount, firstRun]);

  const checkNow = useAction(() => api.post("/api/cycle"), { error: (err) => t.t("web.checkNowFailed", { error: errorText(t, err) }) });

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
          <Nav page={route.page} repoCount={repoCount} />
          <div className="side-foot">
            <DaemonStatus />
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
            <Version />
          </div>
        </aside>
        <main className="main">
          <OfflineBanner />
          <Fragment key={route.page}>{PAGE[route.page]({ checkNow: () => void checkNow.run(), repoCount })}</Fragment>
        </main>
      </div>
      <Toaster />
      {guard.dialog}
    </I18n.Provider>
  );
}

/** The pages, with what waits on you on each. A number alone says nothing to a screen reader: each is read with what it counts. */
function Nav({ page, repoCount }: { page: Page; repoCount?: number }) {
  const t = useT();
  const running = useLive((s) => s.agents.filter((a) => a.status === "running").length);
  const inbox = useLive((s) => s.status?.inbox ?? 0);
  // Tasks waiting for you (a plan to approve, a pull request to open).
  const tasks = useResource<TaskInfo[]>("/api/tasks").data;
  const tasksWaiting = (tasks ?? []).filter((x) => x.stage === "approval" || x.stage === "ready").length;
  // Your open pull requests and what waits on you there. Only the pull requests page asks for each one's status: the
  // host is called for it, and the badge doesn't need it.
  const pulls = useResource<PullsRepo[]>(page === "pulls" ? "/api/pulls?status=1" : "/api/pulls", null, { keepPrevious: true }).data;
  const pullsWaiting = (pulls ?? []).reduce((n, r) => n + r.pulls.reduce((m, p) => m + p.blocked.filter((b) => b.status === "needs-human" || b.status === "gave-up").length, 0), 0);

  const nav: { id: Page; label: string; badge?: number; badgeKind?: "running" | "waiting" }[] = [
    ...(repoCount === 0 || page === "setup" ? [{ id: "setup" as const, label: t.t("web.nav.setup") }] : []),
    { id: "now", label: t.t("web.nav.now"), badge: running || undefined, badgeKind: "running" },
    { id: "reviews", label: t.t("web.nav.reviews") },
    { id: "pulls", label: t.t("web.nav.pulls"), badge: pullsWaiting || undefined, badgeKind: "waiting" },
    { id: "inbox", label: t.t("web.nav.inbox"), badge: inbox || undefined, badgeKind: "waiting" },
    { id: "tasks", label: t.t("web.nav.tasks"), badge: tasksWaiting || undefined, badgeKind: "waiting" },
    { id: "history", label: t.t("web.nav.history") },
    { id: "stats", label: t.t("web.nav.stats") },
    { id: "repos", label: t.t("web.nav.repos") },
    { id: "team", label: t.t("web.nav.team") },
    { id: "lenses", label: t.t("web.nav.lenses") },
    { id: "limits", label: t.t("web.nav.limits") },
    ...(page === "account" ? [{ id: "account" as const, label: t.t("web.account.title") }] : []),
  ];
  return (
    <nav>
      {nav.map((n) => (
        <Link key={n.id} to={{ page: n.id }} className={page === n.id ? "active" : ""} current={page === n.id ? "page" : undefined}>
          <span>{n.label}</span>
          {n.badge ? (
            <>
              <span className="badge" aria-hidden="true">
                {n.badge}
              </span>
              <span className="sr">{n.badgeKind === "running" ? t.tp("web.nav.running", n.badge) : t.tp("web.pulls.waiting", n.badge)}</span>
            </>
          ) : null}
        </Link>
      ))}
    </nav>
  );
}

/** Whether the daemon is there, checking, or when it checks next. */
function DaemonStatus() {
  const t = useT();
  const connection = useLive((s) => s.connection);
  const running = useLive((s) => s.status?.cycleRunning);
  const next = useLive((s) => s.status?.nextCycleAt);
  const up = connection !== "closed";
  return (
    <div className={`daemon ${connection === "open" ? "up" : "down"}`}>
      <span className="dot" aria-hidden="true" />
      <span>
        {!up ? (
          t.t("web.status.offline")
        ) : running ? (
          t.t("web.status.checking")
        ) : next ? (
          <RelativeTime at={next} format={(when) => t.t("web.status.next", { when })} />
        ) : (
          t.t("web.status.idle")
        )}
      </span>
    </div>
  );
}

function Version() {
  const version = useLive((s) => s.status?.version);
  return version ? <div className="version">v{version}</div> : null;
}
