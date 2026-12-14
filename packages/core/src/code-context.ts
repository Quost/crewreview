import { normalizeRepoPath } from "./evidence.ts";

/** Lines around a finding: at most this many on each side. */
export const CONTEXT_RADIUS_MAX = 20;
export const CONTEXT_RADIUS_DEFAULT = 6;
/** A line longer than this is cut: a minified line shouldn't fill the page. */
const LINE_MAX = 400;

export interface CodeWindow {
  /** 1-based number of the first line shown. */
  start: number;
  /** The line asked for, clamped to the file. */
  line: number;
  lines: string[];
  /** Lines in the whole file. */
  total: number;
}

/** The radius asked for, within limits; anything that isn't a whole number gets the default. */
export function contextRadius(v: unknown): number {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v.trim()) ? Number(v.trim()) : Number.NaN;
  return Number.isInteger(n) && n >= 0 ? Math.min(n, CONTEXT_RADIUS_MAX) : CONTEXT_RADIUS_DEFAULT;
}

/**
 * The lines of `text` around `line` (1-based), `radius` on each side, cut at the file's edges. Null for a file that
 * looks binary or a line that isn't a positive number. A line past the end shows the end of the file.
 */
export function codeWindow(text: string, line: number, radius: number): CodeWindow | null {
  if (!Number.isInteger(line) || line < 1 || text.includes("\u0000")) return null;
  const all = text.split("\n");
  if (all.length > 1 && all[all.length - 1] === "") all.pop();
  const total = all.length;
  if (total === 0) return null;
  const r = Math.max(0, Math.min(radius, CONTEXT_RADIUS_MAX));
  const at = Math.min(line, total);
  const start = Math.max(1, at - r);
  const end = Math.min(total, at + r);
  const lines = all.slice(start - 1, end).map((l) => (l.endsWith("\r") ? l.slice(0, -1) : l)).map((l) => (l.length > LINE_MAX ? `${l.slice(0, LINE_MAX)}…` : l));
  return { start, line: at, lines, total };
}

/**
 * The address of one line of a file at a commit on the host. Null when the path could leave the repository or the
 * commit isn't a full hexadecimal id: nothing a model wrote ends up in the URL unchecked.
 */
export function blobUrl(kind: "github" | "gitlab", webUrl: string, sha: string, path: string, line?: number): string | null {
  const p = normalizeRepoPath(path);
  if (p === null || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/i.test(sha) || !/^https:\/\/[^\s/]+\/\S+$/.test(webUrl)) return null;
  const encoded = p.split("/").map(encodeURIComponent).join("/");
  const anchor = line && line > 0 ? `#L${line}` : "";
  let end = webUrl.length;
  while (end > 0 && webUrl[end - 1] === "/") end--;
  const base = webUrl.slice(0, end);
  return `${base}/${kind === "gitlab" ? "-/blob" : "blob"}/${sha}/${encoded}${anchor}`;
}
