import { describe, expect, test } from "bun:test";
import { chooseCommitIdentity, commitIsSigned, commitsWillBeSigned, signatureGate, signingFromConfig, wantsSigning } from "../src/index.ts";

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

describe("the [git] table in config.toml", () => {
  const cfg = { ...me, signingKey: "~/.ssh/id.pub", gpgFormat: "ssh" as const };

  test("a key alone turns signing on; sign=false turns it off; sign=true needs no key", () => {
    expect(signingFromConfig(cfg)).toEqual({ gpgSign: "true", signingKey: "~/.ssh/id.pub", gpgFormat: "ssh" });
    expect(signingFromConfig({ ...cfg, sign: false })).toBeUndefined();
    expect(signingFromConfig({ sign: true })).toEqual({ gpgSign: "true" });
    expect(signingFromConfig(me)).toBeUndefined();
    expect(signingFromConfig(undefined)).toBeUndefined();
  });

  test("the signing program is gpg.ssh.program for ssh and gpg.program otherwise", () => {
    expect(signingFromConfig({ ...cfg, gpgProgram: "/bin/ssh-keygen" })).toMatchObject({ sshProgram: "/bin/ssh-keygen" });
    expect(signingFromConfig({ sign: true, gpgFormat: "openpgp", gpgProgram: "/bin/gpg2" })).toMatchObject({ gpgProgram: "/bin/gpg2" });
  });

  test("order: worktree, then clone, then [git], then the host account", () => {
    expect(chooseCommitIdentity({ worktree: ready, config: cfg, host })).toEqual({ kind: "worktree", signing: signingFromConfig(cfg) });
    expect(chooseCommitIdentity({ worktree: { ready: true, gpgSign: "true" }, config: cfg })).toEqual({ kind: "worktree" });
    expect(chooseCommitIdentity({ worktree: bare, clone: { name: "C", email: "c@x.io" }, config: cfg, host })).toMatchObject({ source: "clone", identity: { name: "C", email: "c@x.io" }, signing: signingFromConfig(cfg) });
    expect(chooseCommitIdentity({ worktree: bare, clone: { name: "C", email: "c@x.io", signingKey: "K" }, config: cfg })).toMatchObject({ source: "clone", signing: { signingKey: "K" } });
    expect(chooseCommitIdentity({ worktree: bare, config: cfg, host })).toEqual({ kind: "override", source: "config", identity: me, signing: signingFromConfig(cfg) });
    expect(chooseCommitIdentity({ worktree: bare, config: me, host })).toEqual({ kind: "override", source: "config", identity: me });
    expect(chooseCommitIdentity({ worktree: bare, config: { signingKey: "K" }, host })).toMatchObject({ source: "host", identity: host, signing: { signingKey: "K", gpgSign: "true" } });
  });
});

describe("keeping unsigned commits off branches that refuse them", () => {
  test("the gate refuses only when signatures are required and the commit won't be signed", () => {
    expect(signatureGate({ required: true, willSign: false })).toEqual({ ok: false, reason: "unsigned-required" });
    expect(signatureGate({ required: true, willSign: true })).toEqual({ ok: true });
    expect(signatureGate({ required: false, willSign: false })).toEqual({ ok: true });
    expect(signatureGate({ required: undefined, willSign: false })).toEqual({ ok: true });
  });

  test("a commit will be signed when the settings or git's own config say so; the host identity never is", () => {
    expect(commitsWillBeSigned({ gpgSign: "true", signingKey: "K" }, undefined)).toBe(true);
    expect(commitsWillBeSigned({ gpgSign: "false" }, "true")).toBe(false);
    expect(commitsWillBeSigned({ signingKey: "K" }, undefined)).toBe(true);
    expect(commitsWillBeSigned(undefined, "yes")).toBe(true);
    expect(commitsWillBeSigned(undefined, undefined)).toBe(false);
  });

  test("a commit is signed by git's letter or by its gpgsig header", () => {
    expect(commitIsSigned({ status: "N" })).toBe(false);
    expect(commitIsSigned({ status: "" })).toBe(false);
    expect(commitIsSigned({ status: "G" })).toBe(true);
    expect(commitIsSigned({ status: "E" })).toBe(true);
    expect(commitIsSigned({ raw: "tree a\nauthor x\ngpgsig -----BEGIN SSH SIGNATURE-----\n abc\n -----END SSH SIGNATURE-----\n\nmessage" })).toBe(true);
    expect(commitIsSigned({ raw: "tree a\nauthor x\n\nsays gpgsig in the body\ngpgsig x" })).toBe(false);
  });
});
