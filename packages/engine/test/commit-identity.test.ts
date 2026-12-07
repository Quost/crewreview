import { describe, expect, test } from "bun:test";
import { createTranslator } from "@crewreview/i18n";
import { identityArgs } from "../src/commit-identity.ts";
import { runFailureText } from "../src/run-failure.ts";

describe("identity arguments for one git command", () => {
  test("name and email, then whatever signing the clone had", () => {
    expect(identityArgs({ identity: { name: "A B", email: "a@b.c" }, signing: { signingKey: "K1", gpgSign: "true", gpgFormat: "ssh" } })).toEqual([
      "-c", "user.name=A B", "-c", "user.email=a@b.c", "-c", "user.signingkey=K1", "-c", "commit.gpgsign=true", "-c", "gpg.format=ssh",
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

  test("other failures keep `kind: output`, which quota and sign-in checks read", () => {
    expect(runFailureText(createTranslator("en"), { failure: "quota", error: "usage limit reached", ...limits })).toBe("quota: usage limit reached");
    expect(runFailureText(createTranslator("de"), { failure: "auth", error: "please log in", ...limits })).toBe("auth: please log in");
  });
});
