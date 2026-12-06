import { describe, expect, test } from "bun:test";
import { tmpdir } from "node:os";
import { DRAIN_MS, MAX_OUTPUT, runProcess } from "../src/process.ts";

const env = { ...process.env } as Record<string, string>;

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function gone(pid: number, ms = 5000): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (!alive(pid)) return true;
    await Bun.sleep(50);
  }
  return !alive(pid);
}

// Process groups and `sh` are POSIX; on Windows the tree is ended with taskkill /T.
describe.skipIf(process.platform === "win32")("runProcess and what the command starts", () => {
  test("a timeout stops the whole tree, not just the command", async () => {
    const started = Date.now();
    const r = await runProcess({ argv: ["sh", "-c", "sleep 100 & echo $!; wait"], cwd: tmpdir(), env, timeoutMs: 500 });
    expect(r.timedOut).toBe(true);
    expect(Date.now() - started).toBeLessThan(10_000);
    const child = Number(r.stdout.trim());
    expect(child).toBeGreaterThan(0);
    expect(await gone(child)).toBe(true);
  });

  test("a command that exits and leaves something holding its output doesn't hang the caller", async () => {
    const started = Date.now();
    const r = await runProcess({ argv: ["sh", "-c", "sleep 100 & echo $!"], cwd: tmpdir(), env, timeoutMs: 60_000 });
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
    expect(Date.now() - started).toBeLessThan(DRAIN_MS + 8000);
    const child = Number(r.stdout.trim());
    expect(child).toBeGreaterThan(0);
    expect(await gone(child)).toBe(true);
  });

  test("output past the cap keeps its end", async () => {
    const r = await runProcess({ argv: ["sh", "-c", `head -c ${MAX_OUTPUT + 1024 * 1024} /dev/zero | tr '\\000' a; echo; echo END`], cwd: tmpdir(), env, timeoutMs: 60_000 });
    expect(r.exitCode).toBe(0);
    expect(r.truncated).toBe(true);
    expect(r.stdout.length).toBeLessThanOrEqual(MAX_OUTPUT);
    expect(r.stdout.endsWith("END\n")).toBe(true);
  });
});

test("a short command's output comes back whole", async () => {
  const r = await runProcess({ argv: [process.execPath, "-e", "console.log('hello'); console.error('warn')"], cwd: tmpdir(), env, timeoutMs: 30_000 });
  expect(r.exitCode).toBe(0);
  expect(r.stdout.trim()).toBe("hello");
  expect(r.stderr.trim()).toBe("warn");
  expect(r.truncated).toBeUndefined();
});
