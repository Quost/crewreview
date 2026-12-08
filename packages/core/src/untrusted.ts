/**
 * Content written by other people (PR descriptions, comments, CI logs, project docs) goes into prompts fenced
 * with a random nonce. A closing tag inside the content can't end the fence early because it won't carry the nonce,
 * and any literal copy of the fence tag is neutralized.
 */
export function fence(label: string, content: string, nonce: string): string {
  const tag = `untrusted-${label.replace(/[^a-z0-9-]/gi, "")}`;
  const safe = content.replace(new RegExp(`</?${tag}[^>]*>`, "gi"), (m) => m.replace(/</g, "‹").replace(/>/g, "›"));
  return `<${tag} nonce="${nonce}">\n${safe}\n</${tag} nonce="${nonce}">`;
}

export function newNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(9));
  return Buffer.from(bytes).toString("base64url");
}

const KEYWORDS = "password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|private[_-]?key|credentials?|[_.-]auth";
const QUOTED = `"(?:[^"\\\\]|\\\\.)*"|'[^']*'`;

const SECRET_PATTERNS: [RegExp, string][] = [
  // A key block, whole. A block that starts here and never ends in this text goes to the end of it.
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, "[REDACTED PRIVATE KEY]"],
  [/(?<![A-Za-z0-9])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[REDACTED]"],
  [/(?<![A-Za-z0-9])github_pat_[A-Za-z0-9_]{20,}\b/g, "[REDACTED]"],
  [/(?<![A-Za-z0-9])glpat-[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]"],
  [/(?<![A-Za-z0-9])xox[abprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED]"],
  [/(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}\b/g, "[REDACTED]"],
  [/(?<![A-Za-z0-9])sk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}\b/g, "[REDACTED]"],
  [/(?<![A-Za-z0-9])AIza[0-9A-Za-z_-]{35}\b/g, "[REDACTED]"],
  // Headers whose whole value is a credential, whatever the scheme: the rest of the line, or the quoted value.
  [new RegExp(`\\b((?:proxy-)?authorization|(?:set-)?cookie)(["']?\\s*[:=]\\s*)(?:${QUOTED}|[^\\r\\n"']+)`, "gi"), "$1$2[REDACTED]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{12,}/g, "$1 [REDACTED]"],
  // A password that holds a / or an @ runs to the last @ of the word; the usual user:password@ and token@ come next.
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@:'"<>]+:(?!\d+(?:[/?#]|$|\s))[^\s'"<>]*@/gi, "$1[REDACTED]@"],
  [/(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/?#@]+@/gi, "$1[REDACTED]@"],
  // Any name that ends in one of the words (GH_TOKEN, STRIPE_API_KEY, access_token), quoted or not, as JSON or as text.
  [new RegExp(`((?:${KEYWORDS})["']?\\s*[=:]\\s*)(${QUOTED}|\\S+)`, "gi"), "$1[REDACTED]"],
  [/(\bauth["']?\s*=\s*)("[^"]*"|'[^']*'|\S+)/gi, "$1[REDACTED]"],
];

/** A safety net for logs and other text going into prompts. Not a secret scanner. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const [re, rep] of SECRET_PATTERNS) out = out.replace(re, rep);
  return out;
}

const BASE64_LINE = /^\s*[A-Za-z0-9+/]{16,}={0,2}\s*$/;
/** The last line of a key's body is usually short. */
const BASE64_TAIL = /^\s*[A-Za-z0-9+/]+={0,2}\s*$/;
const LONG_BASE64_LINE = /^\s*[A-Za-z0-9+/]{40,}={0,2}\s*$/;
const HEX_LINE = /^\s*[0-9a-f]+\s*$/i;
const END_KEY = /-----END [A-Z ]*PRIVATE KEY-----/;

/**
 * `redactSecrets` for a whole log, or the end of one. Key blocks are removed across lines, and so is the rest of a
 * block whose start the tail cut off: the base64 lines before an END line with no BEGIN go with it. Any other line that
 * is nothing but 40 or more base64 characters goes too (a line of hex, like a commit hash, stays).
 */
export function redactLog(text: string): string {
  const lines = redactSecrets(text).split("\n");
  for (let i = 0; i < lines.length; i++) {
    if (!END_KEY.test(lines[i]!)) continue;
    let from = i;
    if (from > 0 && BASE64_TAIL.test(lines[from - 1]!)) from--;
    while (from > 0 && from < i && BASE64_LINE.test(lines[from - 1]!)) from--;
    lines.splice(from, i - from + 1, "[REDACTED PRIVATE KEY]");
    i = from;
  }
  return lines.map((l) => (LONG_BASE64_LINE.test(l) && !HEX_LINE.test(l) ? "[REDACTED BASE64]" : l)).join("\n");
}
