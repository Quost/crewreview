/**
 * How Crewreview behaves when a git host says "slower". GitHub limits an account's writes on top of the hourly quota
 * (the "secondary" limit): about 80 content-creating requests a minute and 500 an hour, less on some endpoints, and
 * the numbers can change. It cannot be queried, only answered to: when it fires, stop writing, wait, and come back
 * slower. Insisting while limited can get the integration banned.
 */

/** Least time between two writes of one account: GitHub asks for a second. */
export const WRITE_GAP_MS = 1000;
/** First pause after the host flags abuse without saying how long (GitHub: "at least one minute"). */
export const ABUSE_PAUSE_MS = 60_000;
/** The pause never grows past this. */
export const ABUSE_PAUSE_MAX_MS = 30 * 60_000;

export interface HostFailure {
  status: number;
  /** The host's own message (`message` of the error body). */
  message: string;
  /** The error body's `errors[].code` values, if any. */
  codes?: string[];
  /** `Retry-After` was sent. */
  retryAfter?: boolean;
}

/**
 * Whether a failed request is the host asking to slow down rather than a mistake in the request. GitHub says it three
 * ways: 403/429 with "secondary rate limit" or "abuse" in the message, a 422 with `code: "abuse"` (seen when replying
 * to review comments), or a `Retry-After` on a 403/429.
 */
export function isSecondaryLimit(f: HostFailure): boolean {
  if (f.codes?.includes("abuse")) return true;
  if (f.status !== 403 && f.status !== 422 && f.status !== 429) return false;
  if (/secondary rate limit|abuse (detection|mechanism)|\babuse\b/i.test(f.message)) return true;
  return Boolean(f.retryAfter) && (f.status === 403 || f.status === 429);
}

/**
 * How long all of an account's writes wait after the `n`-th flag in a row (1-based): a minute, then twice that each
 * time, up to half an hour. A `Retry-After` from the host wins, whatever it says.
 */
export function abusePause(n: number, retryAfterMs?: number): number {
  if (retryAfterMs !== undefined && retryAfterMs > 0) return retryAfterMs;
  return Math.min(ABUSE_PAUSE_MAX_MS, ABUSE_PAUSE_MS * 2 ** Math.max(0, Math.floor(n) - 1));
}

/** How long to wait before the next write, given when the last one ended. */
export function writeDelay(lastEnd: number | undefined, now: number): number {
  return lastEnd === undefined ? 0 : Math.max(0, lastEnd + WRITE_GAP_MS - now);
}
