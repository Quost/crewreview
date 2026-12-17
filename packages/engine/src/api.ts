import { timingSafeEqual } from "node:crypto";
import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ServerWebSocket } from "bun";
import { ATTEND_AUTHORS, isResetScope, LENS_MAX_CHARS, CI_REQUIREMENTS, CONFLICT_POLICIES, contextRadius, hasEdits, isFeedbackValue, LabelOverridesSchema, parseReviewEdits, REQUEST_SELF, RE_REVIEW_WHO, REVIEW_PROFILES, REVIEW_TRIGGERS, SEVERITY_STYLES, parseStatsDays } from "@crewreview/core";
import type { CrewDaemon, CrewEvent } from "./crew.ts";
import { RepoTuneSchema, REVIEW_MODES, type RepoTune } from "./repos.ts";

export interface ApiInfo {
  url: string;
  port: number;
  token: string;
  pid: number;
  version: string;
}

export interface ApiOptions {
  crew: CrewDaemon;
  /** The dashboard, as a Bun HTML import. */
  page: unknown;
  port?: number;
  stateDir: string;
  token?: string;
}

/**
 * The review criteria of a repository from a request: a value to set, null (or "" for the label) to follow the
 * global setting, absent to leave alone. A value that isn't one of the choices is an error, named by field.
 */
export function criteria(r: Record<string, unknown> | undefined): { values: Record<string, unknown> } | { error: string } {
  const values: Record<string, unknown> = {};
  if (!r) return { values };
  const choice = (field: string, list: readonly string[]) => {
    const v = r[field];
    if (v === undefined) return true;
    if (v !== null && !(typeof v === "string" && list.includes(v))) return false;
    values[field] = v;
    return true;
  };
  if (!choice("ci", CI_REQUIREMENTS)) return { error: "review.ci" };
  if (!choice("conflicts", CONFLICT_POLICIES)) return { error: "review.conflicts" };
  if (!choice("trigger", REVIEW_TRIGGERS)) return { error: "review.trigger" };
  if (!choice("severityStyle", SEVERITY_STYLES)) return { error: "review.severityStyle" };
  if (!choice("requestSelf", REQUEST_SELF)) return { error: "review.requestSelf" };
  // How comments look: icons and names for this repository (checked like the config file), null to follow the global ones.
  if (r.labels !== undefined) {
    if (r.labels === null) values.labels = null;
    else {
      const parsed = LabelOverridesSchema.safeParse(r.labels);
      if (!parsed.success) return { error: "review.labels" };
      values.labels = parsed.data;
    }
  }
  const label = r.askLabel;
  if (label !== undefined) {
    if (label === null || (typeof label === "string" && label.trim() === "")) values.askLabel = null;
    else if (typeof label === "string" && label.trim().length <= 100 && !/[\r\n,]/.test(label)) values.askLabel = label.trim();
    else return { error: "review.askLabel" };
  }
  return { values };
}

const flagOf = (v: unknown) => (typeof v === "boolean" ? v : undefined);
/** A list of branch names from a request (empty: any branch); anything else is left alone. */
const branches = (v: unknown): string[] | undefined => (Array.isArray(v) && v.length <= 50 && v.every((x) => typeof x === "string" && /^[^\s,]{1,200}$/.test(x)) ? (v as string[]) : undefined);

