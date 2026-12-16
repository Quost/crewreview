import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { parseConfig } from "../../../packages/engine/src/config.ts";
import { EDITABLE } from "../../../packages/engine/src/config-edit.ts";

// Nothing is hidden: every setting the config has is either on a dashboard screen or on this list, with the reason it
// is only in the file. A new setting that is neither fails the build, so it can't be added without a place to change it.
const FILE_ONLY: Record<string, string> = {
  "harness.acp": "each entry is a command line with its arguments and environment names, so it is edited as text in the file",
  "harness.custom": "each entry is a command line with its arguments and environment names, so it is edited as text in the file",
  "attend.autoMerge": "the default for all repositories; each repository has its own switch on the Repositories page",
};

// Settings that have no screen yet. The list can only shrink: a setting taken off it needs a place on a screen, and a
// setting added to it needs a review that says so. Each one is listed so it can't stay hidden by accident.
const NO_SCREEN_YET: readonly string[] = [
  "review.askUnconfirmed",
  "task.maxTurns",
  "task.maxReviewRounds",
  "task.branchPrefix",
  "updates.auto",
  "updates.channel",
  "attend.validateTimeout",
  "review.policy.requestChangesAt",
  "review.policy.approveBlockedAt",
  "review.policy.approveMaxChangedLines",
  "review.policy.requireVerifier",
  "review.policy.requireTrusted",
];

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => {
  const p = join(d, f);
  return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(p) ? [p] : [];
});
const src = walk(new URL("../src", import.meta.url).pathname).map((f) => readFileSync(f, "utf8")).join("\n");

const leaves = (o: Record<string, unknown>, prefix = ""): string[] =>
  Object.entries(o).flatMap(([k, v]) => (v && typeof v === "object" && !Array.isArray(v) ? leaves(v as Record<string, unknown>, `${prefix}${k}.`) : [`${prefix}${k}`]));

/** The ways a screen can name a setting: its whole path, its last word, or the camel-cased words after its group. */
function names(key: string): string[] {
  const parts = key.split(".");
  const rest = parts.slice(1).map((p, i) => (i === 0 ? p : p[0]!.toUpperCase() + p.slice(1))).join("");
  // A short word such as "auto" or "channel" matches too much code, so only the whole path counts for it.
  return [key, parts.at(-1)!, rest].filter((n, i) => i === 0 || n.length >= 7);
}
const onScreen = (key: string) => names(key).some((n) => src.includes(`"${n}"`));

test("every editable setting is on a screen", () => {
  const hidden = Object.keys(EDITABLE).filter((k) => !onScreen(k) && !(k in FILE_ONLY) && !NO_SCREEN_YET.includes(k));
  expect(hidden, `not on any screen, in FILE_ONLY with a reason or in NO_SCREEN_YET: ${hidden.join(", ")}`).toEqual([]);
});

test("every other setting in the config is on a screen or says why it is file only", () => {
  const rest = leaves(parseConfig({}) as unknown as Record<string, unknown>).filter((k) => !(k in EDITABLE));
  const hidden = rest.filter((k) => !(k in FILE_ONLY) && !NO_SCREEN_YET.includes(k) && !onScreen(k));
  expect(hidden, `new setting with no screen and no reason: ${hidden.join(", ")}`).toEqual([]);
});

test("the lists say why, and drop a setting once it has a screen", () => {
  for (const [key, why] of Object.entries(FILE_ONLY)) expect(why.length, key).toBeGreaterThan(20);
  for (const key of NO_SCREEN_YET) expect(onScreen(key), `${key} is on a screen now: take it off NO_SCREEN_YET`).toBe(false);
});
