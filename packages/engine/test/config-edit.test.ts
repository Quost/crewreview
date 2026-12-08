import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { editConfig, editTeam, parseConfig, patchToml } from "../src/index.ts";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const file = async (text?: string) => {
  const dir = await mkdtemp(join(tmpdir(), "crewreview-config-"));
  dirs.push(dir);
  const path = join(dir, "config.toml");
  if (text !== undefined) await writeFile(path, text);
  return path;
};

describe("editing config.toml one line at a time", () => {
  const hand = `# my settings
[schedule]
interval = "5m" # quieter
peakHours = "9-18"

[review]
settle = "2m"
`;

  test("changes the key's line and keeps comments and order", () => {
    expect(patchToml(hand, "schedule.interval", '"3m"')).toBe(hand.replace('interval = "5m" # quieter', 'interval = "3m" # quieter'));
  });

  test("adds a key to its table, a missing table at the end, and removes a key", () => {
    const added = patchToml(hand, "schedule.keepAwake", "false");
    expect(added).toContain('peakHours = "9-18"\nkeepAwake = false\n\n[review]');
    expect(patchToml(hand, "review.policy.allowApprove", "false")).toEndWith('settle = "2m"\n\n[review.policy]\nallowApprove = false\n');
    expect(patchToml(hand, "schedule.peakHours", undefined)).not.toContain("peakHours");
    expect(patchToml("", "limits.dailyRuns", "300")).toBe("[limits]\ndailyRuns = 300\n");
  });

  test("writes a valid file and returns the config it makes", async () => {
    const path = await file(hand);
    const r = await editConfig(path, { "schedule.interval": "10m", "limits.dailyRuns": 200, "schedule.keepAwake": false, "review.policy.allowApprove": true });
    expect("config" in r && { interval: r.config.schedule.interval, daily: r.config.limits.dailyRuns, awake: r.config.schedule.keepAwake, approve: r.config.review.policy.allowApprove }).toEqual({ interval: 600_000, daily: 200, awake: false, approve: true });
    const text = await readFile(path, "utf8");
    expect(text).toContain('interval = "10m" # quieter');
    expect(text).toContain("# my settings");
    // An optional limit goes back to none.
    const back = await editConfig(path, { "limits.dailyRuns": null });
    expect("config" in back && back.config.limits.dailyRuns).toBeUndefined();
  });

  test("the work order: oldest by default, one of four, and nothing else", async () => {
    expect(parseConfig({}).schedule.order).toBe("oldest");
    expect(() => parseConfig({ schedule: { order: "random" } })).toThrow();
    const path = await file(hand);
    const r = await editConfig(path, { "schedule.order": "stale" });
    expect("config" in r && r.config.schedule.order).toBe("stale");
    expect(await readFile(path, "utf8")).toContain('order = "stale"');
    const before = await readFile(path, "utf8");
    expect(await editConfig(path, { "schedule.order": "random" })).toMatchObject({ key: "schedule.order" });
    expect(await readFile(path, "utf8")).toBe(before);
  });

  test("a new file, and what it refuses: unknown keys, bad values, keys written some other way", async () => {
    const fresh = await file();
    expect(await editConfig(fresh, { "attend.quiet": "1m" })).toMatchObject({ config: { attend: { quiet: 60_000 } } });
    expect(await readFile(fresh, "utf8")).toStartWith("# Crewreview settings.");

    const path = await file('[review]\npolicy = { allowApprove = false }\n');
    const before = await readFile(path, "utf8");
    expect(await editConfig(path, { "harness.custom": [] })).toMatchObject({ key: "harness.custom" });
    expect(await editConfig(path, { "schedule.interval": "soon" })).toMatchObject({ key: "schedule.interval" });
    expect(await editConfig(path, { "limits.maxDiffLines": 0 })).toMatchObject({ key: "limits.maxDiffLines" });
    expect(await editConfig(path, { "review.policy.allowApprove": true })).toHaveProperty("error");
    expect(await readFile(path, "utf8")).toBe(before);
  });
});

