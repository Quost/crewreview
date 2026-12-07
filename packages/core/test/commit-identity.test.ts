import { describe, expect, test } from "bun:test";
import { chooseCommitIdentity } from "../src/index.ts";

const me = { name: "Ana", email: "ana@example.com" };
const host = { name: "Host Ana", email: "1+ana@users.noreply.github.com" };

describe("which identity a commit gets", () => {
  test("the worktree's own identity wins and nothing is overridden", () => {
    expect(chooseCommitIdentity({ worktree: me, clone: { name: "Other", email: "o@x.io" }, host })).toEqual({ kind: "worktree" });
  });

  test("without one, the linked clone's, with its signing settings", () => {
    const r = chooseCommitIdentity({ worktree: {}, clone: { ...me, signingKey: " ABC123 ", gpgSign: "true", gpgFormat: "ssh" }, host });
    expect(r).toEqual({ kind: "override", source: "clone", identity: me, signing: { signingKey: "ABC123", gpgSign: "true", gpgFormat: "ssh" } });
  });

  test("a clone that doesn't sign adds no signing settings", () => {
    expect(chooseCommitIdentity({ worktree: {}, clone: me })).toEqual({ kind: "override", source: "clone", identity: me });
  });

  test("a clone with half an identity is skipped for the host's", () => {
    expect(chooseCommitIdentity({ worktree: {}, clone: { name: "Ana", signingKey: "K" }, host })).toEqual({ kind: "override", source: "host", identity: host });
  });

  test("a half identity in the worktree is replaced whole, never mixed", () => {
    const r = chooseCommitIdentity({ worktree: { name: "Only Name" }, host });
    expect(r).toEqual({ kind: "override", source: "host", identity: host });
  });

  test("blank values count as missing", () => {
    expect(chooseCommitIdentity({ worktree: { name: " ", email: "" }, clone: { name: "", email: "x@y.z" } })).toEqual({ kind: "none", reason: "no-identity" });
  });

  test("nothing anywhere: none, with the reason", () => {
    expect(chooseCommitIdentity({ worktree: {} })).toEqual({ kind: "none", reason: "no-identity" });
  });
});
