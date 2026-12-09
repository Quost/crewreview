import { afterAll, describe, expect, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { repoRef } from "@crewreview/hosts";
import { reviewKnobs, editConfig, loadRepos, newRepoEntry, parseConfig, saveRepos, serializeRepos, dropEmptyLabelTables } from "../src/index.ts";

const dirs: string[] = [];
afterAll(async () => {
  for (const d of dirs) await rm(d, { recursive: true, force: true });
});
const tmp = async () => {
  const dir = await mkdtemp(join(tmpdir(), "crewreview-labels-"));
  dirs.push(dir);
  return dir;
};

describe("[review.labels] in config.toml", () => {
  test("defaults: crewreview style, no overrides, the crew does not ask to be a reviewer", () => {
    const c = parseConfig({});
    expect(c.review).toMatchObject({ severityStyle: "crewreview", labels: {}, requestSelf: "off" });
  });

  test("reads the custom style with severity and category entries", () => {
    const c = parseConfig({ review: { severityStyle: "custom", requestSelf: "on-start", labels: { severity: { blocker: { icon: "🛑", label: "Stop" } }, category: { security: { icon: "🔒" } } } } });
    expect(c.review.labels.severity?.blocker).toEqual({ icon: "🛑", label: "Stop" });
    expect(c.review.requestSelf).toBe("on-start");
  });

  test("refuses a link, a long icon and an unknown severity", () => {
    expect(() => parseConfig({ review: { labels: { severity: { blocker: { icon: "[x](http://a.b)" } } } } })).toThrow();
    expect(() => parseConfig({ review: { labels: { severity: { blocker: { icon: "123456789" } } } } })).toThrow();
    expect(() => parseConfig({ review: { labels: { severity: { urgent: { icon: "x" } } } } })).toThrow();
    expect(() => parseConfig({ review: { requestSelf: "always" } })).toThrow();
  });

  test("a repository's labels go over the global ones, and its style over the global style", () => {
    const c = parseConfig({ review: { severityStyle: "custom", labels: { severity: { blocker: { icon: "🛑", label: "Stop" } } } } });
    const repo = { ...newRepoEntry(repoRef("github", "github.com", "a/b"), { review: { labels: { severity: { blocker: { icon: "⛔" } } } } }), ref: repoRef("github", "github.com", "a/b") };
    const k = reviewKnobs(c, repo);
    expect(k.severityStyle).toBe("custom");
    expect(k.labels.severity?.blocker).toEqual({ icon: "⛔", label: "Stop" });
    expect(reviewKnobs(c).labels.severity?.blocker?.icon).toBe("🛑");
  });
});

describe("editing the labels from the dashboard", () => {
  test("one icon or name per line, an empty one goes back to the default, empty tables go away", async () => {
    const path = join(await tmp(), "config.toml");
    const r = await editConfig(path, {
      "review.severityStyle": "custom",
      "review.requestSelf": "on-queue",
      "review.labels.severity.blocker.icon": "🛑",
      "review.labels.severity.blocker.label": "Parar",
      "review.labels.category.security.icon": "🔒",
      "review.labels.category.my-lens.label": "Minha lente",
    });
    expect("config" in r && r.config.review.labels).toEqual({ severity: { blocker: { icon: "🛑", label: "Parar" } }, category: { security: { icon: "🔒" }, "my-lens": { label: "Minha lente" } } });
    expect("config" in r && r.config.review.requestSelf).toBe("on-queue");
    const back = await editConfig(path, { "review.labels.severity.blocker.icon": null, "review.labels.severity.blocker.label": null, "review.labels.category.my-lens.label": "" });
    expect("config" in back && back.config.review.labels).toEqual({ category: { security: { icon: "🔒" } } });
    const text = await readFile(path, "utf8");
    expect(text).not.toContain("[review.labels.severity.blocker]");
    expect(text).not.toContain("my-lens");
    expect(text).toContain("[review.labels.category.security]");
  });

  test("refuses what the schema refuses, and keys that are not labels", async () => {
    const path = join(await tmp(), "config.toml");
    await writeFile(path, "[review]\nsettle = \"1m\"\n");
    expect(await editConfig(path, { "review.labels.severity.blocker.icon": "[a](b)" })).toMatchObject({ error: expect.stringContaining("markdown"), key: "review.labels.severity.blocker.icon" });
    expect(await editConfig(path, { "review.labels.severity.blocker.icon": "a\nb" })).toMatchObject({ error: expect.stringContaining("newline") });
    expect(await editConfig(path, { "review.labels.severity.urgent.icon": "x" })).toMatchObject({ key: "review.labels.severity.urgent.icon" });
    expect(await editConfig(path, { "review.labels.category.bad id.icon": "x" })).toMatchObject({ error: expect.any(String) });
    expect(await editConfig(path, { "review.severityStyle": "neon" })).toMatchObject({ error: expect.stringContaining("one of") });
    expect(await readFile(path, "utf8")).toBe("[review]\nsettle = \"1m\"\n");
  });

  test("dropEmptyLabelTables leaves tables that hold a key", () => {
    const text = "[review]\nx = 1\n\n[review.labels.severity.nit]\n\n[review.labels.category.ui]\nicon = \"🎨\"\n";
    expect(dropEmptyLabelTables(text)).toBe("[review]\nx = 1\n\n[review.labels.category.ui]\nicon = \"🎨\"\n");
  });
});

describe("a repository's labels in repos.toml", () => {
  test("round-trip, with the request and re-review settings", async () => {
    const path = join(await tmp(), "repos.toml");
    const ref = repoRef("github", "github.com", "acme/shop");
    const e = newRepoEntry(ref, { review: { severityStyle: "custom", requestSelf: "on-start", labels: { severity: { nit: { icon: "·" } }, category: { "my-lens": { label: "Mine" } } } }, attend: { reReviewWho: "all" } });
    expect(serializeRepos([e])).toContain('labels = { severity = { nit = { icon = "·" } }, category = { my-lens = { label = "Mine" } } }');
    await saveRepos(path, [e]);
    const [back] = await loadRepos(path);
    expect(back!.review).toMatchObject({ severityStyle: "custom", requestSelf: "on-start", labels: { severity: { nit: { icon: "·" } }, category: { "my-lens": { label: "Mine" } } } });
    expect(back!.attend).toMatchObject({ reReview: true, reReviewWho: "all" });
  });

  test("an existing repos.toml without any of it still loads, and re-review stays as before", async () => {
    const path = join(await tmp(), "repos.toml");
    await writeFile(path, '[[repo]]\nid = "a-b"\nurl = "https://github.com/a/b"\n\n[repo.review]\nmode = "inbox"\n\n[repo.attend]\nmode = "off"\n');
    const [r] = await loadRepos(path);
    expect(r!.review.labels).toBeUndefined();
    expect(r!.review.requestSelf).toBeUndefined();
    expect(r!.attend).toMatchObject({ reReview: true, reReviewWho: "commented" });
  });
});