describe("the minutes behind the time-saved estimate", () => {
  test("0 to 600 whole minutes are written under [stats]; anything else is refused", async () => {
    const path = await file();
    const r = await editConfig(path, { "stats.minutesPerReview": 20, "stats.minutesPerReply": 0, "stats.minutesPerFix": "12" });
    expect("config" in r && r.config.stats).toEqual({ minutesPerReview: 20, minutesPerReply: 0, minutesPerFix: 12, minutesPerConflict: 10 });
    expect(await readFile(path, "utf8")).toContain("[stats]");
    for (const bad of [-1, 601, 1.5, "abc", null, "", "  ", "\t"]) expect(await editConfig(path, { "stats.minutesPerFix": bad })).toMatchObject({ key: "stats.minutesPerFix" });
  });
});

describe("the commit identity and signing, as the settings page writes them", () => {
  test("[git] is written line by line, read back, and removed with an empty value", async () => {
    const path = await file('# mine\n[schedule]\ninterval = "10m"\n');
    const r = await editConfig(path, { "git.name": "Ana", "git.email": "ana@example.com", "git.signingKey": "~/.ssh/id.pub", "git.gpgFormat": "ssh", "git.sign": true, "git.gpgProgram": "ssh-keygen" });
    expect("config" in r && r.config.git).toEqual({ name: "Ana", email: "ana@example.com", signingKey: "~/.ssh/id.pub", gpgFormat: "ssh", sign: true, gpgProgram: "ssh-keygen" });
    expect(await readFile(path, "utf8")).toContain("# mine");
    const off = await editConfig(path, { "git.sign": false, "git.gpgProgram": "" });
    expect("config" in off && off.config.git).toMatchObject({ sign: false, signingKey: "~/.ssh/id.pub" });
    expect("config" in off && off.config.git.gpgProgram).toBeUndefined();
    const auto = await editConfig(path, { "git.sign": null });
    expect("config" in auto && auto.config.git.sign).toBeUndefined();
  });

  test("a format git doesn't know is refused and nothing is written", async () => {
    const path = await file("");
    expect(await editConfig(path, { "git.gpgFormat": "pgp" })).toMatchObject({ key: "git.gpgFormat" });
    expect(await editConfig(path, { "git.sign": "yes" })).toMatchObject({ key: "git.sign" });
    expect(await readFile(path, "utf8")).toBe("");
  });
});

describe("the team, as the team page writes it", () => {
  const hand = `# my settings
[harness]
default = "claude"

[seats]
old = { harness = "claude" }

[roles]
review = ["old"]

[limits]
dailyRuns = 300
`;
  const team = {
    seats: { planner: { harness: "claude", model: "opus", effort: "high" }, fast: { harness: "codex", dailyRuns: 40 } },
    roles: { review: { seats: ["fast", "planner"], balance: "spread" as const }, verify: { seats: ["planner"], balance: "order" as const } },
  };

  test("replaces the seats and the jobs, and keeps every other line", async () => {
    const path = await file(hand);
    const r = await editTeam(path, team);
    expect("config" in r && r.config.seats.fast).toEqual({ harness: "codex", dailyRuns: 40 });
    expect("config" in r && r.config.roles.review).toEqual({ seats: ["fast", "planner"], balance: "spread" });
    const text = await readFile(path, "utf8");
    expect(text).toContain("# my settings");
    expect(text).toContain('default = "claude"');
    expect(text).toContain("[limits]\ndailyRuns = 300");
    expect(text).not.toContain("old =");
    expect(text).toContain('planner = { harness = "claude", model = "opus", effort = "high" }');
    expect(text).toContain('review = { seats = ["fast", "planner"], balance = "spread" }');
  });

  test("an empty team removes both tables, and a file it can't edit is left alone", async () => {
    const path = await file(hand);
    expect(await editTeam(path, { seats: {}, roles: {} })).toHaveProperty("config");
    const text = await readFile(path, "utf8");
    expect(text).not.toContain("[seats]");
    expect(text).not.toContain("[roles]");
    expect(text).toContain("[limits]\ndailyRuns = 300");

    const weird = await file('seats = { a = "b" }\n');
    const before = await readFile(weird, "utf8");
    expect(await editTeam(weird, { seats: { a: { harness: "claude" } }, roles: {} })).toHaveProperty("error");
    expect(await readFile(weird, "utf8")).toBe(before);
  });
});
