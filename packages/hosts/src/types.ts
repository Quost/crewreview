import type { CiState, PullRequest, VerdictEvent } from "@crewreview/core";

export type HostKind = "github" | "gitlab";

export interface RepoRef {
  kind: HostKind;
  /** e.g. github.com, gitlab.example.com */
  host: string;
  /** owner/repo, or group/subgroup/project on GitLab */
  slug: string;
  apiBase: string;
  webUrl: string;
  cloneUrl: string;
}

export interface ThreadComment {
  id: string;
  author: string;
  authorIsBot: boolean;
  body: string;
  createdAt: string;
}

/** An inline discussion, or a conversation comment (no path, not resolvable). */
export interface Thread {
  id: string;
  path?: string;
  line?: number;
  resolvable: boolean;
  resolved: boolean;
  outdated: boolean;
  comments: ThreadComment[];
}

export interface Review {
  id: string;
  author: string;
  authorIsBot?: boolean;
  state: "approved" | "changes_requested" | "commented" | "dismissed" | "pending";
  body: string;
  commitId?: string;
  submittedAt?: string;
}

export interface Checks {
  state: CiState;
  /** `job`: the id the host's job log is read with, when there is one. */
  failing: { name: string; url?: string; allowedToFail: boolean; job?: string }[];
}

export interface InlineComment {
  path: string;
  line: number;
  body: string;
  /** The file's path before the change, when it was renamed. */
  oldPath?: string;
  /** For an unchanged line, its number before the change: GitLab places a comment there only with both. */
  oldLine?: number;
}

export interface PostReviewInput {
  headSha: string;
  event: VerdictEvent;
  body: string;
  comments: InlineComment[];
  /** Heading for inline comments the host refused to place; they're appended to the body instead. */
  fallbackHeading: string;
}

export interface PostResult {
  url?: string;
  /** What the host actually recorded (an approval on your own pull request becomes a comment). */
  event: VerdictEvent;
  inline: number;
  movedToBody: number;
}

/** Who a commit is made as. */
export interface CommitIdentity {
  name: string;
  email: string;
}

export type Permission = "admin" | "write" | "read" | "none";

/** Everything Crewreview needs from a git host. Git itself (fetch, diff, trees) is handled separately. */
export interface HostAdapter {
  readonly repo: RepoRef;
  whoami(): Promise<string>;
  listOpenPullRequests(): Promise<PullRequest[]>;
  getPullRequest(number: number): Promise<PullRequest>;
  listThreads(number: number): Promise<Thread[]>;
  listReviews(number: number): Promise<Review[]>;
  getChecks(pr: PullRequest): Promise<Checks>;
  postReview(pr: PullRequest, input: PostReviewInput): Promise<PostResult>;
  reply(pr: PullRequest, threadId: string, body: string): Promise<void>;
  resolve(pr: PullRequest, threadId: string): Promise<void>;
  permission(user: string): Promise<Permission>;
  /** Ask these people to look again. Returns false where the host has no such call. */
  requestReReview(pr: PullRequest, users: string[]): Promise<boolean>;
  /**
   * Add these accounts to the pull request's requested reviewers, keeping the ones already there (so the crew's own
   * account shows as on it). Unlike requestReReview it names accounts as given: the caller decides who. Returns false
   * when nothing was asked (no accounts, or the host has no such call).
   */
  requestReviewers?(pr: PullRequest, users: string[]): Promise<boolean>;
  /** Refspec that fetches the pull request's head into `local`. */
  headRefspec(number: number, local: string): string;
  /** A comment on the pull request's conversation, not in a thread. */
  comment?(pr: PullRequest, body: string): Promise<void>;
  /** Change a comment this account wrote on the pull request (its id as listThreads gives it). */
  editComment?(pr: PullRequest, commentId: string, body: string): Promise<void>;
  /** Change the pull request's title. */
  updateTitle?(pr: PullRequest, title: string): Promise<void>;
  /** The end of a failed CI job's log, when the host keeps one. */
  ciLog?(job: string): Promise<string | undefined>;
  /** The branch pull requests go to by default. */
  defaultBranch?(): Promise<string>;
  /** The name and email commits carry for the account this adapter is signed in as, when the host can say. */
  commitIdentity?(): Promise<CommitIdentity | undefined>;
  /**
   * Whether a push to `branch` must carry signed commits (GitHub: a `required_signatures` rule or branch protection;
   * GitLab: the project's push rule). An answer the account may not read counts as "no", not as an error. Kept for a
   * few minutes per repository and branch.
   */
  requiresSignedCommits?(branch: string): Promise<boolean>;
  /**
   * Let the host merge the pull request by itself once its required checks pass, with this method, or stop it
   * (`off`). When the host has nothing left to wait for, it merges right away at the head it was given (`merged`)
   * only with `mergeNow` (every check through); otherwise it says `waiting` and does nothing.
   */
  setAutoMerge?(pr: PullRequest, method: "squash" | "merge" | "rebase" | "off", opts?: { mergeNow?: boolean }): Promise<"enabled" | "merged" | "disabled" | "waiting">;
  /** Open a pull request from a branch already pushed (crew mode). */
  openPullRequest?(input: OpenPullRequestInput): Promise<{ number: number; url: string }>;
}

export interface OpenPullRequestInput {
  head: string;
  base: string;
  title: string;
  body: string;
  /** Opened as a draft, so nobody is asked to review it yet. */
  draft?: boolean;
}
