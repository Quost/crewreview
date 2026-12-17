import { describe, expect, test } from "bun:test";
import { redactConfig } from "@crewreview/core";
import { ConfigSchema, RepoEntrySchema } from "../src/index.ts";
import { plant, stringLeaves } from "./schema-walk.helper.ts";

/**
 * Every free-form string the configuration can hold, by path. A string is either hidden by `redactConfig` or listed here
 * as something that is safe to show: a name, an id, a model, a path, a duration. A new field fails this test until
 * someone decides which it is.
 */
const SHOWN = new Set([
  // names of environment variables, never their values
  "harness.acp[].authEnv[]", "harness.acp[].envPassthrough[]", "harness.custom[].authEnv[]", "harness.custom[].envPassthrough[]",
  "harness.claude.envPassthrough[]", "harness.codex.envPassthrough[]", "harness.kilo-gateway.envPassthrough[]", "harness.kiro.envPassthrough[]",
  // ids, display names, models, efforts and seat or harness references
  "harness.acp[].id", "harness.acp[].name", "harness.custom[].id", "harness.custom[].name", "harness.default", "harness.fallback[]", "harness.unproven[]", "harness.verifier",
  "harness.claude.effort", "harness.claude.model", "harness.codex.effort", "harness.codex.model", "harness.kilo-gateway.effort", "harness.kilo-gateway.model", "harness.kiro.effort", "harness.kiro.model",
  "roles.attend.seats[]", "roles.attend[]", "roles.build.seats[]", "roles.build[]", "roles.plan.seats[]", "roles.plan[]", "roles.review.seats[]", "roles.review[]", "roles.verify.seats[]", "roles.verify[]",
  "seats.*.effort", "seats.*.harness", "seats.*.model",
  // paths of programs and folders (the home folder is hidden by the report), durations, hours, prefixes, languages
  "git.gpgProgram", "harness.claude.executable", "harness.codex.executable", "harness.kilo-gateway.executable", "harness.kiro.executable", "clone",
  "attend.quiet", "attend.stackPatience", "attend.validateTimeout", "limits.agentTimeout", "limits.fullTimeout", "limits.stallTimeout", "review.ciMaxWait", "review.settle",
  "schedule.interval", "schedule.offHoursInterval", "schedule.peakHours", "task.branchPrefix",
  "language", "review.commentLanguage", "attend.commentLanguage",
  // icons and names shown on comments (review.labels), global and per repository
  "review.labels.severity.*.icon", "review.labels.severity.*.label", "review.labels.category.*.icon", "review.labels.category.*.label",
  // a linked repository's own settings
  "id", "url", "include[]", "exclude[]", "attend.harness", "review.harness", "review.verifier", "review.account", "review.lenses[]", "review.baseBranches[]", "review.guidelines[]", "attend.skipLabels[]", "review.skipLabels[]", "review.askLabel", "attend.trustedBots[]", "attend.regenerate[].paths[]",
]);

/** Settings that hold a command: the program is shown, so the secret goes after it. */
const COMMANDS: Record<string, "argv" | "line"> = {
  "harness.acp[].command[]": "argv",
  "harness.custom[].read[]": "argv",
  "harness.custom[].write[]": "argv",
  "attend.validate[]": "line",
  "attend.regenerate[].run": "line",
};

const PLANTED = "PLANTED-VALUE-7f3a";

function leak(path: string): boolean {
  const kind = COMMANDS[path];
  const config = plant(path, kind === "argv" ? PLANTED : kind === "line" ? `prog ${PLANTED}` : PLANTED);
  const withProgram = kind === "argv" ? JSON.parse(JSON.stringify(config).replace(`["${PLANTED}"]`, `["prog","${PLANTED}"]`)) : config;
  return JSON.stringify(redactConfig(withProgram, [])).includes(PLANTED);
}

describe("redactConfig walks the whole configuration schema", () => {
  const paths = new Map<string, string>();
  for (const p of stringLeaves(ConfigSchema as never)) paths.set(p, "config");
  for (const p of stringLeaves(RepoEntrySchema as never)) paths.set(p, "repo");

  test("the walk finds the fields it should", () => {
    expect(paths.size).toBeGreaterThan(60);
    expect(paths.has("harness.acp[].command[]")).toBe(true);
    expect(paths.has("attend.validate[]")).toBe(true);
    expect(paths.has("attend.regenerate[].run")).toBe(true);
  });

  test("every string leaf is hidden, or listed as safe to show", () => {
    const unexplained = [...paths.keys()].filter((p) => leak(p) && !SHOWN.has(p));
    expect(unexplained).toEqual([]);
  });

  test("a command's arguments are hidden", () => {
    for (const p of Object.keys(COMMANDS)) expect(leak(p)).toBe(false);
  });

  test("the allowlist has no stale entries", () => {
    expect([...SHOWN].filter((p) => !paths.has(p))).toEqual([]);
  });

  test("a planted secret is gone even when the key above it looks secret", () => {
    for (const p of paths.keys()) {
      const wrapped = { credentials: plant(p, PLANTED), tokens: [plant(p, PLANTED)] };
      expect(JSON.stringify(redactConfig(wrapped))).not.toContain(PLANTED);
    }
  });
});
