/** A git name and email, either of which may be missing from a config. */
export interface GitIdentity {
  name?: string;
  email?: string;
}

/** What a linked clone says about signing, so a repository that signs its commits keeps doing so. */
export interface GitSigning {
  signingKey?: string;
  gpgSign?: string;
  gpgFormat?: string;
  /** `gpg.program`, `gpg.ssh.program` and `gpg.ssh.allowedSignersFile`: what a signature needs besides the key. */
  gpgProgram?: string;
  sshProgram?: string;
  allowedSigners?: string;
}

export interface CommitIdentityInputs {
  /**
   * `ready`: git itself can name an author and a committer in the worktree (`git var GIT_AUTHOR_IDENT` and
   * `GIT_COMMITTER_IDENT` both succeed), whatever supplies them: config, environment variables or its own detection.
   * `gpgSign`: the worktree's `commit.gpgsign`, kept to say when signing is given up.
   */
  worktree: { ready: boolean; gpgSign?: string };
  /** What git finds in the repository's linked local clone; undefined when none is linked. */
  clone?: GitIdentity & GitSigning;
  /** The commit identity of the host account Crewreview is signed in as; undefined when it can't say. */
  host?: { name: string; email: string };
  /** `[git]` in config.toml: an identity and signing of Crewreview's own, for a machine that has none. */
  config?: GitConfigInput;
}

/** `[git]` in config.toml. `sign: false` turns signing off even with a key; a key alone turns it on. */
export interface GitConfigInput extends GitIdentity {
  signingKey?: string;
  gpgFormat?: "openpgp" | "ssh" | "x509";
  sign?: boolean;
  /** The program that signs: `gpg.program`, or `gpg.ssh.program` when the format is ssh. */
  gpgProgram?: string;
}

export type CommitIdentityChoice =
  /** Git already has an identity here: commit as it is. `signing`: `[git]` asks for signatures that git itself won't make. */
  | { kind: "worktree"; signing?: GitSigning }
  /** Commit with this identity, passed for the one command; `signing` carries the clone's settings. */
  | { kind: "override"; source: "clone" | "config" | "host"; identity: { name: string; email: string }; signing?: GitSigning; unsigned?: true }
  /** No identity anywhere: say so, instead of letting git fail. */
  | { kind: "none"; reason: "no-identity" };

/** The signing settings `[git]` asks for, as git's own names; undefined when it asks for none. */
export function signingFromConfig(c: GitConfigInput | undefined): GitSigning | undefined {
  if (!c || c.sign === false) return undefined;
  const key = present(c.signingKey) ? c.signingKey.trim() : undefined;
  if (c.sign !== true && !key) return undefined;
  const out: GitSigning = { gpgSign: "true" };
  if (key) out.signingKey = key;
  if (c.gpgFormat) out.gpgFormat = c.gpgFormat;
  if (present(c.gpgProgram)) out[c.gpgFormat === "ssh" ? "sshProgram" : "gpgProgram"] = c.gpgProgram.trim();
  return out;
}

/** Whether a `commit.gpgsign` value turns signing on, the way git reads a boolean. */
export function wantsSigning(v: string | undefined): boolean {
  return v !== undefined && /^(true|yes|on|1)$/i.test(v.trim());
}

const SIGNING_KEYS = [
  ["signingKey", "signingKey"],
  ["gpgSign", "gpgSign"],
  ["gpgFormat", "gpgFormat"],
  ["gpgProgram", "gpgProgram"],
  ["sshProgram", "sshProgram"],
  ["allowedSigners", "allowedSigners"],
] as const;

function present(v: string | undefined): v is string {
  return v !== undefined && v.trim() !== "";
}

function complete<T extends GitIdentity>(i: T | undefined): i is T & { name: string; email: string } {
  return !!i && present(i.name) && present(i.email);
}

/**
 * Who a commit made in a worktree is by. The worktree's own identity (whatever git takes it from) always wins. Without one, the linked clone's
 * (with its signing settings), then the host account's. A half identity is never mixed with another: an
 * override is whole or it isn't used.
 */
export function chooseCommitIdentity(i: CommitIdentityInputs): CommitIdentityChoice {
  const configured = signingFromConfig(i.config);
  if (i.worktree.ready) {
    // Git signs by itself where it is set to; otherwise `[git]` may ask for it.
    return configured && !wantsSigning(i.worktree.gpgSign) ? { kind: "worktree", signing: configured } : { kind: "worktree" };
  }
  if (complete(i.clone)) {
    const signing: GitSigning = {};
    for (const [k] of SIGNING_KEYS) if (present(i.clone[k])) signing[k] = i.clone[k]!.trim();
    // A clone that says nothing about signing leaves it to `[git]`.
    const chosen = Object.keys(signing).length ? signing : configured;
    return { kind: "override", source: "clone", identity: { name: i.clone.name.trim(), email: i.clone.email.trim() }, ...(chosen ? { signing: chosen } : {}) };
  }
  if (complete(i.config)) {
    return { kind: "override", source: "config", identity: { name: i.config.name.trim(), email: i.config.email.trim() }, ...(configured ? { signing: configured } : {}) };
  }
  if (complete(i.host)) {
    // The host's account has no key here: its commits are unsigned, and a clone or worktree that wanted
    // signing is told so by `unsigned`.
    const wanted = wantsSigning(i.worktree.gpgSign) || wantsSigning(i.clone?.gpgSign);
    return { kind: "override", source: "host", identity: { name: i.host.name.trim(), email: i.host.email.trim() }, signing: configured ?? { gpgSign: "false" }, ...(wanted && !configured ? { unsigned: true as const } : {}) };
  }
  return { kind: "none", reason: "no-identity" };
}

/**
 * Whether commits made with this choice will be signed: the signing settings it carries, else what git does by itself
 * in the worktree (`commit.gpgsign`). A host account's identity carries `gpgSign: "false"`, so it never signs.
 */
export function commitsWillBeSigned(signing: GitSigning | undefined, worktreeGpgSign: string | undefined): boolean {
  if (signing?.gpgSign !== undefined) return wantsSigning(signing.gpgSign);
  if (present(signing?.signingKey)) return true;
  return wantsSigning(worktreeGpgSign);
}

export type SignatureGate =
  | { ok: true }
  /** The branch needs signed commits and these won't be: nothing is committed, nothing is pushed. */
  | { ok: false; reason: "unsigned-required" };

/** The one rule that keeps an unsigned commit from reaching a branch that refuses it. `required` unknown counts as no. */
export function signatureGate(i: { required: boolean | undefined; willSign: boolean }): SignatureGate {
  return i.required === true && !i.willSign ? { ok: false, reason: "unsigned-required" } : { ok: true };
}

/**
 * Whether a commit carries a signature, from git's `%G?` letter (`N`: none) or the commit's raw text (a `gpgsig`
 * header). A signature git can't check here (no key, expired) is still a signature: the host judges it.
 */
export function commitIsSigned(i: { status?: string; raw?: string }): boolean {
  if (i.status !== undefined && i.status.trim() !== "" && i.status.trim() !== "N") return true;
  if (i.raw === undefined) return false;
  const head = i.raw.split("\n\n", 1)[0] ?? "";
  return /^gpgsig(-sha256)? /m.test(head);
}
