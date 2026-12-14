import { describe, expect, test } from "bun:test";
import { addToast, timeoutFor, ToastStore, type Timer, type Toast } from "../src/data/toasts.ts";

/** Timers the test moves by hand. */
function fakeTimer() {
  let now = 0;
  let next = 1;
  const pending = new Map<number, { at: number; fn: () => void }>();
  const timer: Timer = {
    set: (fn, ms) => {
      const id = next++;
      pending.set(id, { at: now + ms, fn });
      return id;
    },
    clear: (id) => void pending.delete(id as number),
  };
  const advance = (ms: number) => {
    now += ms;
    for (const [id, p] of [...pending]) if (p.at <= now) (pending.delete(id), p.fn());
  };
  return { timer, advance, pending };
}

const toast = (id: number, extra: Partial<Toast> = {}): Toast => ({ id, tone: "ok", text: `t${id}`, timeout: 4000, ...extra });

describe("how long a toast stays", () => {
  test("errors stay until dismissed; a button gives more time", () => {
    expect(timeoutFor("bad", false)).toBeUndefined();
    expect(timeoutFor("bad", true)).toBeUndefined();
    expect(timeoutFor("ok", false)).toBe(4000);
    expect(timeoutFor("warn", false)).toBe(7000);
    expect(timeoutFor("ok", true)).toBe(10_000);
  });
});

describe("the queue", () => {
  test("adds at the end", () => {
    expect(addToast([toast(1)], toast(2), 4).map((x) => x.id)).toEqual([1, 2]);
  });
  test("past the limit, the oldest that would leave by itself goes first", () => {
    const sticky = toast(1, { tone: "bad", timeout: undefined });
    expect(addToast([sticky, toast(2), toast(3)], toast(4), 3).map((x) => x.id)).toEqual([1, 3, 4]);
  });
  test("when all would stay, the oldest goes", () => {
    const s = (id: number) => toast(id, { tone: "bad", timeout: undefined });
    expect(addToast([s(1), s(2)], s(3), 2).map((x) => x.id)).toEqual([2, 3]);
  });
  test("the same message again replaces the one on screen", () => {
    expect(addToast([toast(1, { text: "Saved" }), toast(2)], toast(3, { text: "Saved" }), 4).map((x) => x.id)).toEqual([2, 3]);
  });
  test("but not one with a button (each Undo is its own)", () => {
    const undo = { label: "Undo", run: () => {} };
    expect(addToast([toast(1, { text: "Posted", action: undo })], toast(2, { text: "Posted", action: undo }), 4).map((x) => x.id)).toEqual([1, 2]);
  });
});

describe("the store", () => {
  test("a success leaves by itself, an error stays", () => {
    const f = fakeTimer();
    const s = new ToastStore(f.timer);
    s.show("ok", "Saved");
    s.show("bad", "Couldn't save");
    expect(s.items().map((x) => x.text)).toEqual(["Saved", "Couldn't save"]);
    f.advance(4000);
    expect(s.items().map((x) => x.text)).toEqual(["Couldn't save"]);
    f.advance(60_000);
    expect(s.items()).toHaveLength(1);
  });

  test("dismiss removes it and its timer", () => {
    const f = fakeTimer();
    const s = new ToastStore(f.timer);
    const id = s.show("ok", "Saved");
    s.dismiss(id);
    expect(s.items()).toHaveLength(0);
    expect(f.pending.size).toBe(0);
  });

  test("held while hovered or focused, then given its whole time again", () => {
    const f = fakeTimer();
    const s = new ToastStore(f.timer);
    const id = s.show("ok", "Saved");
    f.advance(3000);
    s.pause(id);
    f.advance(10_000);
    expect(s.items()).toHaveLength(1);
    s.resume(id);
    f.advance(3999);
    expect(s.items()).toHaveLength(1);
    f.advance(1);
    expect(s.items()).toHaveLength(0);
  });

  test("its button runs once, and the toast goes", () => {
    const s = new ToastStore(fakeTimer().timer);
    let undone = 0;
    const id = s.show("ok", "Posted", { action: { label: "Undo", run: () => undone++ } });
    expect(s.items()[0]!.timeout).toBe(10_000);
    s.act(id);
    s.act(id);
    expect(undone).toBe(1);
    expect(s.items()).toHaveLength(0);
  });

  test("a time can be set, or none (stays until dismissed)", () => {
    const f = fakeTimer();
    const s = new ToastStore(f.timer);
    s.show("ok", "Quick", { timeout: 1000 });
    s.show("warn", "Stays", { timeout: null });
    f.advance(1000);
    expect(s.items().map((x) => x.text)).toEqual(["Stays"]);
  });

  test("a toast pushed out by the limit takes its timer with it", () => {
    const f = fakeTimer();
    const s = new ToastStore(f.timer, 2);
    s.show("ok", "a");
    s.show("ok", "b");
    s.show("ok", "c");
    expect(s.items().map((x) => x.text)).toEqual(["b", "c"]);
    expect(f.pending.size).toBe(2);
  });

  test("listeners hear each change, and the list is the same array until then", () => {
    const s = new ToastStore(fakeTimer().timer);
    let heard = 0;
    const off = s.subscribe(() => heard++);
    const before = s.items();
    expect(s.items()).toBe(before);
    const id = s.show("ok", "x");
    s.dismiss(id);
    off();
    s.show("ok", "y");
    expect(heard).toBe(2);
  });
});
