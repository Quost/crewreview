import { expect, test } from "bun:test";
import { inMirrorTurn } from "../src/mirror.ts";

test("git writes to one mirror take turns; other mirrors don't wait, and a failure doesn't block the next", async () => {
  const log: string[] = [];
  const step = (id: string, ms: number, fail = false) => async () => {
    log.push(`${id}+`);
    await new Promise((r) => setTimeout(r, ms));
    log.push(`${id}-`);
    if (fail) throw new Error(id);
    return id;
  };
  const a = inMirrorTurn("m1", step("a", 30, true));
  const b = inMirrorTurn("m1", step("b", 5));
  const c = inMirrorTurn("m2", step("c", 5));
  await expect(a).rejects.toThrow("a");
  expect(await b).toBe("b");
  expect(await c).toBe("c");
  expect(log.indexOf("b+")).toBeGreaterThan(log.indexOf("a-"));
  expect(log.indexOf("c+")).toBeLessThan(log.indexOf("a-"));
});
