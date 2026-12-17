// Whose pull requests the attendant answers, decided in one place so the daemon, a manual "answer now" and the
// dashboard's listing can't disagree. Your own are answered as before. A colleague's are answered only when the
// repository asks for it, only when you can push to the repository, and always through the inbox: nothing is pushed to
// someone else's branch or posted on their pull request without you approving it first.

export const ATTEND_AUTHORS = ["mine", "all", "others"] as const;
export type AttendAuthors = (typeof ATTEND_AUTHORS)[number];

/** What a host says you may do in a repository. */
export type RepoPermission = "admin" | "write" | "read" | "none";

export type AttendScope =
  /** Answer it. `theirs`: it is a colleague's, so the answer waits in the inbox for your approval. */
  | { serve: true; theirs: boolean }
  | { serve: false; reason: "not-yours" | "no-push" };

const canPush = (p: RepoPermission | undefined) => p === "write" || p === "admin";

/**
 * Whether the attendant takes a pull request, given the repository's setting, whether it is yours, and what you may do in
 * the repository (only needed, and only asked, for a colleague's: pass undefined for your own).
 */
export function attendScope(authors: AttendAuthors, mine: boolean, myPermission?: RepoPermission): AttendScope {
  if (mine) return authors === "others" ? { serve: false, reason: "not-yours" } : { serve: true, theirs: false };
  if (authors === "mine") return { serve: false, reason: "not-yours" };
  // A colleague's pull request is changed with your push rights: without them there is nothing to answer with.
  return canPush(myPermission) ? { serve: true, theirs: true } : { serve: false, reason: "no-push" };
}

/** Whether the listing and the daemon's loop consider a pull request at all, before any host is asked anything. */
export const isServed = (authors: AttendAuthors, mine: boolean) => (mine ? authors !== "others" : authors !== "mine");

/** Whether a pull request is worth asking the host about your permission for: only a colleague's, only when allowed. */
export const needsPermission = (authors: AttendAuthors, mine: boolean) => !mine && authors !== "mine";
