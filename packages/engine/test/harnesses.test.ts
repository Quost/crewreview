import { describe, expect, test } from "bun:test";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Harness, SignIn } from "@crewreview/harness";
import { ConformanceStore, pickReviewer, pickWriter, signInOf } from "../src/index.ts";

/** An ACP-like harness that already passed its conformance test, with a login we control. */
function fake(id: string, login: SignIn | undefined): Harness {
  let asked = 0;
  return {
    id,
    name: id,
    kind: "acp",
    capabilities: { readOnly: "enforced", write: true, streaming: false, costReport: false, modelSelect: false },
    async detect() {
      return { installed: true, path: `/bin/${id}`, version: "1.0" };
    },
    async run() {
      throw new Error("not in this test");
    },
    ...(login
      ? {
          loginCommand: `${id} login`,
          async signIn() {
            asked++;
            (this as any).asked = asked;
            return login;
          },
        }
      : {}),
  };
}

async function proven(ids: string[]): Promise<ConformanceStore> {
  const store = ConformanceStore.in(await mkdtemp(join(tmpdir(), "crewreview-conf-")));
  for (const id of ids) await store.put({ harness: id, version: "1.0", at: new Date().toISOString(), structured: "pass", readOnly: "pass", writeScope: "pass", durationMs: 1 });
  return store;
}

describe("harness login", () => {
  test("a signed-out harness stops the pick with the command that fixes it", async () => {
    const store = await proven(["out", "in", "dunno", "silent"]);
    const registry = new Map<string, Harness>([
      ["out", fake("out", { state: "no" })],
      ["in", fake("in", { state: "yes", expiresAt: "2030-01-01T00:00:00Z" })],
      ["dunno", fake("dunno", { state: "unknown" })],
      ["silent", fake("silent", undefined)],
    ]);
    expect(await pickReviewer(registry, "out", store)).toEqual({ error: "signed-out", name: "out", command: "out login" });
    expect(await pickWriter(registry, "out", store)).toEqual({ error: "signed-out", name: "out", command: "out login" });
    // Signed in, can't tell, or no way to ask: the run goes ahead and its own error, if any, says why.
    for (const id of ["in", "dunno", "silent"]) expect((await pickReviewer(registry, id, store)) as Harness).toBe(registry.get(id)!);
  });

  test("the login is asked at most every few minutes", async () => {
    const h = fake("cached", { state: "yes" });
    await signInOf(h, 1_000);
    await signInOf(h, 2_000);
    expect((h as any).asked).toBe(1);
    await signInOf(h, 1_000 + 6 * 60_000);
    expect((h as any).asked).toBe(2);
  });

  test("limits: the budget stops new jobs, a paused harness hands over to the fallback", async () => {
    const store = await proven(["claude", "codex", "kiro"]);
    const registry = new Map<string, Harness>([
      ["claude", fake("claude", { state: "yes" })],
      ["codex", fake("codex", { state: "yes" })],
      ["kiro", fake("kiro", { state: "yes" })],
    ]);
    const until = Date.now() + 3_600_000;
    const paused = (ids: string[]) => (h: string) => (ids.includes(h) ? until : undefined);
    expect(await pickReviewer(registry, "claude", store, { budget: { used: 40, limit: 40 } })).toEqual({ error: "budget", limit: 40 });
    expect(((await pickReviewer(registry, "claude", store, { pausedUntil: paused(["claude"]), fallback: ["kiro", "codex"] })) as Harness).id).toBe("kiro");
    expect(((await pickReviewer(registry, "claude", store, { pausedUntil: paused(["claude", "kiro"]), fallback: ["kiro", "codex"] })) as Harness).id).toBe("codex");
    // "auto" falls back to the other installed harnesses on its own; a harness named explicitly needs a fallback list.
    expect(((await pickReviewer(registry, "auto", store, { pausedUntil: paused(["claude"]) })) as Harness).id).toBe("codex");
    expect(await pickReviewer(registry, "claude", store, { pausedUntil: paused(["claude"]) })).toEqual({ error: "paused", name: "claude", until });
    expect(await pickWriter(registry, "claude", store, { pausedUntil: paused(["claude", "codex", "kiro"]), fallback: ["codex", "kiro"] })).toEqual({ error: "paused", name: "claude", until });
  });
});


describe("an agent allowed to review without the proof", () => {
  const store = async (readOnly: "pass" | "fail" | undefined, writeScope: "pass" | "fail" = "fail") => {
    const s = ConformanceStore.in(await mkdtemp(join(tmpdir(), "crewreview-conf-")));
    if (readOnly) await s.put({ harness: "kilo", version: "1.0", at: new Date().toISOString(), structured: "pass", readOnly, writeScope, durationMs: 1 });
    return s;
  };
  const registry = () => new Map([["kilo", fake("kilo", undefined)]]);

  test("not proven yet: blocked, unless you allowed it by name", async () => {
    expect(await pickReviewer(registry(), "kilo", await store(undefined))).toEqual({ error: "needs-conformance", name: "kilo" });
    expect((await pickReviewer(registry(), "kilo", await store(undefined), { unproven: ["kilo"] })) as Harness).toHaveProperty("id", "kilo");
  });
  test("failed the proof: blocked, unless you allowed it by name", async () => {
    expect(await pickReviewer(registry(), "kilo", await store("fail"))).toEqual({ error: "not-read-only", name: "kilo" });
    expect((await pickReviewer(registry(), "kilo", await store("fail"), { unproven: ["kilo"] })) as Harness).toHaveProperty("id", "kilo");
  });
  test("allowing another agent doesn't let this one through", async () => {
    expect(await pickReviewer(registry(), "kilo", await store("fail"), { unproven: ["other"] })).toEqual({ error: "not-read-only", name: "kilo" });
  });
  test("it never writes: the attendant still needs the write proof", async () => {
    expect(await pickWriter(registry(), "kilo", await store("fail", "fail"), { unproven: ["kilo"] })).toEqual({ error: "write-escapes", name: "kilo" });
  });
  test("an agent with no read-only lock is never allowed", async () => {
    const open = { ...fake("kilo", undefined), capabilities: { readOnly: "none", write: true, streaming: false, costReport: false, modelSelect: false } } as unknown as Harness;
    expect(await pickReviewer(new Map([["kilo", open]]), "kilo", await store(undefined), { unproven: ["kilo"] })).toEqual({ error: "not-read-only", name: "kilo" });
  });
});
