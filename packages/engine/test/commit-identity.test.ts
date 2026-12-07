import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createTranslator } from "@crewreview/i18n";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { git } from "../src/git.ts";
import { gitCanCommit, identityArgs, NoCommitIdentityError, resolveCommitIdentity } from "../src/commit-identity.ts";
import { runFailureText } from "../src/run-failure.ts";

describe("identity arguments for one git command", () => {
  test("name and email, then whatever signing the clone had", () => {
    expect(identityArgs({ identity: { name: "A B", email: "a@b.c" }, signing: { signingKey: "K1", gpgSign: "true", gpgFormat: "ssh" } })).toEqual([
      "-c", "user.name=A B", "-c", "user.email=a@b.c", "-c", "user.signingkey=K1", "-c", "commit.gpgsign=true", "-c", "gpg.format=ssh",
    ]);
  });

  test("the clone's signing programs and allowed signers are passed too", () => {
    expect(identityArgs({ signing: { gpgProgram: "/usr/bin/gpg2", sshProgram: "ssh-keygen", allowedSigners: "/h/allowed" } })).toEqual([
      "-c", "gpg.program=/usr/bin/gpg2", "-c", "gpg.ssh.program=ssh-keygen", "-c", "gpg.ssh.allowedSignersFile=/h/allowed",
    ]);
  });

  test("nothing to override gives no arguments", () => {
    expect(identityArgs({})).toEqual([]);
  });
});

describe("the line a failed run is reported with", () => {
  const limits = { timeoutMs: 30 * 60_000, stallMs: 25 * 60_000 };
  const out = '[observability] upload failed { error: "getaddrinfo ENOTFOUND x" }';

  test("a stall says so in every language, then the output", () => {
    const heads = { en: "stalled: no new output for 25 min", "pt-BR": "travou: sem saída nova há 25 min", es: "bloqueado: sin salida nueva desde hace 25 min", de: "hängt: keine neue Ausgabe seit 25 Min.", "zh-CN": "已停滞：25 分钟没有新的输出" } as const;
    for (const [locale, head] of Object.entries(heads)) {
      expect(runFailureText(createTranslator(locale as keyof typeof heads), { failure: "stalled", error: out, ...limits })).toBe(`${head}\n${out}`);
    }
  });

  test("a timeout names its own limit", () => {
    expect(runFailureText(createTranslator("en"), { failure: "timeout", error: "", ...limits })).toBe("timed out after 30 min");
  });

  test("a limit is whole minutes, and seconds under a minute", () => {
    const t = createTranslator("en");
    expect(runFailureText(t, { failure: "stalled", error: "", stallMs: 90_000 })).toBe("stalled: no new output for 2 min");
    expect(runFailureText(t, { failure: "stalled", error: "", stallMs: 45_000 })).toBe("stalled: no new output for 45 s");
  });

  test("other failures keep `kind: output`, which quota and sign-in checks read", () => {
    expect(runFailureText(createTranslator("en"), { failure: "quota", error: "usage limit reached", ...limits })).toBe("quota: usage limit reached");
    expect(runFailureText(createTranslator("de"), { failure: "auth", error: "please log in", ...limits })).toBe("auth: please log in");
  });
});

describe("whether git can commit here", () => {
  const KEYS = ["GIT_CONFIG_GLOBAL", "GIT_CONFIG_NOSYSTEM", "HOME", "XDG_CONFIG_HOME", "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"];
  const saved: Record<string, string | undefined> = {};
  let dir: string;
  const t = createTranslator("en");

  beforeAll(async () => {
    for (const k of KEYS) saved[k] = process.env[k];
    dir = await mkdtemp(join(tmpdir(), "crewreview-ident-"));
    process.env.GIT_CONFIG_GLOBAL = "/dev/null";
    process.env.GIT_CONFIG_NOSYSTEM = "1";
    process.env.HOME = dir;
    process.env.XDG_CONFIG_HOME = dir;
    for (const k of KEYS.slice(4)) delete process.env[k];
    await git(["init", "-q", "-b", "main", dir], dir);
    await git(["config", "user.useConfigOnly", "true"], dir);
  });
  afterAll(async () => {
    for (const k of KEYS) saved[k] === undefined ? delete process.env[k] : (process.env[k] = saved[k]);
    await rm(dir, { recursive: true, force: true });
  });

  test("with nothing set, it can't, and the host's identity is asked for", async () => {
    expect(await gitCanCommit(dir)).toBe(false);
    let asked = 0;
    const r = await resolveCommitIdentity(dir, { host: { commitIdentity: async () => (asked++, { name: "H", email: "1+h@users.noreply.github.com" }) }, t });
    expect(asked).toBe(1);
    expect(r.identity).toEqual({ name: "H", email: "1+h@users.noreply.github.com" });
  });

  test("an identity that only the environment gives counts: nothing is overridden and the host isn't asked", async () => {
    Object.assign(process.env, { GIT_AUTHOR_NAME: "Env", GIT_AUTHOR_EMAIL: "env@example.com", GIT_COMMITTER_NAME: "Env", GIT_COMMITTER_EMAIL: "env@example.com" });
    try {
      expect(await gitCanCommit(dir)).toBe(true);
      const r = await resolveCommitIdentity(dir, { host: { commitIdentity: async () => Promise.reject(new Error("must not be asked")) }, t });
      expect(r).toEqual({});
    } finally {
      for (const k of KEYS.slice(4)) delete process.env[k];
    }
  });

  test("author without committer isn't enough", async () => {
    Object.assign(process.env, { GIT_AUTHOR_NAME: "Env", GIT_AUTHOR_EMAIL: "env@example.com" });
    try {
      expect(await gitCanCommit(dir)).toBe(false);
    } finally {
      for (const k of KEYS.slice(4)) delete process.env[k];
    }
  });

  test("a host error stays in the message as a detail line", async () => {
    const err = await resolveCommitIdentity(dir, { host: { commitIdentity: async () => Promise.reject(new Error("401 Bad credentials\nsecond line")) }, t }).catch((e) => e);
    expect(err).toBeInstanceOf(NoCommitIdentityError);
    const lines = (err as Error).message.split("\n");
    expect(lines[0]).toContain("git config --global user.email");
    expect(lines.at(-1)).toBe("The host account's identity could not be read: 401 Bad credentials");
  });

  test("an identity taken from the host is unsigned, and says so when the clone wanted signing", async () => {
    const clone = await mkdtemp(join(tmpdir(), "crewreview-clone-"));
    try {
      await git(["init", "-q", clone], clone);
      await git(["config", "commit.gpgsign", "true"], clone);
      const r = await resolveCommitIdentity(dir, { clone, host: { commitIdentity: async () => ({ name: "H", email: "h@x.io" }) }, t });
      expect(r.signing).toEqual({ gpgSign: "false" });
      expect(r.note).toContain("unsigned");
    } finally {
      await rm(clone, { recursive: true, force: true });
    }
  });
});
