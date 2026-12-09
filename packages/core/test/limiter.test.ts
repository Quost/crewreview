import { describe, expect, test } from "bun:test";
import { Limiter } from "../src/index.ts";

const tick = () => new Promise((r) => setTimeout(r, 0));

describe("Limiter", () => {
  test("rejects a limit below 1", () => {
    expect(() => new Limiter(0)).toThrow();
    expect(() => new Limiter(1.5)).toThrow();
  });

  test("never lets more than the limit run at once", async () => {
    const l = new Limiter(3);
    let now = 0;
    let peak = 0;
    await Promise.all(
      Array.from({ length: 12 }, () =>
        l.run(async () => {
          peak = Math.max(peak, ++now);
          await tick();
          now--;
        }),
      ),
    );
    expect(peak).toBe(3);
    expect(l.active).toBe(0);
    expect(l.queued).toBe(0);
  });

  test("serves waiters first come, first served", async () => {
    const l = new Limiter(1);
    const order: number[] = [];
    const first = await l.acquire();
    const rest = [1, 2, 3].map((n) => l.acquire().then((release) => (order.push(n), release())));
    expect(l.queued).toBe(3);
    first();
    await Promise.all(rest);
    expect(order).toEqual([1, 2, 3]);
  });

  test("gives the slot back when the task throws", async () => {
    const l = new Limiter(1);
    await expect(l.run(async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(l.active).toBe(0);
    expect(await l.run(async () => "ok")).toBe("ok");
  });

  test("releasing twice frees one slot only", async () => {
    const l = new Limiter(1);
    const release = await l.acquire();
    release();
    release();
    const a = await l.acquire();
    let second = false;
    void l.acquire().then(() => (second = true));
    await tick();
    expect(second).toBe(false);
    a();
  });

  test("an aborted waiter leaves the line without taking a slot", async () => {
    const l = new Limiter(1);
    const held = await l.acquire();
    const ctl = new AbortController();
    const waiting = l.acquire(ctl.signal);
    const behind = l.acquire();
    ctl.abort(new Error("stop"));
    await expect(waiting).rejects.toThrow("stop");
    expect(l.queued).toBe(1);
    held();
    (await behind)();
    expect(l.active).toBe(0);
  });

  test("an already aborted signal rejects at once", async () => {
    const l = new Limiter(2);
    const ctl = new AbortController();
    ctl.abort();
    await expect(l.acquire(ctl.signal)).rejects.toBeDefined();
    expect(l.active).toBe(0);
  });
});
