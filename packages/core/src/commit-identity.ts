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
}

export type CommitIdentityChoice =
  /** Git already has an identity here: commit as it is, and change nothing. */
  | { kind: "worktree" }
  /** Commit with this identity, passed for the one command; `signing` carries the clone's settings. */
  | { kind: "override"; source: "clone" | "host"; identity: { name: string; email: string }; signing?: GitSigning; unsigned?: true }
  /** No identity anywhere: say so, instead of letting git fail. */
  | { kind: "none"; reason: "no-identity" };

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
  if (i.worktree.ready) return { kind: "worktree" };
  if (complete(i.clone)) {
    const signing: GitSigning = {};
    for (const [k] of SIGNING_KEYS) if (present(i.clone[k])) signing[k] = i.clone[k]!.trim();
    return { kind: "override", source: "clone", identity: { name: i.clone.name.trim(), email: i.clone.email.trim() }, ...(Object.keys(signing).length ? { signing } : {}) };
  }
  if (complete(i.host)) {
    // The host's account has no key here: its commits are unsigned, and a clone or worktree that wanted
    // signing is told so by `unsigned`.
    const wanted = wantsSigning(i.worktree.gpgSign) || wantsSigning(i.clone?.gpgSign);
    return { kind: "override", source: "host", identity: { name: i.host.name.trim(), email: i.host.email.trim() }, signing: { gpgSign: "false" }, ...(wanted ? { unsigned: true as const } : {}) };
  }
  return { kind: "none", reason: "no-identity" };
}
