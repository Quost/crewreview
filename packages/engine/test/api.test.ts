import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Harness } from "@crewreview/harness";
import { createTranslator } from "@crewreview/i18n";
import { repoRef } from "@crewreview/hosts";
import { appDirs, configFile, ConformanceStore, CrewDaemon, loadRepos, newRepoEntry, parseConfig, readApiInfo, reposFile, saveRepos, startApi, Store } from "../src/index.ts";

let home: string;
let server: Awaited<ReturnType<typeof startApi>>;
let crew: CrewDaemon;
let dirs: ReturnType<typeof appDirs>;

beforeAll(async () => {
  home = await mkdtemp(join(tmpdir(), "crewreview-api-"));
  dirs = appDirs({ CREWREVIEW_HOME: home });
  crew = new CrewDaemon({ dirs, config: parseConfig({}), version: "test", ui: createTranslator("en"), store: new Store(":memory:"), conformance: ConformanceStore.in(dirs.state), registry: new Map([["claude", {} as Harness]]) });
  server = await startApi({ crew, page: new Response("<html>dashboard</html>", { headers: { "content-type": "text/html" } }), stateDir: dirs.state });
});

afterAll(async () => {
  await server.stop();
  await rm(home, { recursive: true, force: true });
});

const auth = () => ({ authorization: `Bearer ${server.token}` });

