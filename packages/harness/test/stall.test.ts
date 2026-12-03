import { describe, expect, test } from "bun:test";
import { newLines, stallWatch } from "../src/stall.ts";
import { lastLines } from "../src/failure.ts";

function clock(start = 1_000_000) {
  let t = start;
  return { now: () => t, advance: (ms: number) => (t += ms) };
}

describe("stall watch", () => {
  test("silence longer than the limit is a stall; activity resets it", () => {
    const c = clock();
    const w = stallWatch(60_000, 5_000, c.now);
    for (let i = 0; i < 11; i++) expect((c.advance(5_000), w.check())).toBe(false);
    w.activity();
    for (let i = 0; i < 12; i++) expect((c.advance(5_000), w.check())).toBe(false);
    c.advance(5_000);
    expect(w.check()).toBe(true);
  });

  test("time the computer slept doesn't count as the agent's silence", () => {
    const c = clock();
    const w = stallWatch(8 * 60_000, 5_000, c.now);
    c.advance(5_000);
    expect(w.check()).toBe(false);
    // Nine minutes asleep: the next tick comes that late.
    c.advance(9 * 60_000);
    expect(w.check()).toBe(false);
    // Awake again, the limit counts from before the sleep plus one tick.
    for (let i = 0; i < 94; i++) expect((c.advance(5_000), w.check())).toBe(false);
    c.advance(5_000);
    expect(w.check()).toBe(true);
  });

  test("a tick a little late under load is still counted", () => {
    const c = clock();
    const w = stallWatch(20_000, 5_000, c.now);
    c.advance(12_000);
    expect(w.check()).toBe(false);
    c.advance(12_000);
    expect(w.check()).toBe(true);
  });
});

describe("noise on stderr", () => {
  const noise = '[observability] Observability upload failed; the payload was persisted offline { error: "getaddrinfo ENOTFOUND" }\n';
  test("the same warning again isn't progress, a new line is", () => {
    const fresh = newLines();
    expect(fresh(noise)).toBe(true);
    expect(fresh(noise)).toBe(false);
    expect(fresh(noise.replace("upload", "upload") + "")).toBe(false);
    expect(fresh("retry 2 of 5\n")).toBe(true);
    expect(fresh("retry 3 of 5\n")).toBe(false);
    expect(fresh("editing lib/a.ex\n")).toBe(true);
  });
  test("a line split across chunks counts once it ends", () => {
    const fresh = newLines();
    expect(fresh("half a ")).toBe(false);
    expect(fresh("line\n")).toBe(true);
  });
  test("the error keeps the cause, not the repeated noise", () => {
    const out = `${noise.repeat(20)}Error: context window exceeded\n${noise.repeat(5)}`;
    expect(lastLines(out).split("\n")).toEqual(["Error: context window exceeded", noise.trim()]);
  });
});
