import { describe, expect, test } from "bun:test";
import { redactLog, redactSecrets } from "../src/index.ts";

const V = "abcdef123456";

describe("redactSecrets: names that end in a secret word", () => {
  const planted = [
    `GH_TOKEN=${V}`,
    `STRIPE_API_KEY=${V}`,
    `GET /x?access_token=${V}&state=1`,
    `{"access_token":"${V}"}`,
    `{"token": "${V}"}`,
    `{ "client_secret" : '${V}' }`,
    `AWS_SECRET_ACCESS_KEY=${V}`,
    `db.password: ${V}`,
    `export NPM_AUTH_TOKEN="${V}"`,
    `auth=${V}`,
    `x-auth: ${V}`,
    `{"password":"pa ss\\"${V}"}`,
  ];
  for (const text of planted) {
    test(text, () => {
      const out = redactSecrets(text);
      expect(out).not.toContain(V);
      expect(out).toContain("[REDACTED]");
    });
  }
});

describe("redactSecrets: headers", () => {
  const planted = [
    `Authorization: token ${V}0123456789abcdef`,
    `authorization: ${V}`,
    `curl -H 'Authorization: token ${V}' https://example.com`,
    `curl -H "Authorization: Negotiate ${V}" https://example.com`,
    `{"Authorization": "Custom ${V}"}`,
    `Proxy-Authorization: Basic ${V}${V}`,
    `Cookie: session=${V}; other=${V}`,
    `Set-Cookie: session=${V}; Path=/; HttpOnly`,
    `Authorization: Bearer ${V}${V}`,
  ];
  for (const text of planted) {
    test(text, () => expect(redactSecrets(text)).not.toContain(V));
  }

  test("a header hides its whole value, and the text around it stays", () => {
    expect(redactSecrets(`curl -H 'Authorization: token ${V}' https://example.com`)).toBe("curl -H 'Authorization: [REDACTED]' https://example.com");
  });
});

describe("redactSecrets: URLs", () => {
  test("user info without a colon, and passwords holding / or @", () => {
    for (const url of [`https://${V}token@github.com/org/repo`, `https://user:pa/ss${V}@host/x`, `https://user:pa@ss${V}@host/x`, `https://user:${V}@host/x`]) {
      const out = redactSecrets(`remote ${url} failed`);
      expect(out).not.toContain(V);
      expect(out).not.toContain("user:");
      expect(out).toMatch(/https:\/\/\[REDACTED\]@(host|github\.com)/);
    }
  });

  test("an @ in a path is not user info", () => {
    for (const url of ["https://registry.npmjs.org/@scope/pkg", "https://host:8080/@scope/pkg", "https://example.com/a?b=c@d"]) expect(redactSecrets(url)).toBe(url);
  });
});

describe("redactSecrets: key blocks", () => {
  test("a whole block, and one that never ends", () => {
    expect(redactSecrets(`a\n-----BEGIN RSA PRIVATE KEY-----\n${V}\n-----END RSA PRIVATE KEY-----\nb`)).toBe("a\n[REDACTED PRIVATE KEY]\nb");
    expect(redactSecrets(`a\n-----BEGIN PRIVATE KEY-----\n${V}\nmore`)).toBe("a\n[REDACTED PRIVATE KEY]");
  });
});

describe("redactLog", () => {
  test("a tail that starts inside a key block loses the body up to the END line", () => {
    const log = ["old line", "MIIEvAIBADANBgkqhkiG9w0BAQEFAASCBKYwggSiAgEAAoIBAQC7", "Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9Zz9", "abc/def+g==", "-----END OPENSSH PRIVATE KEY-----", "next"].join("\n");
    expect(redactLog(log)).toBe("old line\n[REDACTED PRIVATE KEY]\nnext");
  });

  test("a long line of base64 goes, a commit hash and normal lines stay", () => {
    const sha = "0123456789abcdef0123456789abcdef01234567";
    expect(redactLog(`${sha}\nsee the docs at https://example.com\n${"Qk9PTSBiYXNlNjQgbGluZQ".repeat(3)}`)).toBe(`${sha}\nsee the docs at https://example.com\n[REDACTED BASE64]`);
  });
});

describe("redactSecrets leaves normal prose alone", () => {
  for (const text of [
    "the token bucket algorithm limits requests",
    "password reset flow for new users",
    "set the authorization policy in the admin panel",
    "auth: not signed in",
    "auth failed for the cookie banner",
    "max_tokens: 100 and tokens used so far",
    "The secret to a good review is small changes",
    "See https://example.com/docs#token-bucket for the credential rotation guide",
    "git@github.com:org/repo.git",
  ]) {
    test(text, () => expect(redactSecrets(text)).toBe(text));
  }

  test("redacting twice changes nothing more", () => {
    const once = redactSecrets(`GH_TOKEN=${V} Authorization: token ${V}`);
    expect(redactSecrets(once)).toBe(once);
  });

  test("a very long word with no secret in it is cheap", () => {
    const t = performance.now();
    redactSecrets("a".repeat(500_000));
    redactSecrets("token ".repeat(100_000));
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
