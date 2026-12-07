import { describe, expect, test } from "bun:test";
import { chooseCommitIdentity, wantsSigning } from "../src/index.ts";

const me = { name: "Ana", email: "ana@example.com" };
const ready = { ready: true };
const bare = { ready: false };
const host = { name: "Host Ana", email: "1+ana@users.noreply.github.com" };

describe("which identity a commit gets", () => {
  test("the worktree's own identity wins and nothing is overridden", () => {
    expect(chooseCommitIdentity({ worktree: ready, clone: { name: "Other", email: "o@x.io" }, host })).toEqual({ kind: "worktree" });
  });

  test("without one, the linked clone's, with its signing settings", () => {
    const r = chooseCommitIdentity({ worktree: bare, clone: { ...me, signingKey: " ABC123 ", gpgSign: "true", gpgFormat: "ssh" }, host });
    expect(r).toEqual({ kind: "override", source: "clone", identity: me, signing: { signingKey: "ABC123", gpgSign: "true", gpgFormat: "ssh" } });
  });

  test("the clone's signing programs and allowed signers travel with its key", () => {
    const r = chooseCommitIdentity({ worktree: bare, clone: { ...me, signingKey: "K", gpgSign: "true", gpgProgram: "/usr/bin/gpg2", sshProgram: "ssh-keygen", allowedSigners: "/h/allowed" } });
    expect(r).toMatchObject({ signing: { signingKey: "K", gpgSign: "true", gpgProgram: "/usr/bin/gpg2", sshProgram: "ssh-keygen", allowedSigners: "/h/allowed" } });
  });

  test("a clone that doesn't sign adds no signing settings", () => {
    expect(chooseCommitIdentity({ worktree: bare, clone: me })).toEqual({ kind: "override", source: "clone", identity: me });
  });

  test("a clone with half an identity is skipped for the host's", () => {
    expect(chooseCommitIdentity({ worktree: bare, clone: { name: "Ana", signingKey: "K" }, host })).toEqual({ kind: "override", source: "host", identity: host, signing: { gpgSign: "false" } });
  });

  test("a host identity is unsigned, and says so when the clone or worktree wanted signing", () => {
    expect(chooseCommitIdentity({ worktree: bare, clone: { gpgSign: "true" }, host })).toMatchObject({ source: "host", unsigned: true });
    expect(chooseCommitIdentity({ worktree: { ready: false, gpgSign: "yes" }, host })).toMatchObject({ source: "host", unsigned: true });
    expect(chooseCommitIdentity({ worktree: bare, clone: { gpgSign: "false" }, host })).not.toHaveProperty("unsigned");
  });

  test("a half identity in the worktree is replaced whole, never mixed", () => {
    const r = chooseCommitIdentity({ worktree: bare, host });
    expect(r).toEqual({ kind: "override", source: "host", identity: host, signing: { gpgSign: "false" } });
  });

  test("blank values count as missing", () => {
    expect(chooseCommitIdentity({ worktree: bare, clone: { name: "", email: "x@y.z" } })).toEqual({ kind: "none", reason: "no-identity" });
  });

  test("nothing anywhere: none, with the reason", () => {
    expect(chooseCommitIdentity({ worktree: bare })).toEqual({ kind: "none", reason: "no-identity" });
  });
});

describe("signing booleans", () => {
  test("git's spellings of true", () => {
    for (const v of ["true", "TRUE", "yes", "on", "1", " true "]) expect(wantsSigning(v)).toBe(true);
    for (const v of ["false", "no", "off", "0", "", undefined]) expect(wantsSigning(v)).toBe(false);
  });
});