export function newToken(): string {
  return Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const json = (data: unknown, status = 200) => Response.json(data, { status, headers: { "cache-control": "no-store" } });

function apiFile(stateDir: string): string {
  return join(stateDir, "api.json");
}

/** Where a running daemon listens, if one does. */
export async function readApiInfo(stateDir: string): Promise<ApiInfo | undefined> {
  try {
    const info = JSON.parse(await readFile(apiFile(stateDir), "utf8")) as ApiInfo;
    process.kill(info.pid, 0);
    return info;
  } catch {
    return undefined;
  }
}

interface WsData {
  unsubscribe?: () => void;
}

/**
 * The local API and dashboard. Only 127.0.0.1, only with the right Host header (no DNS rebinding), and every data
 * call needs the token, which the browser gets in the URL fragment so it never reaches a log.
 */
export async function startApi(o: ApiOptions): Promise<ApiInfo & { stop(): Promise<void> }> {
  const token = o.token ?? newToken();
  const crew = o.crew;
  let port = 0;

  const hostOk = (req: Request) => {
    const host = req.headers.get("host") ?? "";
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
  };
  const authed = (req: Request, url: URL) => {
    const h = req.headers.get("authorization") ?? "";
    if (h.startsWith("Bearer ") && same(h.slice(7), token)) return true;
    // WebSockets can't send headers from a browser: the token comes as a query parameter on this one route.
    return url.pathname === "/api/events" && same(url.searchParams.get("token") ?? "", token);
  };

  async function api(req: Request, url: URL, server: Bun.Server<WsData>): Promise<Response | undefined> {
    const p = url.pathname;
    const m = req.method;
    const body = async () => (m === "GET" ? {} : ((await req.json().catch(() => ({}))) as Record<string, any>));
    if (p === "/api/events") {
      return server.upgrade(req, { data: {} }) ? undefined : json({ error: "upgrade" }, 400);
    }
    if (p === "/api/state" && m === "GET") return json({ status: crew.status(), agents: crew.liveAgents(), log: crew.recentLog() });
    if (p === "/api/cycle" && m === "POST") {
      crew.wake();
      return json({ ok: true });
    }
    if (p === "/api/repos" && m === "GET") return json((await crew.repos()).map(({ ref, ...r }) => ({ ...r, kind: ref.kind, webUrl: ref.webUrl, host: ref.host })));
    if (p === "/api/repos" && m === "POST") {
      const b = await body();
      const mode = REVIEW_MODES.includes(b.mode) ? b.mode : "inbox";
      const r = await crew.addRepo(String(b.url ?? ""), mode);
      return "error" in r ? json(r, 400) : json({ id: r.repo.id, user: r.user });
    }
    const repoMatch = /^\/api\/repos\/([a-z0-9._-]+)$/.exec(p);
    if (repoMatch && m === "PATCH") {
      const b = await body();
      const pick = <T extends string>(v: unknown, list: readonly T[]) => (list.includes(v as T) ? (v as T) : undefined);
      const review = { mode: pick(b.review?.mode, REVIEW_MODES), authors: pick(b.review?.authors, ["others", "all", "mine"] as const), reviewDrafts: flagOf(b.review?.reviewDrafts), reviewBots: flagOf(b.review?.reviewBots), baseBranches: branches(b.review?.baseBranches) };
      const flag = flagOf;
      const attend = { mode: pick(b.attend?.mode, REVIEW_MODES), authors: pick(b.attend?.authors, ATTEND_AUTHORS), fromCrew: flag(b.attend?.fromCrew), conflicts: flag(b.attend?.conflicts), ci: flag(b.attend?.ci), protectedFiles: pick(b.attend?.protectedFiles, ["approve", "auto"] as const), decide: pick(b.attend?.decide, ["ask", "own"] as const), autonomy: pick(b.attend?.autonomy, ["standard", "full"] as const), reReview: flag(b.attend?.reReview), reReviewWho: pick(b.attend?.reReviewWho, RE_REVIEW_WHO) };
      const clean = <T extends object>(x: T) => Object.fromEntries(Object.entries(x).filter(([, v]) => v !== undefined)) as Partial<T>;
      // A review account is checked before it's saved: its token is found and it isn't you. "" goes back to you.
      let account: string | null | undefined;
      let user: string | undefined;
      if (typeof b.review?.account === "string") {
        const name = b.review.account.trim();
        if (name) {
          const check = await crew.checkAccount(repoMatch[1]!, name);
          if (!check) return json({ error: "not-found" }, 404);
          if ("error" in check) return json({ error: "account", problem: check.error, name: check.name, message: check.message }, 400);
          account = name;
          user = check.user;
        } else account = null;
      }
      // Review criteria: a value for this repository, null to follow the setting for all of them.
      const crit = criteria(b.review);
      if ("error" in crit) return json({ error: "invalid", field: crit.error }, 400);
      // Automatic approvals: true or false for this repository, null to follow the setting for all of them.
      const profile = b.review?.profile === null ? null : pick(b.review?.profile, REVIEW_PROFILES);
      const approve = b.review?.allowApprove === null ? null : flag(b.review?.allowApprove);
      // Auto-merge: a method for this repository, null to follow the setting for all of them.
      const autoMerge = b.attend?.autoMerge === null ? null : pick(b.attend?.autoMerge, ["off", "squash", "merge", "rebase"] as const);
      // Simple and advanced mode: this repository's goals and knobs, each one or null for the global.
      let tune: RepoTune | undefined;
      if (b.review?.tune !== undefined) {
        const parsed = RepoTuneSchema.safeParse(b.review.tune);
        if (!parsed.success) return json({ error: "invalid", field: String(parsed.error.issues[0]?.path.join(".") || "tune") }, 400);
        tune = parsed.data;
      }
      const updated = await crew.updateRepo(repoMatch[1]!, {
        tune,
        review: { ...clean(review), ...crit.values, ...(account !== undefined ? { account } : {}), ...(approve !== undefined ? { allowApprove: approve } : {}), ...(profile !== undefined ? { profile } : {}) },
        attend: { ...clean(attend), ...(autoMerge !== undefined ? { autoMerge } : {}) },
        paused: flag(b.paused),
      });
      return updated ? json({ ok: true, ...(user ? { user } : {}) }) : json({ error: "not-found" }, 404);
    }
    const previewMatch = /^\/api\/repos\/([a-z0-9._-]+)\/preview$/.exec(p);
    if (previewMatch && m === "GET") {
      const pv = await crew.previewRepo(previewMatch[1]!);
      return pv ? json(pv) : json({ error: "not-found" }, 404);
    }
    if (p === "/api/preview" && m === "POST") {
      const pv = await crew.previewUrl(String((await body()).url ?? ""));
      return "error" in pv ? json(pv, 400) : json(pv);
    }
    if (p === "/api/hosts" && m === "GET") return json(await crew.hosts());
    // A second account to post reviews as: check it, invite it, sign it in to gh, accept the invitations.
    if (p === "/api/account/user" && m === "GET") {
      const r = await crew.accountUser(url.searchParams.get("login") ?? "", url.searchParams.get("host") ?? undefined);
      return "error" in r ? json(r, r.error === "not-found" ? 404 : 400) : json(r);
    }
    const ids = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
    if (p === "/api/account/invite" && m === "POST") {
      const b = await body();
      return json(await crew.accountInvite(String(b.login ?? ""), ids(b.repos)));
    }
    if (p === "/api/account/signin" && m === "POST") {
      const b = await body();
      return json(await crew.accountSignIn(String(b.login ?? ""), typeof b.host === "string" ? b.host : undefined));
    }
    if (p === "/api/account/signin" && m === "GET") return json(crew.signInStatus());
    if (p === "/api/account/signin" && m === "DELETE") {
      crew.cancelSignIn();
      return json({ ok: true });
    }
    if (p === "/api/account/accept" && m === "POST") {
      const b = await body();
      const r = await crew.accountAccept(String(b.login ?? ""), ids(b.repos));
      return "error" in r ? json(r, 400) : json(r);
    }
    // A pasted token: it goes to the system keychain and is never written to a file, a log or an answer.
    if (p === "/api/account/token" && m === "POST") {
      const b = await body();
      const r = await crew.accountToken(ids(b.repos), typeof b.token === "string" ? b.token : "", b.reviewOwn === true);
      return "error" in r ? json(r, 400) : json(r);
    }
    if (repoMatch && m === "DELETE") return (await crew.removeRepo(repoMatch[1]!)) ? json({ ok: true }) : json({ error: "not-found" }, 404);
    if (p === "/api/inbox" && m === "GET") return json(crew.inbox());
    const inboxMatch = /^\/api\/inbox\/([rf]\d+)(?:\/(approve|discard|preview))?$/.exec(p);
    if (inboxMatch && !inboxMatch[2] && m === "GET") {
      const item = await crew.inboxItem(inboxMatch[1]!);
      return item ? json(item) : json({ error: "not-found" }, 404);
    }
    // Approve, optionally with edits: findings dropped, reworded or re-rated. The verdict is decided again by core.
    if (inboxMatch?.[2] === "approve" && m === "POST") {
      const parsed = parseReviewEdits((await body()).edits);
      if ("error" in parsed) return json({ error: "invalid", field: parsed.error }, 400);
      const r = await crew.approve(inboxMatch[1]!, hasEdits(parsed.edits) ? parsed.edits : undefined);
      return r.kind === "invalid" ? json({ error: r.error, ...(r.ids ? { ids: r.ids } : {}) }, 400) : json(r);
    }
    // What approving would post, with the same edits, rendered by the same code; nothing reaches the host.
    if (inboxMatch?.[2] === "preview" && m === "POST") {
      if (!inboxMatch[1]!.startsWith("r")) return json({ error: "not-found" }, 404);
      const parsed = parseReviewEdits((await body()).edits);
      if ("error" in parsed) return json({ error: "invalid", field: parsed.error }, 400);
      const r = await crew.previewPost(inboxMatch[1]!, parsed.edits);
      if ("error" in r) return json(r, r.error === "not-found" ? 404 : 400);
      return json(r);
    }
    if (inboxMatch?.[2] === "discard" && m === "POST") return json({ ok: await crew.discard(inboxMatch[1]!) });
    // One finding of a review: the code around it at the reviewed commit, and what you thought of it.
    const findingMatch = /^\/api\/findings\/(r\d+)\/([A-Za-z0-9_.-]{1,40})\/(context|feedback)$/.exec(p);
    if (findingMatch?.[3] === "context" && m === "GET") {
      const r = await crew.findingContext(findingMatch[1]!, findingMatch[2]!, contextRadius(url.searchParams.get("radius") ?? undefined));
      return r ? json(r) : json({ error: "not-found" }, 404);
    }
    if (findingMatch?.[3] === "feedback" && (m === "POST" || m === "DELETE")) {
      const value = m === "DELETE" ? null : (await body()).value;
      if (value !== null && !isFeedbackValue(value)) return json({ error: "invalid", field: "value" }, 400);
      return (await crew.setFeedback(findingMatch[1]!, findingMatch[2]!, value)) ? json({ ok: true, value }) : json({ error: "not-found" }, 404);
    }
    // Feedback on findings, counted per lens and per harness over a period. Local only.
    if (p === "/api/feedback" && m === "GET") {
      const days = parseStatsDays(url.searchParams.get("days") ?? "30");
      const repo = url.searchParams.get("repo") ?? undefined;
      if (days === undefined) return json({ error: "days" }, 400);
      if (repo !== undefined && !/^[a-z0-9._-]+$/.test(repo)) return json({ error: "repo" }, 400);
      return json(crew.feedbackSummary(days, repo));
    }
    // What one agent run did, step by step (the live board only shows its last tool).
    const agentMatch = /^\/api\/agents\/([^/]{1,400})\/events$/.exec(p);
    if (agentMatch && m === "GET") {
      let id: string;
      try {
        id = decodeURIComponent(agentMatch[1]!);
      } catch {
        return json({ error: "not-found" }, 404);
      }
      const run = crew.agentEvents(id);
      return run ? json(run) : json({ error: "not-found" }, 404);
    }
    const resetMatch = /^\/api\/repos\/([a-z0-9._-]+)\/attend\/([0-9]+)\/reset-items$/.exec(p);
    if (resetMatch && m === "POST") {
      const count = await crew.resetAttendItems(resetMatch[1]!, Number(resetMatch[2]!));
      return json({ ok: true, reset: count });
    }
    // Stop the review or the answer running on one pull request.
    const jobMatch = /^\/api\/jobs\/([a-z0-9._-]+)\/([0-9]+)\/cancel$/.exec(p);
    if (jobMatch && m === "POST") {
      const [, repo, n] = jobMatch as unknown as [string, string, string];
      if (!(await crew.knowsRepo(repo))) return json({ error: "not-found" }, 404);
      const stopped = crew.cancelJob(repo, Number(n));
      if (stopped) return json({ ok: true, stopped });
      // Past the point of no return: the push or the post is on its way and can't be taken back.
      return crew.jobPublishing(repo, Number(n)) ? json({ error: "publishing" }, 409) : json({ error: "not-running" }, 404);
    }
    // Which pull requests the crew will review, in what order, and why not the others.
    if (p === "/api/reviews" && m === "GET") return json(await crew.reviewQueue());
    const nowMatch = /^\/api\/reviews\/([a-z0-9._-]+)\/([0-9]+)\/now$/.exec(p);
    if (nowMatch && m === "POST") {
      const r = await crew.reviewNow(nowMatch[1]!, Number(nowMatch[2]!));
      if ("ok" in r) return json(r);
      return json(r, r.error === "not-found" ? 404 : r.error === "host" ? 502 : 409);
    }
    if (p === "/api/pulls" && m === "GET") return json(await crew.pulls({ status: url.searchParams.get("status") === "1" }));
    const pullMatch = /^\/api\/pulls\/([a-z0-9._-]+)\/([0-9]+)\/(attend|retry|dismiss|hands-off)$/.exec(p);
    if (pullMatch && m === "POST") {
      const [, repo, n, action] = pullMatch as unknown as [string, string, string, string];
      const number = Number(n);
      if (action === "attend") {
        const r = await crew.attendNow(repo, number);
        return "error" in r ? json(r, r.error === "not-found" ? 404 : r.error === "host" ? 502 : 409) : json(r);
      }
      if (action === "hands-off") {
        const { on } = await body();
        if (typeof on !== "boolean") return json({ error: "bad-request" }, 400);
        if (!(await crew.knowsRepo(repo))) return json({ error: "not-found" }, 404);
        return json({ ok: true, cancelled: crew.setHandsOff(repo, number, on) });
      }
      const { key } = await body();
      if (typeof key !== "string" || !key || key.length > 300) return json({ error: "bad-key" }, 400);
      const ok = action === "retry" ? crew.retryAttendItem(repo, number, key) : crew.dismissAttendItem(repo, number, key);
      return ok ? json({ ok: true }) : json({ error: "not-found" }, 404);
    }
    if (p === "/api/history" && m === "GET") return json(crew.history(Math.max(1, Math.min(200, Number.parseInt(url.searchParams.get("limit") ?? "", 10) || 50))));
    if (p === "/api/harnesses" && m === "GET") return json(await crew.harnesses());
    const proveMatch = /^\/api\/harnesses\/([a-z0-9][a-z0-9-]*)\/prove$/.exec(p);
    if (proveMatch && m === "POST") {
      const r = await crew.prove(proveMatch[1]!);
      return "error" in r ? json(r, r.error === "busy" ? 409 : 400) : json(r);
    }
    if (p === "/api/settings" && m === "GET") return json(crew.settings());
    // Back to what Crewreview recommends. Without `confirm` it only says what would change.
    if (p === "/api/reset/backup" && m === "GET") return json(await crew.lastBackup());
    if (p === "/api/reset/undo" && m === "POST") {
      const r = await crew.undoReset();
      return "error" in r ? json(r, 404) : json(r);
    }
    if (p === "/api/reset" && m === "POST") {
      const b = await body();
      if (!isResetScope(b.scope)) return json({ error: "scope" }, 400);
      if (b.confirm !== true) return json({ plan: await crew.resetPlan(b.scope) });
      const r = await crew.reset(b.scope);
      return "error" in r ? json(r, 400) : json(r);
    }
    if (p === "/api/settings/defaults" && m === "GET") return json(crew.defaults());
    if (p === "/api/settings" && m === "PATCH") {
      const b = await body();
      const r = await crew.updateSettings({ values: b.values && typeof b.values === "object" ? b.values : undefined, autostart: b.autostart });
      return "error" in r ? json(r, r.error === "not-desktop" ? 409 : 400) : json(r);
    }
    if (p === "/api/labels/preview" && m === "POST") {
      const b = await body();
      const style = SEVERITY_STYLES.includes(b.style) ? (b.style as (typeof SEVERITY_STYLES)[number]) : undefined;
      const labels = LabelOverridesSchema.safeParse(b.labels ?? {});
      if (!style || !labels.success) return json({ error: "invalid" }, 400);
      return json(crew.previewLabels({ style, labels: labels.data, language: typeof b.language === "string" ? b.language : undefined }));
    }
    if (p === "/api/team" && m === "GET") return json(crew.team());
    if (p === "/api/team" && m === "PATCH") {
      const r = await crew.updateTeam(await body());
      return "error" in r ? json(r, 400) : json(r);
    }
    if (p === "/api/skills" && m === "GET") return json(await crew.skills());
    // Lenses: the ones that come with Crewreview and the person's own. Text is capped before it is read.
    const lensStatus = (error: string) => (error === "not-found" ? 404 : error === "exists" || error === "builtin-unchanged" ? 409 : 400);
    const tooBig = (v: unknown) => typeof v === "string" && v.length > LENS_MAX_CHARS + 2_000;
    if (p === "/api/lenses" && m === "GET") return json(await crew.lenses());
    if (p === "/api/lenses/import" && m === "POST") {
      const b = await body();
      if (typeof b.text !== "string") return json({ error: "bad-request" }, 400);
      if (tooBig(b.text)) return json({ error: "too-long" }, 413);
      const r = await crew.importLens({ text: b.text, ...(typeof b.fileName === "string" ? { fileName: b.fileName.slice(0, 200) } : {}), ...(typeof b.id === "string" && b.id ? { id: b.id } : {}), confirm: b.confirm === true });
      return "error" in r ? json(r, lensStatus(r.error)) : json(r);
    }
    const lensMatch = /^\/api\/lenses\/([^/]+)(?:\/(export|duplicate))?$/.exec(p);
    if (lensMatch) {
      const id = decodeURIComponent(lensMatch[1]!);
      const action = lensMatch[2];
      if (!action && m === "PUT") {
        const b = await body();
        if (typeof b.rubric !== "string") return json({ error: "bad-request" }, 400);
        if (tooBig(b.rubric)) return json({ error: "too-long" }, 413);
        const r = await crew.saveLens({ id, rubric: b.rubric, ...(typeof b.title === "string" ? { title: b.title } : {}), ...(typeof b.applies === "string" ? { applies: b.applies } : {}), ...(typeof b.basedOn === "string" && b.basedOn ? { basedOn: b.basedOn } : {}) });
        return "error" in r ? json(r, lensStatus(r.error)) : json(r);
      }
      if (!action && m === "DELETE") {
        const r = await crew.removeLens(id);
        return "error" in r ? json(r, lensStatus(r.error)) : json(r);
      }
      if (action === "export" && m === "GET") {
        const r = await crew.exportLens(id);
        return "error" in r ? json(r, lensStatus(r.error)) : json(r);
      }
      if (action === "duplicate" && m === "POST") {
        const b = await body();
        if (typeof b.to !== "string") return json({ error: "bad-request" }, 400);
        const r = await crew.duplicateLens(id, b.to, typeof b.title === "string" ? b.title.slice(0, 120) : undefined);
        return "error" in r ? json(r, lensStatus(r.error)) : json(r);
      }
    }
    // Crew mode tasks: list, one with its ledger, a new one, and your approvals.
    if (p === "/api/stats" && m === "GET") {
      const days = parseStatsDays(url.searchParams.get("days") ?? "7");
      const repo = url.searchParams.get("repo") ?? undefined;
      if (days === undefined) return json({ error: "days" }, 400);
      if (repo !== undefined && !/^[a-z0-9._-]+$/.test(repo)) return json({ error: "repo" }, 400);
      return json(crew.stats(days, repo));
    }
    if (p === "/api/tasks" && m === "GET") return json(await crew.tasks());
    if (p === "/api/tasks" && m === "POST") {
      const b = await body();
      const pickOne = <T extends string>(v: unknown, list: readonly T[]) => (list.includes(v as T) ? (v as T) : undefined);
      const r = await crew.newTask(String(b.repo ?? ""), typeof b.text === "string" ? b.text.slice(0, 4000) : "", {
        mode: pickOne(b.mode, ["inbox", "auto"] as const),
        as: pickOne(b.as, ["you", "crew"] as const),
        base: typeof b.base === "string" && /^[A-Za-z0-9._/-]{1,200}$/.test(b.base) ? b.base : undefined,
      });
      return "error" in r ? json(r, r.error === "not-found" ? 404 : 400) : json(r);
    }
    const taskMatch = /^\/api\/tasks\/([a-z0-9][a-z0-9-]{0,80})(?:\/(approve|cancel|run))?$/.exec(p);
    if (taskMatch && !taskMatch[2] && m === "GET") {
      const t = await crew.task(taskMatch[1]!);
      return t ? json(t) : json({ error: "not-found" }, 404);
    }
    if (taskMatch?.[2] && m === "POST") {
      const t = await crew.taskAction(taskMatch[1]!, taskMatch[2] as "approve" | "cancel" | "run");
      return t ? json(t) : json({ error: "not-found" }, 404);
    }
    // The technical report, to download: Markdown with a JSON appendix, redacted. It's built here and goes nowhere else.
    if (p === "/api/report/save" && m === "POST") {
      const repo = url.searchParams.get("repo") ?? undefined;
      if (repo !== undefined && !/^[a-z0-9][a-z0-9._-]{0,100}$/.test(repo)) return json({ error: "bad-repo" }, 400);
      const days = Number.parseInt(url.searchParams.get("days") ?? "", 10);
      try {
        return json({ path: await crew.saveTechReport({ days: Number.isFinite(days) ? days : undefined, repo }) });
      } catch (e: any) {
        return json({ error: "save-failed", code: typeof e?.code === "string" ? e.code : undefined }, 500);
      }
    }
    if (p === "/api/report" && m === "GET") {
      const repo = url.searchParams.get("repo") ?? undefined;
      if (repo !== undefined && !/^[a-z0-9][a-z0-9._-]{0,100}$/.test(repo)) return json({ error: "bad-repo" }, 400);
      const days = Number.parseInt(url.searchParams.get("days") ?? "", 10);
      const r = await crew.techReport({ days: Number.isFinite(days) ? days : undefined, repo });
      return new Response(r.markdown, { headers: { "content-type": "text/markdown; charset=utf-8", "content-disposition": `attachment; filename="${r.fileName}"`, "cache-control": "no-store" } });
    }
    if (p === "/api/limits" && m === "GET") return json({ ...crew.limits(), usageToday: await crew.usageToday() });
    return json({ error: "not-found" }, 404);
  }

  const server = Bun.serve<WsData>({
    hostname: "127.0.0.1",
    port: o.port ?? 0,
    // Some answers ask the git hosts first (who you are on each, a group's 30 repositories): a company GitLab can take
    // longer than Bun's 10-second default, which cut the request and left the page waiting.
    idleTimeout: 120,
    // The page and its scripts are the same for everyone and carry no data or token, so they're served before the
    // Host check below; everything with data is under /api/ and checked.
    routes: { "/": o.page as Bun.HTMLBundle },
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (!hostOk(req)) return new Response("forbidden", { status: 403 });
      if (!url.pathname.startsWith("/api/")) return new Response("not found", { status: 404 });
      if (!authed(req, url)) return json({ error: "unauthorized" }, 401);
      // A browser page on another site can't send our token; this blocks cross-site form posts as well.
      if (req.method !== "GET" && req.headers.get("x-crewreview") !== "1") return json({ error: "missing header" }, 400);
      try {
        return await api(req, url, srv);
      } catch (e) {
        return json({ error: e instanceof Error ? e.message : String(e) }, 500);
      }
    },
    websocket: {
      open(ws: ServerWebSocket<WsData>) {
        ws.send(JSON.stringify({ type: "snapshot", status: crew.status(), agents: crew.liveAgents(), log: crew.recentLog() }));
        ws.data.unsubscribe = crew.subscribe((e: CrewEvent) => ws.send(JSON.stringify(e)));
      },
      message() {},
      close(ws: ServerWebSocket<WsData>) {
        ws.data.unsubscribe?.();
      },
    },
  });
  port = server.port ?? 0;
  const info: ApiInfo = { url: `http://127.0.0.1:${port}/`, port, token, pid: process.pid, version: crew.o.version };
  await mkdir(o.stateDir, { recursive: true });
  await writeFile(apiFile(o.stateDir), JSON.stringify(info), { mode: 0o600 });
  await chmod(apiFile(o.stateDir), 0o600).catch(() => {});
  return {
    ...info,
    async stop() {
      server.stop(true);
      await rm(apiFile(o.stateDir), { force: true });
    },
  };
}

/** Ask the running daemon to cancel the review or answer on one pull request: how many jobs it stopped ("publishing": it's past the point of no return). */
export async function cancelRunning(info: ApiInfo, repo: string, number: number): Promise<number | "publishing"> {
  const res = await fetch(`${info.url}api/jobs/${encodeURIComponent(repo)}/${number}/cancel`, { method: "POST", headers: { authorization: `Bearer ${info.token}`, "x-crewreview": "1" } });
  if (res.status === 404) return 0;
  if (res.status === 409) return "publishing";
  if (!res.ok) throw new Error(`the daemon answered ${res.status}`);
  return ((await res.json()) as { stopped: number }).stopped;
}

/** The address to open in a browser: the token travels in the fragment, which browsers never send to a server. */
export function dashboardUrl(info: ApiInfo): string {
  return `${info.url}#token=${info.token}`;
}