describe("local API", () => {
  test("listens on 127.0.0.1 and leaves its address in a private file", async () => {
    expect(server.url).toStartWith("http://127.0.0.1:");
    const info = await readApiInfo(join(home, "state"));
    expect(info?.port).toBe(server.port);
    if (process.platform !== "win32") expect((await stat(join(home, "state", "api.json"))).mode & 0o777).toBe(0o600);
  });

  test("the page is public, data needs the token", async () => {
    expect(await (await fetch(server.url)).text()).toContain("dashboard");
    expect((await fetch(`${server.url}api/state`)).status).toBe(401);
    expect((await fetch(`${server.url}api/state`, { headers: { authorization: "Bearer nope" } })).status).toBe(401);
    const ok = await fetch(`${server.url}api/state`, { headers: auth() });
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { status: { version: string } }).status.version).toBe("test");
  });

  test("a foreign Host header is refused (DNS rebinding)", async () => {
    const res = await fetch(`${server.url}api/state`, { headers: { ...auth(), host: "evil.example:80" } });
    expect(res.status).toBe(403);
  });

  test("writes need the custom header, so another site can't post a form", async () => {
    expect((await fetch(`${server.url}api/cycle`, { method: "POST", headers: auth() })).status).toBe(400);
    expect((await fetch(`${server.url}api/cycle`, { method: "POST", headers: { ...auth(), "x-crewreview": "1" } })).status).toBe(200);
  });

  test("lists and validation", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    expect(await (await fetch(`${server.url}api/inbox`, { headers: auth() })).json()).toEqual([]);
    expect(await (await fetch(`${server.url}api/repos`, { headers: auth() })).json()).toEqual([]);
    const bad = await fetch(`${server.url}api/repos`, { method: "POST", headers: h, body: JSON.stringify({ url: "not a url" }) });
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe("url");
    expect((await fetch(`${server.url}api/inbox/r999`, { headers: auth() })).status).toBe(404);
  });

  test("automatic approvals per repository: on, off, or back to the setting for all", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    await saveRepos(reposFile(dirs), [newRepoEntry(repoRef("github", "github.com", "acme/shop"))]);
    const set = (allowApprove: unknown) => fetch(`${server.url}api/repos/acme-shop`, { method: "PATCH", headers: h, body: JSON.stringify({ review: { allowApprove } }) });
    const now = async () => (await loadRepos(reposFile(dirs)))[0]!.review.allowApprove;
    expect(await now()).toBeUndefined();
    expect((await set(true)).status).toBe(200);
    expect(await now()).toBe(true);
    await set("yes"); // not a flag: left as it was
    expect(await now()).toBe(true);
    await set(false);
    expect(await now()).toBe(false);
    await set(null);
    expect(await now()).toBeUndefined();
    await saveRepos(reposFile(dirs), []);
  });

  test("how comments look: a repository's own style and labels, null to follow the global ones, bad input refused", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    await saveRepos(reposFile(dirs), [newRepoEntry(repoRef("github", "github.com", "acme/shop"))]);
    const set = (review: unknown, attend?: unknown) => fetch(`${server.url}api/repos/acme-shop`, { method: "PATCH", headers: h, body: JSON.stringify({ review, attend }) });
    const now = async () => (await loadRepos(reposFile(dirs)))[0]!;
    expect((await set({ severityStyle: "custom", requestSelf: "on-start", labels: { severity: { blocker: { icon: "🛑", label: " Stop " } }, category: { ui: { icon: "" } } } })).status).toBe(200);
    expect((await now()).review).toMatchObject({ severityStyle: "custom", requestSelf: "on-start", labels: { severity: { blocker: { icon: "🛑", label: "Stop" } } } });
    expect((await now()).review.labels?.category).toBeUndefined();
    // Refused and left as it was.
    const bad = await set({ labels: { severity: { blocker: { icon: "[a](http://x.y)" } } } });
    expect([bad.status, ((await bad.json()) as { field: string }).field]).toEqual([400, "review.labels"]);
    expect((await set({ severityStyle: "neon" })).status).toBe(400);
    expect((await set({ requestSelf: "sometimes" })).status).toBe(400);
    expect((await now()).review.severityStyle).toBe("custom");
    await set({ severityStyle: null, requestSelf: null, labels: null });
    const back = (await now()).review;
    expect([back.severityStyle, back.requestSelf, back.labels]).toEqual([undefined, undefined, undefined]);
    // The answer side: who is asked to look again.
    await set({}, { reReviewWho: "all", reReview: false });
    expect((await now()).attend).toMatchObject({ reReviewWho: "all", reReview: false });
    // Whose pull requests it answers: yours by default, a colleague's only when set, and a bad value is ignored.
    expect((await now()).attend.authors).toBe("mine");
    await set({}, { authors: "all" });
    expect((await now()).attend.authors).toBe("all");
    await set({}, { authors: "everybody" });
    expect((await now()).attend.authors).toBe("all");
    await saveRepos(reposFile(dirs), []);
  });

  test("the labels preview renders what would be posted, and the settings carry the labels", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    const res = await fetch(`${server.url}api/labels/preview`, { method: "POST", headers: h, body: JSON.stringify({ style: "custom", language: "pt-BR", labels: { severity: { nit: { icon: "·" } }, category: { tests: { icon: "🧪" } } } }) });
    const p = (await res.json()) as { summary: string; findings: { severity: string; heading: string }[] };
    expect(p.summary).toContain("· detalhe: 1");
    expect(p.findings[1]!.heading).toContain("Correção, 🧪 Testes");
    expect((await fetch(`${server.url}api/labels/preview`, { method: "POST", headers: h, body: JSON.stringify({ style: "custom", labels: { severity: { nit: { icon: "<b>" } } } }) })).status).toBe(400);
    expect((await fetch(`${server.url}api/labels/preview`, { method: "POST", headers: h, body: JSON.stringify({ style: "x" }) })).status).toBe(400);
    const s = (await (await fetch(`${server.url}api/settings`, { headers: auth() })).json()) as { values: Record<string, unknown>; labels: unknown };
    expect(s.values["review.severityStyle"]).toBe("crewreview");
    expect(s.values["review.requestSelf"]).toBe("off");
    expect(s.labels).toEqual({});
  });

  test("the defaults come from the schema, need the token, and match a config with nothing in it", async () => {
    expect((await fetch(`${server.url}api/settings/defaults`)).status).toBe(401);
    const d = (await (await fetch(`${server.url}api/settings/defaults`, { headers: auth() })).json()) as {
      values: Record<string, unknown>;
      labels: unknown;
      style: { preset: string };
      repo: { review: Record<string, unknown>; attend: Record<string, unknown> };
    };
    const live = (await (await fetch(`${server.url}api/settings`, { headers: auth() })).json()) as { values: Record<string, unknown> };
    // This daemon runs on parseConfig({}), so what it holds now is the defaults, key for key.
    expect(d.values).toEqual(live.values);
    expect(d.values["review.ci"]).toBe("any");
    expect(d.values["schedule.keepAwake"]).toBe(true);
    expect(d.values["limits.dailyRuns"]).toBeNull();
    expect(d.labels).toEqual({});
    expect(d.style).toEqual({ preset: "thorough" });
    expect(d.repo.review).toEqual({ mode: "inbox", authors: "others", reviewDrafts: false, reviewBots: false, baseBranches: [] });
    expect(d.repo.attend).toMatchObject({ mode: "off", fromCrew: false, conflicts: false, ci: false, protectedFiles: "approve", decide: "own", autonomy: "standard", reReview: true, reReviewWho: "commented" });
  });

  test("the defaults ignore what the config on disk says", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    const before = (await (await fetch(`${server.url}api/settings/defaults`, { headers: auth() })).json()) as { values: Record<string, unknown> };
    const patched = await fetch(`${server.url}api/settings`, { method: "PATCH", headers: h, body: JSON.stringify({ values: { "review.ci": "passing", "limits.dailyRuns": 7 } }) });
    expect(patched.status).toBe(200);
    const live = (await (await fetch(`${server.url}api/settings`, { headers: auth() })).json()) as { values: Record<string, unknown> };
    expect(live.values["review.ci"]).toBe("passing");
    const after = (await (await fetch(`${server.url}api/settings/defaults`, { headers: auth() })).json()) as { values: Record<string, unknown> };
    expect(after.values).toEqual(before.values);
    expect(after.values["review.ci"]).toBe("any");
    await fetch(`${server.url}api/settings`, { method: "PATCH", headers: h, body: JSON.stringify({ values: { "review.ci": "any", "limits.dailyRuns": null } }) });
  });

  test("tasks: none yet, a task on a repository that isn't linked, an unknown task, a malformed id", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    expect(await (await fetch(`${server.url}api/tasks`, { headers: auth() })).json()).toEqual([]);
    expect((await fetch(`${server.url}api/skills`)).status).toBe(401);
    const cat = (await (await fetch(`${server.url}api/skills`, { headers: auth() })).json()) as { skills: { id: string; kind: string; body: string }[]; tasks: string[] };
    expect(cat.tasks).toEqual(["plan", "relay", "review", "verify"]);
    expect(cat.skills.map((s) => s.id)).toEqual(expect.arrayContaining(["plan", "relay", "lens-correctness"]));
    expect(cat.skills.every((s) => s.body.length > 0 && ["role", "method", "lens"].includes(s.kind))).toBe(true);
    const nowhere = await fetch(`${server.url}api/tasks`, { method: "POST", headers: h, body: JSON.stringify({ repo: "nope", text: "Do it" }) });
    expect([nowhere.status, ((await nowhere.json()) as { error: string }).error]).toEqual([404, "not-found"]);
    const empty = await fetch(`${server.url}api/tasks`, { method: "POST", headers: h, body: JSON.stringify({ repo: "nope", text: "  " }) });
    expect(((await empty.json()) as { error: string }).error).toBe("empty");
    expect((await fetch(`${server.url}api/tasks/20261120-nope`, { headers: auth() })).status).toBe(404);
    expect((await fetch(`${server.url}api/tasks/20261120-nope/approve`, { method: "POST", headers: h })).status).toBe(404);
    expect((await fetch(`${server.url}api/tasks/..%2Fetc/approve`, { method: "POST", headers: h })).status).toBe(404);
  });

  test("lenses: list, change a built-in one, upload with a preview, copy, export and go back", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    const call = (path: string, init: RequestInit = {}) => fetch(`${server.url}api/${path}`, { ...init, headers: { ...h, ...(init.headers ?? {}) } });
    expect((await fetch(`${server.url}api/lenses`)).status).toBe(401);
    const list = async () => (await (await call("lenses")).json()) as { lenses: { id: string; source: string; rubric: string; modified: boolean }[]; enabled: string[]; skipped: unknown[] };
    const first = await list();
    expect(first.lenses.map((l) => l.id)).toEqual(expect.arrayContaining(["correctness", "ui"]));
    expect(first.enabled).toContain("ui");

    expect((await call("lenses/ui", { method: "PUT", body: JSON.stringify({ rubric: "# Mine\n\nContrast only." }) })).status).toBe(200);
    expect((await list()).lenses.find((l) => l.id === "ui")).toMatchObject({ source: "user", modified: true, rubric: "# Mine\n\nContrast only." });
    // The catalog of skills shows the text in use.
    const cat = (await (await call("skills")).json()) as { skills: { id: string; body: string; source: string }[] };
    expect(cat.skills.find((s) => s.id === "lens-ui")).toMatchObject({ body: "# Mine\n\nContrast only.", source: "user" });

    expect((await call("lenses/ui", { method: "DELETE" })).status).toBe(200);
    expect((await list()).lenses.find((l) => l.id === "ui")!.source).toBe("builtin");
    expect((await call("lenses/ui", { method: "DELETE" })).status).toBe(409);
    expect((await call("lenses/nope", { method: "DELETE" })).status).toBe(404);

    const text = "---\nname: my-ux\n---\n# My UX\n\nStates.";
    const preview = await call("lenses/import", { method: "POST", body: JSON.stringify({ text }) });
    expect(await preview.json()).toMatchObject({ id: "my-ux", replaces: null });
    expect((await list()).lenses.some((l) => l.id === "my-ux")).toBe(false);
    expect((await call("lenses/import", { method: "POST", body: JSON.stringify({ text, confirm: true }) })).status).toBe(200);
    expect((await list()).lenses.some((l) => l.id === "my-ux")).toBe(true);
    expect((await call("lenses/import", { method: "POST", body: JSON.stringify({ text: "x".repeat(30_000) }) })).status).toBe(413);
    expect((await call("lenses/import", { method: "POST", body: JSON.stringify({ text: "---\nbroken" }) })).status).toBe(400);

    expect((await call("lenses/my-ux/duplicate", { method: "POST", body: JSON.stringify({ to: "my-ux-2" }) })).status).toBe(200);
    expect((await call("lenses/my-ux/duplicate", { method: "POST", body: JSON.stringify({ to: "my-ux-2" }) })).status).toBe(409);
    const exported = (await (await call("lenses/my-ux/export")).json()) as { fileName: string; text: string };
    expect(exported).toMatchObject({ fileName: "my-ux.md" });
    expect(exported.text).toContain("title: My UX");
    expect((await call("lenses/..%2Fx", { method: "PUT", body: JSON.stringify({ rubric: "x" }) })).status).toBe(400);
  });

  test("the team: read it, save it, and refuse what config.toml can't hold", async () => {
    const h = { ...auth(), "x-crewreview": "1", "content-type": "application/json" };
    const config = configFile(dirs);
    type View = {
      seats: { id: string; named: boolean; harness: string; model?: string; dailyRuns?: number }[];
      roles: { role: string; seats: string[]; balance: string; configured: boolean; inheritedFrom?: string }[];
      harnesses: string[];
      choices: Record<string, { models: string[]; efforts: string[] }>;
      configPath?: string;
    };
    const view = async () => (await (await fetch(`${server.url}api/team`, { headers: auth() })).json()) as View;
    const save = (body: unknown) => fetch(`${server.url}api/team`, { method: "PATCH", headers: h, body: JSON.stringify(body) });

    // Nothing routed yet: every job shows the harnesses it would use, unconfigured.
    const start = await view();
    expect(start.seats).toEqual([]);
    expect(start.roles.every((r) => !r.configured)).toBe(true);
    expect(start.harnesses).toEqual(["claude"]);

    const draft = {
      seats: { planner: { harness: "claude", model: "opus", effort: "high", dailyRuns: 40 }, fast: { harness: "codex" } },
      roles: { review: { seats: ["fast", "planner"], balance: "spread" } },
    };
    const savedRes = await save(draft);
    expect(savedRes.status).toBe(200);
    const saved = ((await savedRes.json()) as { team: Awaited<ReturnType<typeof view>> }).team;
    expect(saved.seats.map((s) => [s.id, s.named, s.harness, s.model, s.dailyRuns])).toEqual([
      ["planner", true, "claude", "opus", 40],
      ["fast", true, "codex", undefined, undefined],
    ]);
    expect(saved.roles.find((r) => r.role === "review")).toMatchObject({ seats: ["fast", "planner"], balance: "spread", configured: true });
    // A seat name is not an agent: only real harnesses are offered to put a seat on, with what they can be asked for.
    expect(saved.harnesses).toEqual(["claude"]);
    expect(saved.choices.claude).toMatchObject({ models: expect.arrayContaining(["claude-opus-5-5"]), efforts: ["low", "medium", "high", "xhigh", "max"] });
    // Verify follows review, but that is a hint: nothing was said about verify, so nothing is written for it.
    expect(saved.roles.find((r) => r.role === "verify")).toMatchObject({ configured: false, inheritedFrom: "review", seats: ["fast", "planner"], balance: "spread" });
    const text = await readFile(config, "utf8");
    expect(text).toContain("[seats]");
    expect(text).toContain('planner = { harness = "claude", model = "opus", effort = "high", dailyRuns = 40 }');
    expect(text).toContain('review = { seats = ["fast", "planner"], balance = "spread" }');
    expect(text).not.toContain("verify =");

    // Choosing seats for verify makes it its own job, and only then is it in the file.
    expect((await save({ seats: draft.seats, roles: { review: draft.roles.review, verify: { seats: ["planner"], balance: "order" } } })).status).toBe(200);
    expect(await readFile(config, "utf8")).toContain('verify = { seats = ["planner"], balance = "order" }');
    expect((await view()).roles.find((r) => r.role === "verify")).toMatchObject({ configured: true, seats: ["planner"] });

    // What the file can't express comes back as a field, and the file stays as it was.
    const beforeBad = await readFile(config, "utf8");
    const badName = await save({ seats: { "No Good": { harness: "claude" } }, roles: {} });
    expect(badName.status).toBe(400);
    expect(await badName.json()).toMatchObject({ field: "seats.No Good" });
    const unknown = await save({ seats: {}, roles: { review: { seats: ["nope"], balance: "order" } } });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toMatchObject({ field: "roles.review.seats" });
    expect(await readFile(config, "utf8")).toBe(beforeBad);

    // Saving an empty team removes both tables: the jobs go back to the default harness.
    expect((await save({ seats: {}, roles: {} })).status).toBe(200);
    const cleared = await readFile(config, "utf8");
    expect(cleared).not.toContain("[seats]");
    expect(cleared).not.toContain("[roles]");
    expect((await view()).roles.every((r) => !r.configured)).toBe(true);
  });

  test("the event stream needs the token too", async () => {
    const ws = new WebSocket(`${server.url.replace("http", "ws")}api/events?token=${server.token}`);
    const first = await new Promise<any>((resolve, reject) => {
      ws.onmessage = (e) => resolve(JSON.parse(String(e.data)));
      ws.onerror = reject;
    });
    expect(first.type).toBe("snapshot");
    ws.close();
    const res = await fetch(`${server.url}api/events`, { headers: { upgrade: "websocket" } });
    expect(res.status).toBe(401);
  });
});
