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
}

export interface CommitIdentityInputs {
  /** What git finds in the worktree itself (its repository config, then the user's global config). */
  worktree: GitIdentity;
  /** What git finds in the repository's linked local clone; undefined when none is linked. */
  clone?: GitIdentity & GitSigning;
  /** The commit identity of the host account Crewreview is signed in as; undefined when it can't say. */
  host?: { name: string; email: string };
}

export type CommitIdentityChoice =
  /** Git already has an identity here: commit as it is, and change nothing. */
  | { kind: "worktree" }
  /** Commit with this identity, passed for the one command; `signing` carries the clone's settings. */
  | { kind: "override"; source: "clone" | "host"; identity: { name: string; email: string }; signing?: GitSigning }
  /** No identity anywhere: say so, instead of letting git fail. */
  | { kind: "none"; reason: "no-identity" };

function present(v: string | undefined): v is string {
  return v !== undefined && v.trim() !== "";
}

function complete<T extends GitIdentity>(i: T | undefined): i is T & { name: string; email: string } {
  return !!i && present(i.name) && present(i.email);
}

/**
 * Who a commit made in a worktree is by. The worktree's own identity always wins. Without one, the linked clone's
 * (with its signing settings), then the host account's. A half identity is never mixed with another: an
 * override is whole or it isn't used.
 */
export function chooseCommitIdentity(i: CommitIdentityInputs): CommitIdentityChoice {
  if (complete(i.worktree)) return { kind: "worktree" };
  if (complete(i.clone)) {
    const signing: GitSigning = {};
    if (present(i.clone.signingKey)) signing.signingKey = i.clone.signingKey.trim();
    if (present(i.clone.gpgSign)) signing.gpgSign = i.clone.gpgSign.trim();
    if (present(i.clone.gpgFormat)) signing.gpgFormat = i.clone.gpgFormat.trim();
    return { kind: "override", source: "clone", identity: { name: i.clone.name.trim(), email: i.clone.email.trim() }, ...(Object.keys(signing).length ? { signing } : {}) };
  }
  if (complete(i.host)) return { kind: "override", source: "host", identity: { name: i.host.name.trim(), email: i.host.email.trim() } };
  return { kind: "none", reason: "no-identity" };
}
