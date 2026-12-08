import { existsSync } from "node:fs";
import { chooseCommitIdentity, commitIsSigned, commitsWillBeSigned, signingFromConfig, type GitConfigInput, type GitIdentity, type GitSigning } from "@crewreview/core";
import type { CommitIdentity } from "@crewreview/hosts";
import type { Translator } from "@crewreview/i18n";
import { git } from "./git.ts";

/** Who the commits of one job are by, as arguments for the commit and the merge that come before it. */
export interface ResolvedIdentity {
  identity?: CommitIdentity;
  signing?: GitSigning;
  /** Whether a commit made with this will carry a signature (git's own settings in the worktree count). */
  signs?: boolean;
  /** Said to the person when the identity costs something: the clone wanted signed commits and these are not. */
  note?: string;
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

/**
 * Whether a commit made in `dir` would get an author and a committer: git's own answer, from its config, the
 * GIT_AUTHOR_* and GIT_COMMITTER_* variables, EMAIL and what it detects by itself. It runs with the environment the
 * commit will run with, so a user whose commits already work is never given another identity.
 */
/**
 * Whether git in `dir` has an identity to commit with. `strict`: only one it was given (config or the environment),
 * not one it guesses from the account and the machine's name, such as `runner@host.local`.
 */
export async function gitCanCommit(dir: string, strict = true): Promise<boolean> {
  const pre = strict ? ["-c", "user.useConfigOnly=true"] : [];
  for (const v of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) if ((await git([...pre, "var", v], dir)).code !== 0) return false;
  return true;
}

async function readClone(clone: string | undefined): Promise<(GitIdentity & GitSigning) | undefined> {
  if (!clone || !existsSync(clone)) return undefined;
  return {
    name: await readConfig(clone, "user.name"),
    email: await readConfig(clone, "user.email"),
    signingKey: await readConfig(clone, "user.signingkey"),
    gpgSign: await readConfig(clone, "commit.gpgsign"),
    gpgFormat: await readConfig(clone, "gpg.format"),
    gpgProgram: await readConfig(clone, "gpg.program"),
    sshProgram: await readConfig(clone, "gpg.ssh.program"),
    allowedSigners: await readConfig(clone, "gpg.ssh.allowedsignersfile"),
  };
}

export interface IdentityOptions {
  /** The repository's linked local clone, when there is one. */
  clone?: string;
  /** Asked only when the worktree and the clone have none. */
  host?: { commitIdentity?(): Promise<CommitIdentity | undefined> };
  /** `[git]` in config.toml. */
  config?: GitConfigInput;
  /** An identity that was asked for outright: used as it is, nothing is looked up. */
  explicit?: CommitIdentity;
  t: Translator;
}

/**
 * Settle who commits in `dir` before any agent runs. Git's own identity there when it can commit (nothing is added
 * and nothing changes); otherwise the linked clone's, then the host account's. Nothing is written to anyone's git
 * config: the answer travels as `-c` arguments for one command. Throws `NoCommitIdentityError`, with the fix spelled
 * out, when there is none.
 */
export async function resolveCommitIdentity(dir: string, o: IdentityOptions): Promise<ResolvedIdentity> {
  if (o.explicit) return { identity: o.explicit, signs: false };
  const gpgSign = await readConfig(dir, "commit.gpgsign");
  const configured = signingFromConfig(o.config);
  if (await gitCanCommit(dir)) {
    // Git commits as it is set to. Only when `[git]` asks for signatures that git wouldn't make is anything added.
    const choice = chooseCommitIdentity({ worktree: { ready: true, gpgSign }, config: o.config });
    const signing = choice.kind === "worktree" ? choice.signing : undefined;
    return { ...(signing ? { signing } : {}), signs: commitsWillBeSigned(signing, gpgSign) };
  }
  const worktree = { ready: false, gpgSign };
  const clone = await readClone(o.clone);
  let choice = chooseCommitIdentity({ worktree, clone, config: o.config });
  let hostError: string | undefined;
  if (choice.kind === "none") {
    const host = await o.host?.commitIdentity?.().catch((e: unknown) => {
      hostError = (e instanceof Error ? e.message : String(e)).split("\n")[0]!.trim().slice(0, 200) || undefined;
      return undefined;
    });
    choice = chooseCommitIdentity({ worktree, clone, config: o.config, host });
  }
  if (choice.kind === "override") return { identity: choice.identity, ...(choice.signing ? { signing: choice.signing } : {}), signs: commitsWillBeSigned(choice.signing, gpgSign), ...(choice.unsigned ? { note: o.t.t("commit.unsigned") } : {}) };
  // Nothing better than what git would guess: let it guess, as it did before.
  if (await gitCanCommit(dir, false)) return { ...(configured ? { signing: configured } : {}), signs: commitsWillBeSigned(configured, gpgSign) };
  // The first line is what the activity shows, so it carries the fix; the rest says where else to set it.
  const lines = [o.t.t("commit.noIdentity"), o.clone ? o.t.t("commit.noIdentityClone", { clone: o.clone }) : o.t.t("commit.noIdentityNote")];
  if (hostError) lines.push(o.t.t("commit.noIdentityHost", { error: hostError }));
  throw new NoCommitIdentityError(lines.join("\n"));
}

/** A branch needs signed commits and this round can't make them: nothing is committed, so nothing is pushed. */
export class SignatureRequiredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SignatureRequiredError";
  }
}

/** Whether the commit `sha` in `dir` carries a signature: git's `%G?` letter is not N, or the commit has a gpgsig header. */
export async function isCommitSigned(dir: string, sha: string): Promise<boolean> {
  const status = await git(["log", "-1", "--format=%G?", sha], dir);
  const raw = await git(["cat-file", "commit", sha], dir);
  return commitIsSigned({ status: status.code === 0 ? status.stdout.trim() : undefined, raw: raw.code === 0 ? raw.stdout : undefined });
}

/** `-c` arguments that make one git command run as the resolved identity. */
export function identityArgs(r: ResolvedIdentity): string[] {
  const out: string[] = [];
  if (r.identity) out.push("-c", `user.name=${r.identity.name}`, "-c", `user.email=${r.identity.email}`);
  if (r.signing?.signingKey) out.push("-c", `user.signingkey=${r.signing.signingKey}`);
  if (r.signing?.gpgSign) out.push("-c", `commit.gpgsign=${r.signing.gpgSign}`);
  if (r.signing?.gpgFormat) out.push("-c", `gpg.format=${r.signing.gpgFormat}`);
  if (r.signing?.gpgProgram) out.push("-c", `gpg.program=${r.signing.gpgProgram}`);
  if (r.signing?.sshProgram) out.push("-c", `gpg.ssh.program=${r.signing.sshProgram}`);
  if (r.signing?.allowedSigners) out.push("-c", `gpg.ssh.allowedSignersFile=${r.signing.allowedSigners}`);
  return out;
}
