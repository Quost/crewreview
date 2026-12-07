import { existsSync } from "node:fs";
import { chooseCommitIdentity, type GitIdentity, type GitSigning } from "@crewreview/core";
import type { CommitIdentity } from "@crewreview/hosts";
import type { Translator } from "@crewreview/i18n";
import { git } from "./git.ts";

/** Who the commits of one job are by, as arguments for the commit and the merge that come before it. */
export interface ResolvedIdentity {
  identity?: CommitIdentity;
  signing?: GitSigning;
}

/** Nobody to commit as, and the message says how to fix it. It is not the pull request's fault, nor the agent's. */
export class NoCommitIdentityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NoCommitIdentityError";
  }
}

async function readConfig(dir: string, key: string): Promise<string | undefined> {
  const r = await git(["config", "--get", key], dir);
  const v = r.code === 0 ? r.stdout.trim() : "";
  return v === "" ? undefined : v;
}

/** The name and email git would commit with in `dir`, from its repository config and then the user's. */
export async function readGitIdentity(dir: string): Promise<GitIdentity> {
  return { name: await readConfig(dir, "user.name"), email: await readConfig(dir, "user.email") };
}

async function readClone(clone: string | undefined): Promise<(GitIdentity & GitSigning) | undefined> {
  if (!clone || !existsSync(clone)) return undefined;
  return {
    ...(await readGitIdentity(clone)),
    signingKey: await readConfig(clone, "user.signingkey"),
    gpgSign: await readConfig(clone, "commit.gpgsign"),
    gpgFormat: await readConfig(clone, "gpg.format"),
  };
}

export interface IdentityOptions {
  /** The repository's linked local clone, when there is one. */
  clone?: string;
  /** Asked only when the worktree and the clone have none. */
  host?: { commitIdentity?(): Promise<CommitIdentity | undefined> };
  /** An identity that was asked for outright: used as it is, nothing is looked up. */
  explicit?: CommitIdentity;
  t: Translator;
}

/**
 * Settle who commits in `dir` before any agent runs. Git's own identity there when it has one; otherwise the
 * linked clone's, then the host account's. Nothing is written to anyone's git config: the answer travels as
 * `-c` arguments for one command. Throws `NoCommitIdentityError`, with the fix spelled out, when there is none.
 */
export async function resolveCommitIdentity(dir: string, o: IdentityOptions): Promise<ResolvedIdentity> {
  if (o.explicit) return { identity: o.explicit };
  const worktree = await readGitIdentity(dir);
  const clone = await readClone(o.clone);
  let choice = chooseCommitIdentity({ worktree, clone });
  if (choice.kind === "none") {
    const host = await o.host?.commitIdentity?.().catch(() => undefined);
    choice = chooseCommitIdentity({ worktree, clone, host });
  }
  if (choice.kind === "worktree") return {};
  if (choice.kind === "override") return { identity: choice.identity, ...(choice.signing ? { signing: choice.signing } : {}) };
  // The first line is what the activity shows, so it carries the fix; the rest says where else to set it.
  throw new NoCommitIdentityError([o.t.t("commit.noIdentity"), o.clone ? o.t.t("commit.noIdentityClone", { clone: o.clone }) : o.t.t("commit.noIdentityNote")].join("\n"));
}

/** `-c` arguments that make one git command run as the resolved identity. */
export function identityArgs(r: ResolvedIdentity): string[] {
  const out: string[] = [];
  if (r.identity) out.push("-c", `user.name=${r.identity.name}`, "-c", `user.email=${r.identity.email}`);
  if (r.signing?.signingKey) out.push("-c", `user.signingkey=${r.signing.signingKey}`);
  if (r.signing?.gpgSign) out.push("-c", `commit.gpgsign=${r.signing.gpgSign}`);
  if (r.signing?.gpgFormat) out.push("-c", `gpg.format=${r.signing.gpgFormat}`);
  return out;
}
