import { describe, expect, test } from "bun:test";
import { INVALIDATES, prefixesFor, ResourceCache } from "../src/data/cache.ts";

/** A request the test answers by hand. */
function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((a, b) => ((resolve = a), (reject = b)));
  return { promise, resolve, reject };
}

const clock = () => {
  let now = 1000;
  return { now: () => now, advance: (ms: number) => (now += ms) };
};

describe("reading through the cache", () => {
  test("keeps the answer, and says when it arrived", async () => {
    const c = new ResourceCache(() => 5);
    expect(c.get("/api/inbox")).toEqual({ loading: false, version: 0, loaded: -1 });
    const p = c.fetch("/api/inbox", async () => ["r1"]);
    expect(c.get("/api/inbox").loading).toBe(true);
    await p;
    expect(c.get("/api/inbox")).toEqual({ data: ["r1"], error: undefined, at: 5, loading: false, version: 0, loaded: 0 });
  });

  test("two reads of the same key at once share one request", async () => {
    const c = new ResourceCache();
    let calls = 0;
    const d = deferred<number>();
    const a = c.fetch("/api/repos", () => (calls++, d.promise));
    const b = c.fetch("/api/repos", () => (calls++, d.promise));
    expect(a).toBe(b);
    d.resolve(3);
    await a;
    expect(calls).toBe(1);
    expect(c.get("/api/repos").data).toBe(3);
  });

  test("a failure keeps what was there, and the next answer clears it", async () => {
    const c = new ResourceCache();
    await c.fetch("/api/tasks", async () => ["t1"]);
    await c.fetch("/api/tasks", async () => {
      throw new Error("down");
    });
    expect(c.get("/api/tasks").data).toEqual(["t1"]);
    expect((c.get("/api/tasks").error as Error).message).toBe("down");
    await c.fetch("/api/tasks", async () => ["t2"]);
    expect(c.get("/api/tasks").error).toBeUndefined();
    expect(c.get("/api/tasks").data).toEqual(["t2"]);
  });

  test("the same entry object until something changes", async () => {
    const c = new ResourceCache();
    await c.fetch("/api/x", async () => 1);
    expect(c.get("/api/x")).toBe(c.get("/api/x"));
  });

  test("listeners hear about their key only", async () => {
    const c = new ResourceCache();
    const heard: string[] = [];
    const off = c.subscribe("/api/a", () => heard.push("a"));
    c.subscribe("/api/b", () => heard.push("b"));
    await c.fetch("/api/a", async () => 1);
    expect(heard).toEqual(["a", "a"]);
    off();
    await c.fetch("/api/a", async () => 2);
    expect(heard).toEqual(["a", "a"]);
    expect(c.watched("/api/a")).toBe(false);
    expect(c.watched("/api/b")).toBe(true);
  });
});

describe("when to read again", () => {
  test("never read, failed, too old, or invalidated", async () => {
    const t = clock();
    const c = new ResourceCache(t.now);
    expect(c.needsFetch("/api/inbox", 1000)).toBe(true);
    await c.fetch("/api/inbox", async () => []);
    expect(c.needsFetch("/api/inbox", 1000)).toBe(false);
    t.advance(1000);
    expect(c.needsFetch("/api/inbox", 1000)).toBe(true);
    await c.fetch("/api/inbox", async () => []);
    c.invalidate("/api/inbox");
    expect(c.needsFetch("/api/inbox", 1000)).toBe(true);
    await c.fetch("/api/inbox", async () => {
      throw new Error("x");
    });
    expect(c.needsFetch("/api/inbox", 60_000)).toBe(true);
  });

  test("a request on its way counts as fresh, unless it was invalidated after it left", async () => {
    const c = new ResourceCache();
    const d = deferred<number>();
    void c.fetch("/api/pulls", () => d.promise);
    expect(c.needsFetch("/api/pulls", 0)).toBe(false);
    c.invalidate("/api/pulls");
    expect(c.needsFetch("/api/pulls", 0)).toBe(true);
    d.resolve(1);
  });
});

describe("invalidation", () => {
  test("by prefix: a list and the items under it", async () => {
    const c = new ResourceCache();
    await c.fetch("/api/inbox", async () => []);
    await c.fetch("/api/inbox/r12", async () => ({}));
    await c.fetch("/api/repos", async () => []);
    expect(c.invalidate("/api/inbox").sort()).toEqual(["/api/inbox", "/api/inbox/r12"]);
    expect(c.get("/api/inbox").version).toBe(1);
    expect(c.get("/api/repos").version).toBe(0);
  });

  test("reaches a key that is on screen but not read yet", () => {
    const c = new ResourceCache();
    c.subscribe("/api/team", () => {});
    expect(c.invalidate("/api/team")).toEqual(["/api/team"]);
  });

  test("an answer an invalidation overtook is replaced, and only the newest is kept", async () => {
    const c = new ResourceCache();
    const old = deferred<string>();
    const fresh = deferred<string>();
    const first = c.fetch("/api/reviews", () => old.promise);
    c.invalidate("/api/reviews");
    const second = c.fetch("/api/reviews", () => fresh.promise);
    expect(second).not.toBe(first);
    fresh.resolve("new");
    await second;
    old.resolve("old");
    await first;
    expect(c.get("/api/reviews").data).toBe("new");
    expect(c.get("/api/reviews").loaded).toBe(1);
  });

  test("touch marks one key, not the ones under it", async () => {
    const c = new ResourceCache();
    await c.fetch("/api/inbox", async () => []);
    await c.fetch("/api/inbox/r1", async () => ({}));
    c.touch("/api/inbox");
    expect(c.get("/api/inbox").version).toBe(1);
    expect(c.get("/api/inbox/r1").version).toBe(0);
  });

  test("set puts an action's answer in place as fresh data", async () => {
    const c = new ResourceCache(() => 9);
    c.invalidate("/api/tasks/t1");
    c.set("/api/tasks/t1", { stage: "done" });
    expect(c.get("/api/tasks/t1")).toMatchObject({ data: { stage: "done" }, at: 9 });
    expect(c.needsFetch("/api/tasks/t1", 1000)).toBe(false);
  });

  test("clear forgets everything and tells the listeners", async () => {
    const c = new ResourceCache();
    let heard = 0;
    c.subscribe("/api/a", () => heard++);
    await c.fetch("/api/a", async () => 1);
    heard = 0;
    c.clear();
    expect(heard).toBe(1);
    expect(c.get("/api/a").data).toBeUndefined();
    // Its version moves on, so whoever shows it reads it again.
    expect(c.get("/api/a").version).toBe(1);
    expect(c.needsFetch("/api/a", 60_000)).toBe(true);
  });
});

describe("what the daemon's events make out of date", () => {
  test("each kind of change names the lists it moves", () => {
    expect(prefixesFor("inbox")).toEqual(["/api/inbox"]);
    expect(prefixesFor("repos")).toContain("/api/pulls");
    expect(prefixesFor("settings")).toContain("/api/reviews");
    expect(prefixesFor("harnesses")).toContain("/api/team");
    expect(prefixesFor("history")).toContain("/api/stats");
  });
  test("every kind the daemon sends is known", () => {
    expect(Object.keys(INVALIDATES).sort()).toEqual(["harnesses", "history", "inbox", "lenses", "pulls", "repos", "reviews", "settings", "tasks"]);
  });
  test("an unknown kind (a newer daemon) reads everything again", () => {
    expect(prefixesFor("something-new")).toEqual(["/api/"]);
  });
});
