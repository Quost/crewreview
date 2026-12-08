import { z } from "zod";
import { parseMarker } from "./markers.ts";

/** A comment thread, in the shape the attendant needs (mirrors the hosts' model without depending on it). */
export interface AttendThread {
  id: string;
  path?: string;
  line?: number;
  resolvable: boolean;
  resolved: boolean;
  outdated: boolean;
  comments: { id: string; author: string; authorIsBot: boolean; body: string; createdAt: string }[];
}

export interface AttendReview {
  id: string;
  author: string;
  authorIsBot?: boolean;
  state: string;
  body: string;
  submittedAt?: string;
}

/** `conflict` and `ci` aren't anyone's comment: the pull request itself needs work (opt-in per repository). */
export type ItemKind = "thread" | "review" | "comment" | "conflict" | "ci";

/** Something on your pull request that asks for an answer or a change. */
export interface AttendItem {
  /** Changes when someone adds to the thread, so a new comment is a new item. */
  key: string;
  kind: ItemKind;
  /** Where to reply. */
  threadId?: string;
  path?: string;
  line?: number;
  author: string;
  /** The text to act on: the whole thread for threads. */
  text: string;
  createdAt: string;
  /** Raised by Crewreview's own reviewer (the polish loop). */
  fromCrew: boolean;
  /**
   * Everyone whose words are in `text`, besides you and Crewreview's own reviewer: each one must be allowed to steer
   * the agent (a listed bot, or someone who can push), or their words are left out.
   */
  voices?: Voice[];
}

/** Who wrote something, as the host tells it. */
export interface Voice {
  author: string;
  authorIsBot: boolean;
}

export interface AttendRules {
  me: string;
  /** Bots whose comments count, by exact login (see `isTrustedBot`). */
  trustedBots: string[];
  /** Also act on findings Crewreview's reviewer posted on your pull request. */
  fromCrew: boolean;
  /** Other logins Crewreview posts its reviews as (a repository's review account), besides `me`. */
  crew?: readonly string[];
}

export interface PendingInput {
  threads: readonly AttendThread[];
  reviews: readonly AttendReview[];
  rules: AttendRules;
  /** Keys already handled or given up on. */
  done: ReadonlySet<string>;
  /**
   * Who may steer the agent, once the engine asked the host. With it, an item whose author isn't allowed is left out
   * (unless it's Crewreview's own finding), and the words of anyone else not allowed are left out of `text`.
   */
  allowed?: (v: Voice) => boolean;
}

const isMine = (author: string, me: string) => author.toLowerCase() === me.toLowerCase();

/** GitHub's Copilot code review, under the logins its APIs show: REST adds `[bot]`, GraphQL doesn't. */
export const COPILOT_REVIEWER_LOGINS = ["copilot-pull-request-reviewer[bot]", "Copilot"] as const;

const botLogin = (login: string) => login.trim().toLowerCase().replace(/\[bot\]$/, "");

/**
 * Is this comment from one of the listed bots? Only if the host says its author is a bot and its login is one of the
 * list, exactly (any case, with or without `[bot]`): a person named `copilot-fan` is no bot. The entry `copilot`, the
 * old default, names GitHub's Copilot reviewer under every login it posts as.
 */
export function isTrustedBot(v: Voice, trustedBots: readonly string[]): boolean {
  if (!v.authorIsBot) return false;
  const login = botLogin(v.author);
  return trustedBots.some((b) => {
    const entry = botLogin(b);
    if (!entry) return false;
    if (entry === login) return true;
    return entry === "copilot" && COPILOT_REVIEWER_LOGINS.some((c) => botLogin(c) === login);
  });
}

function trusted(c: Voice, r: AttendRules): boolean {
  if (isMine(c.author, r.me)) return false;
  if (c.authorIsBot) return isTrustedBot(c, r.trustedBots);
  return true;
}

/** Logins Crewreview's own comments come from: yours (the token's), and the repository's review account. */
const ours = (author: string, r: AttendRules) => isMine(author, r.me) || (r.crew ?? []).some((c) => isMine(author, c));

/**
 * What still needs an answer on your pull request. Pure: whether the authors may steer the agent (write access)
 * is checked separately, with the host.
 * - An unresolved thread whose last word isn't yours or Crewreview's answer.
 * - A review or a conversation comment with text, from someone else, not answered yet.
 */
export function pendingItems(i: PendingInput): AttendItem[] {
  const out: AttendItem[] = [];
  const r = i.rules;
  for (const th of i.threads) {
    const last = th.comments.at(-1);
    if (!last) continue;
    const lastMarker = parseMarker(last.body);
    // Markers are only ours on comments we wrote: anyone can paste one into theirs.
    if (lastMarker?.kind === "reply" && ours(last.author, r)) continue; // we answered last
    if (isMine(last.author, r.me) && lastMarker?.kind !== "finding") continue; // you answered last
    const first = th.comments[0]!;
    const crew = parseMarker(first.body)?.kind === "finding" && ours(first.author, r);
    if (th.resolvable) {
      if (th.resolved) continue;
      // Who started it decides whether it's an item: someone else, or (opt-in) our own reviewer.
      if (crew ? !r.fromCrew : !trusted(first, r) && !th.comments.some((c) => trusted(c, r))) continue;
    } else {
      // A conversation comment: one comment, from someone else, that isn't ours.
      if (parseMarker(first.body)) continue;
      if (!trusted(first, r) || first.body.trim() === "") continue;
    }
    // Only people (and listed bots) who may steer the agent: the author of the newest comment decides, except on our
    // own finding, which is ours to act on whoever answered it.
    if (i.allowed && !crew && !ours(last.author, r) && !i.allowed(last)) continue;
    const key = `${th.resolvable ? "thread" : "comment"}:${th.id}:${last.id}`;
    if (i.done.has(key)) continue;
    const voices: Voice[] = [];
    for (const c of th.comments) {
      if (ours(c.author, r) || voices.some((v) => isMine(v.author, c.author))) continue;
      voices.push({ author: c.author, authorIsBot: c.authorIsBot });
    }
    const heard = (c: Voice) => ours(c.author, r) || !i.allowed || i.allowed(c);
    out.push({
      key,
      kind: th.resolvable ? "thread" : "comment",
      threadId: th.id,
      path: th.path,
      line: th.line,
      author: last.author,
      text: th.comments.map((c) => (heard(c) ? `${c.author}: ${c.body}` : `${c.author}: ${LEFT_OUT}`)).join("\n\n"),
      createdAt: last.createdAt,
      fromCrew: crew,
      voices,
    });
  }
  for (const rv of i.reviews) {
    if (!rv.body.trim() || ours(rv.author, r) || parseMarker(rv.body)) continue;
    if (rv.state !== "changes_requested" && rv.state !== "commented") continue;
    const voice = { author: rv.author, authorIsBot: rv.authorIsBot ?? false };
    if (i.allowed && !i.allowed(voice)) continue;
    const key = `review:${rv.id}`;
    if (i.done.has(key)) continue;
    out.push({ key, kind: "review", author: rv.author, text: rv.body, createdAt: rv.submittedAt ?? "", fromCrew: false, voices: [voice] });
  }
  return out;
}

/** What stands in the item's text for a comment from someone who may not steer the agent. */
export const LEFT_OUT = "(comment left out: its author can't push to this repository)";

/** The state of your pull request that can ask for work too: a conflict with its base, a red CI. */
export interface Situation {
  headSha: string;
  baseRef: string;
  conflicts?: boolean;
  /** Only when CI is red: the failing jobs, with what their logs say about the failure when the host keeps them. */
  failing?: { name: string; log?: string }[];
}

/** A published round of the attendant on one pull request: when it went out and whether it took on a red CI. */
export interface CiRound {
  at: number;
  ci: boolean;
}

/**
 * The rounds in a row that took on a red CI: those since CI was last seen green on the pull request. A round that
 * only answered comments doesn't count, and doesn't reset the run either: only a green CI does.
 */
export function ciRoundsInARow(rounds: readonly CiRound[], greenAt?: number): number {
  return rounds.filter((r) => r.ci && (greenAt === undefined || r.at > greenAt)).length;
}

/** CI states that end a run of fixes. */
export function ciIsGreen(state: string): boolean {
  return state === "green" || state === "green-with-warnings";
}

/** How a red CI may be taken on: allowed while the rounds in a row stay under the cap (0: never). */
export interface CiCap {
  inARow: number;
  max: number;
}

/**
 * Each fix is a new push, so "one try per head" alone never ends: a CI that stays red (a flaky test, a runner
 * failing, a missing secret) would fill the pull request with commits. The cap stops that and leaves it to you.
 */
export function ciCapped(s: Situation, rules: { ci: boolean; cap?: CiCap }, done: ReadonlySet<string>): boolean {
  if (!rules.ci || !rules.cap || !s.failing?.length || done.has(`ci:${s.headSha}`)) return false;
  return rules.cap.inARow >= rules.cap.max;
}

/**
 * Items for a conflict with the base and a red CI, when the repository asks for them. Their keys name the head
 * commit, so each push gets one try and a handled one never comes back. `cap` bounds the red CI's tries in a row.
 */
export function situationItems(s: Situation, rules: { conflicts: boolean; ci: boolean; cap?: CiCap }, done: ReadonlySet<string>): AttendItem[] {
  const out: AttendItem[] = [];
  const conflict = `conflict:${s.headSha}`;
  if (rules.conflicts && s.conflicts === true && !done.has(conflict)) {
    out.push({
      key: conflict,
      kind: "conflict",
      author: "",
      text: `This branch conflicts with ${s.baseRef}. ${s.baseRef} has been merged into the working copy: resolve every conflict marker in the listed files, keeping what both sides meant.`,
      createdAt: "",
      fromCrew: false,
    });
  }
  const ci = `ci:${s.headSha}`;
  if (rules.ci && s.failing?.length && !done.has(ci) && !ciCapped(s, rules, done)) {
    const jobs = s.failing.map((f) => (f.log ? `Job "${f.name}" failed. From its log:\n${f.log}` : `Job "${f.name}" failed (no log available).`));
    out.push({ key: ci, kind: "ci", author: "", text: `CI failed on this commit.\n\n${jobs.join("\n\n")}`, createdAt: "", fromCrew: false });
  }
  return out;
}

/** Wait until the newest item is this old, so a whole review lands before the agent starts. */
export function settled(items: readonly AttendItem[], now: number, quietMs: number): boolean {
  const newest = Math.max(0, ...items.map((x) => Date.parse(x.createdAt) || 0));
  return now - newest >= quietMs;
}

/** Paths an automatic fix may never change without a person looking: CI, secrets, deployment, the crew's rules. */
const SENSITIVE = [
  /^\.github\/workflows\//,
  /^\.github\/actions\//,
  /(^|\/)\.gitlab-ci\.yml$/,
  /^\.gitlab\//,
  /(^|\/)\.env(\..*)?$/,
  /(^|\/)(id_rsa|id_ed25519)/,
  /\.(pem|key|p12|pfx)$/,
  /(^|\/)Dockerfile$/,
  /^(deploy|infra|terraform|k8s|helm)\//,
  /^\.crewreview\//,
  /(^|\/)(AGENTS|CLAUDE)\.md$/,
  /(^|\/)CODEOWNERS$/,
  // What git does with files (attributes, submodules) and agents' own configuration (MCP servers, Claude's settings).
  /(^|\/)\.gitattributes$/,
  /(^|\/)\.gitmodules$/,
  /(^|\/)\.mcp\.json$/,
  /(^|\/)\.claude\//,
];

export function sensitivePaths(paths: readonly string[]): string[] {
  return paths.filter((p) => SENSITIVE.some((re) => re.test(p)));
}

/** Secrets and the crew's own folder: never changed by the attendant, whatever a comment asks. */
const NEVER = [/(^|\/)\.env(\..*)?$/, /(^|\/)(id_rsa|id_ed25519)/, /\.(pem|key|p12|pfx)$/, /^\.crewreview\//];

/**
 * Protected files (CI, deployment, the agents' rules) a reviewer commented on, or a merge with the base left in
 * conflict. The attendant may change those to do what that comment asks, or to resolve that conflict: a point raised
 * in review deserves an answer in code, and a merge isn't done until every file in it is. Secrets never.
 */
export function protectedFilesToEdit(items: readonly AttendItem[], conflicted: readonly string[] = []): string[] {
  const paths = [...items.filter((i) => i.kind === "thread" && i.path).map((i) => i.path!), ...(items.some((i) => i.kind === "conflict") ? conflicted : [])];
  return [...new Set(sensitivePaths(paths).filter((p) => !NEVER.some((re) => re.test(p))))];
}

/**
 * The protected files among those changed that make an automatic answer wait for you. With `auto`, the ones a
 * reviewer commented on go out like any other fix; anything else protected still waits.
 */
export function heldPaths(changed: readonly string[], commented: readonly string[], mode: "approve" | "auto", special: readonly string[] = []): string[] {
  const sensitive = sensitivePaths(changed);
  const byPath = mode === "auto" ? sensitive.filter((p) => !commented.includes(p)) : sensitive;
  // Symlinks and submodules always wait: no setting and no comment lets them go out on their own.
  return [...new Set([...special, ...byPath])];
}

/** One entry of `git diff --raw`: a path with its mode before and after ("000000" when it didn't exist). */
export interface ModeChange {
  path: string;
  oldMode: string;
  newMode: string;
}

/**
 * Parse `git diff --raw -z` output. Each entry is `:old new oldSha newSha status` then the path (two paths for a
 * rename or a copy; the new one counts). Anything that doesn't look like an entry is skipped.
 */
export function parseRawDiff(text: string): ModeChange[] {
  const parts = text.split("\0");
  const out: ModeChange[] = [];
  for (let i = 0; i < parts.length; i++) {
    const head = /^:(\d{6}) (\d{6}) \S+ \S+ ([A-Z])\d*$/.exec(parts[i]!.trim());
    if (!head) continue;
    const two = head[3] === "R" || head[3] === "C";
    const path = parts[two ? i + 2 : i + 1];
    i += two ? 2 : 1;
    if (path) out.push({ path, oldMode: head[1]!, newMode: head[2]! });
  }
  return out;
}

const SYMLINK = "120000";
const SUBMODULE = "160000";

/**
 * Changes that add, change or remove a symlink or a submodule pointer, on either side. A path rule can't see
 * those: a link can point anywhere (outside the repository, at a secret), and a submodule pulls in someone
 * else's code. They wait for a person, like secrets never go out on their own.
 */
export function specialModePaths(changes: readonly ModeChange[]): string[] {
  const special = (m: string) => m === SYMLINK || m === SUBMODULE;
  return [...new Set(changes.filter((c) => special(c.oldMode) || special(c.newMode)).map((c) => c.path))];
}

export const ATTEND_ACTIONS = ["fixed", "replied", "declined", "needs-human"] as const;
export type AttendAction = (typeof ATTEND_ACTIONS)[number];

const AttendDecision = z.object({
  key: z.string().min(1),
  action: z.enum(ATTEND_ACTIONS),
  reply: z.string().default(""),
});
export type AttendDecision = z.infer<typeof AttendDecision>;

/** The title the agent proposes and the one item it is for: only that item may be fixed by the title alone. */
export interface ProposedTitle {
  /** The key of the item that asks for the new title. */
  for: string;
  /** The new title as written: `acceptTitle` decides whether it goes out. */
  value: string;
}

/** What the attendant's answer holds: one decision per item, a summary, files to delete and maybe a new title. */
export interface AttendOutput {
  decisions: AttendDecision[];
  summary: string;
  remove: string[];
  title?: ProposedTitle;
}

/** A proposed title longer than this isn't a title: it's cut before anyone looks at it. */
const MAX_PROPOSED_TITLE = 1000;

/** The attendant's answer: one decision per item. Unknown keys are ignored; missing ones mean "needs a human". */
export function parseAttendOutput(value: unknown, items: readonly AttendItem[]): AttendOutput | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const raw = (value as Record<string, unknown>).items;
  if (!Array.isArray(raw)) return undefined;
  const byKey = new Map<string, AttendDecision>();
  for (const x of raw) {
    const r = AttendDecision.safeParse(x);
    if (r.success) byKey.set(r.data.key, r.data);
  }
  const decisions = items.map((it) => byKey.get(it.key) ?? { key: it.key, action: "needs-human" as const, reply: "" });
  const summary = typeof (value as Record<string, unknown>).summary === "string" ? String((value as Record<string, unknown>).summary).slice(0, 300) : "";
  const rawRemove = (value as Record<string, unknown>).remove;
  const remove = Array.isArray(rawRemove) ? [...new Set(rawRemove.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 300))].slice(0, MAX_REMOVALS) : [];
  return { decisions, summary, remove, ...parseTitle((value as Record<string, unknown>).title, items) };
}

/** `{"for": "<item key>", "value": "…"}` and nothing else: the key must be one of the items, the value text. */
function parseTitle(raw: unknown, items: readonly AttendItem[]): { title: ProposedTitle } | Record<string, never> {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return {};
  const { for: key, value } = raw as Record<string, unknown>;
  if (typeof key !== "string" || typeof value !== "string" || !value.trim()) return {};
  if (!items.some((i) => i.key === key)) return {};
  return { title: { for: key, value: value.slice(0, MAX_PROPOSED_TITLE) } };
}

/**
 * Whether an item may ask for the title to change: a red CI (a job that checks the title), or a thread, review or
 * conversation comment whose author may steer the agent (the same trust items already need: someone who can push, or a
 * listed bot). Not a conflict or a sync, nor Crewreview's own finding: those are about code.
 */
export function mayAskForTitle(item: AttendItem, allowed: (v: Voice) => boolean): boolean {
  if (item.kind === "ci") return true;
  if (item.kind !== "thread" && item.kind !== "review" && item.kind !== "comment") return false;
  if (item.fromCrew) return false;
  const voice = item.voices?.find((v) => v.author.toLowerCase() === item.author.toLowerCase());
  return voice !== undefined && allowed(voice);
}

/** The longest title a pull request may get from the attendant: GitHub allows 256 characters, GitLab 255. */
export const TITLE_LENGTH = { min: 1, max: 255 } as const;

export type TitleRefusal = "empty" | "multiline" | "control" | "length" | "same" | "refs" | "edit" | "breaking" | "skip" | "link" | "mention" | "secret" | "item" | "unsupported";

export type TitleVerdict = { ok: true; title: string } | { ok: false; reason: TitleRefusal; missing?: string[] };

const TICKET_KEY = /\b[A-Z][A-Z0-9]+-\d+\b/g;
const ISSUE_REF = /#\d+/g;
/**
 * Characters a title never holds: controls (Cc), format characters (Cf: bidi marks and overrides, zero-width spaces,
 * the byte order mark, the tag block U+E0000–E007F), line and paragraph separators and private use. One exception,
 * checked before: U+200D (zero width joiner) between two emoji, where it makes a single emoji (a family, a flag).
 */
const CONTROL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\u{E0000}-\u{E007F}]/u;
const EMOJI_JOINER = /(?<=\p{Extended_Pictographic}\uFE0F?)\u200D(?=\p{Extended_Pictographic})/gu;

/** The ticket keys (WEMOB-1605) and pull request or issue references (#123) a title mentions. */
export function titleReferences(title: string): string[] {
  return [...new Set([...(title.match(TICKET_KEY) ?? []), ...(title.match(ISSUE_REF) ?? [])])];
}

/** `Draft:`, `[Draft]`, `(Draft)` or `WIP:` at the start: on GitLab, the merge request is a draft while the title has one. */
const DRAFT = /^\s*(?:\[draft\]|\(draft\)|draft:|wip:)\s*/i;

/** A conventional prefix: `type(scope)!:`. The type is letters, the scope a short list of plain words. */
const PREFIX = /^([A-Za-z]{1,20})(?:\(([\w@./-]+(?:[ ,]+[\w@./-]+)*)\))?(!)?:\s+/;

const splitPrefix = (title: string) => {
  const m = PREFIX.exec(title);
  return m ? { prefix: m[0], bang: !!m[3], subject: title.slice(m[0].length) } : { prefix: "", bang: false, subject: title };
};

/** Words for comparing two subjects: case, punctuation and whitespace don't count. */
const words = (subject: string) => subject.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Word-level Levenshtein distance: insertions, deletions and replacements count one each. */
function wordDistance(a: readonly string[], b: readonly string[]): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length]!;
}

/**
 * How many words of the subject an edit may change: up to 3, or 30% of its words when that is more, and never all
 * of them (a rewrite isn't a fix for a title check). Case, punctuation and spacing fixes cost nothing.
 */
export function titleEditBudget(wordCount: number): number {
  return Math.max(0, Math.min(Math.max(3, Math.ceil(wordCount * 0.3)), wordCount - 1));
}

const SKIP_CI = /\[\s*(?:skip|no)[\s_-]*(?:ci|actions)\s*\]|\[\s*(?:ci|actions)[\s_-]*skip\s*\]|skip-checks\s*:/i;
const BREAKING = /\bbreaking\b/i;
const URL_LIKE = /\b(?:https?|ftp):\/\/\S+|\bwww\.\S+/gi;
const MENTION = /(?<![\w@])@[A-Za-z0-9_][\w-]*/g;

const mentions = (text: string, re: RegExp) => new Set((text.match(re) ?? []).map((x) => x.toLowerCase()));
const hasNew = (current: string, proposed: string, re: RegExp) => [...mentions(proposed, re)].some((x) => !mentions(current, re).has(x));

export interface AcceptTitleOptions {
  /** GitLab: a leading `Draft:`, `[Draft]`, `(Draft)` or `WIP:` of the current title stays, so the merge request keeps its state. */
  keepDraft?: boolean;
}

/**
 * Whether the attendant may change the pull request's title to `proposed`. The agent proposes, code decides:
 * - one line of plain text (no control, format, separator or private-use characters), 1 to 255 characters,
 *   different from the current one;
 * - still naming every ticket key and `#123` reference the current title has;
 * - a small edit: after the conventional prefix (`type(scope)!:`) is taken off, the subject differs from the current
 *   one by case, punctuation or spacing only, or by at most `titleEditBudget` words. The prefix itself may change
 *   (type, scope, or a new one) when the new one is well-formed;
 * - nothing the current title doesn't already have that changes what the host does with it: a `!` or "BREAKING"
 *   marker, `[skip ci]` and its kin, a URL, an @mention.
 * With `keepDraft`, the current title's draft marker is put back when the proposal dropped it (and a marker the
 * proposal added is removed). The accepted title is trimmed.
 */
export function acceptTitle(current: string, proposed: string, opts: AcceptTitleOptions = {}): TitleVerdict {
  let title = proposed.trim();
  if (!title) return { ok: false, reason: "empty" };
  if (/[\r\n]/.test(title)) return { ok: false, reason: "multiline" };
  if (CONTROL.test(title.replace(EMOJI_JOINER, ""))) return { ok: false, reason: "control" };
  const now = current.trim();
  if (opts.keepDraft) {
    const draft = DRAFT.exec(now)?.[0].trim();
    title = title.replace(DRAFT, "").trim();
    if (!title) return { ok: false, reason: "empty" };
    if (draft) title = `${draft} ${title}`;
  }
  if ([...title].length < TITLE_LENGTH.min || [...title].length > TITLE_LENGTH.max) return { ok: false, reason: "length" };
  if (title === now) return { ok: false, reason: "same" };
  const kept = new Set(titleReferences(title));
  const missing = titleReferences(now).filter((r) => !kept.has(r));
  if (missing.length) return { ok: false, reason: "refs", missing };
  const was = splitPrefix(opts.keepDraft ? now.replace(DRAFT, "") : now);
  const next = splitPrefix(opts.keepDraft ? title.replace(DRAFT, "") : title);
  if ((next.bang && !was.bang) || (BREAKING.test(title) && !BREAKING.test(now))) return { ok: false, reason: "breaking" };
  if (SKIP_CI.test(title) && !SKIP_CI.test(now)) return { ok: false, reason: "skip" };
  if (hasNew(now, title, URL_LIKE)) return { ok: false, reason: "link" };
  if (hasNew(now, title, MENTION)) return { ok: false, reason: "mention" };
  const before = words(was.subject);
  const after = words(next.subject);
  if (wordDistance(before, after) > titleEditBudget(Math.max(before.length, after.length))) return { ok: false, reason: "edit" };
  return { ok: true, title };
}

/** How many files one answer may ask to delete. */
export const MAX_REMOVALS = 50;

/**
 * The files the attendant asked to delete that may go: tracked in the checkout, given as a plain relative path, and
 * not a secret or Crewreview's own folder. The agent can't delete anything itself; it names files and code decides.
 * A protected file (CI, AGENTS.md…) may be named: its removal is a change like any other and waits for you the same
 * way. Anything else is refused, with the reason, and nothing is deleted for it.
 */
export function removablePaths(
  requested: readonly string[],
  tracked: ReadonlySet<string>,
  attendDir: string,
): { remove: string[]; refused: { path: string; reason: "path" | "never" | "untracked" }[] } {
  const remove: string[] = [];
  const refused: { path: string; reason: "path" | "never" | "untracked" }[] = [];
  for (const raw of requested) {
    const path = raw.replace(/^\.\//, "");
    const parts = path.split("/");
    if (!path || path.startsWith("/") || /[\\\0]/.test(path) || /^[a-zA-Z]:/.test(path) || parts.some((p) => p === "" || p === "." || p === "..")) {
      refused.push({ path: raw, reason: "path" });
    } else if (NEVER.some((re) => re.test(path)) || path === attendDir || path.startsWith(`${attendDir}/`)) {
      refused.push({ path: raw, reason: "never" });
    } else if (!tracked.has(path)) {
      refused.push({ path: raw, reason: "untracked" });
    } else if (!remove.includes(path)) {
      remove.push(path);
    }
  }
  return { remove, refused };
}

/** Where an item left for you is, enough to find it on the pull request. */
export interface LeftItem {
  kind: ItemKind;
  path?: string;
  line?: number;
  author?: string;
}

/** The items the attendant left for you, in the order they came, so the activity can say which ones. */
export function leftForOwner(items: readonly AttendItem[], decisions: readonly AttendDecision[]): LeftItem[] {
  const human = new Set(decisions.filter((d) => d.action === "needs-human").map((d) => d.key));
  return items
    .filter((i) => human.has(i.key))
    .map((i) => ({ kind: i.kind, ...(i.path ? { path: i.path } : {}), ...(i.line ? { line: i.line } : {}), ...(i.author ? { author: i.author } : {}) }));
}

/** One line of a round's summary: what was done with an item, where it was, and for declined or left items, why. */
export interface RoundLine {
  action: AttendDecision["action"];
  kind: AttendItem["kind"];
  path?: string;
  line?: number;
  author?: string;
  reason?: string;
}

/** The first sentence of a reply, on one line and at most `max` characters: enough to say why. */
export function firstSentence(text: string, max = 200): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const end = flat.search(/[.!?](\s|$)/);
  const one = end === -1 ? flat : flat.slice(0, end + 1);
  return one.length > max ? `${one.slice(0, max - 1).trimEnd()}…` : one;
}

/**
 * What one round of the attendant did, for a single comment on the pull request. Only when it touched at least
 * `min` items: one answered thread already says it all. Fixed and answered items say where; declined and left
 * ones also say why.
 */
export function roundSummary(items: readonly AttendItem[], decisions: readonly AttendDecision[], min = 2): RoundLine[] | undefined {
  const lines: RoundLine[] = [];
  for (const d of decisions) {
    const i = items.find((x) => x.key === d.key);
    if (!i) continue;
    const why = (d.action === "declined" || d.action === "needs-human") && d.reply.trim() ? firstSentence(d.reply) : "";
    lines.push({ action: d.action, kind: i.kind, ...(i.path ? { path: i.path } : {}), ...(i.line ? { line: i.line } : {}), ...(i.author ? { author: i.author } : {}), ...(why ? { reason: why } : {}) });
  }
  return lines.length >= min ? lines : undefined;
}

/** A project's own generator for files a merge leaves in conflict, like translation catalogs or lockfiles. */
export interface RegenerateRule {
  /** Globs: `*` stays in one folder, `**` crosses folders, `?` is one character. */
  paths: readonly string[];
  /** The command that rebuilds them, run in the checkout by Crewreview (never by the agent). */
  run: string;
  /** The side written before the command runs: the pull request's (default) or the base's. */
  take?: "head" | "base";
}

/** A glob as a regular expression over a path with `/` separators. */
export function globRegExp(glob: string): RegExp {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*" && glob[i + 1] === "*") {
      i++;
      if (glob[i + 1] === "/") {
        i++;
        re += "(?:.*/)?";
      } else re += ".*";
    } else if (c === "*") re += "[^/]*";
    else if (c === "?") re += "[^/]";
    else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${re}$`);
}

/**
 * Which conflicted files each generator rebuilds (the first rule that matches a file takes it), and which are left
 * for the agent to resolve by hand.
 */
export function regenerationPlan(conflicted: readonly string[], rules: readonly RegenerateRule[]): { runs: { rule: RegenerateRule; files: string[] }[]; rest: string[] } {
  const res = rules.map((r) => r.paths.map(globRegExp));
  const runs = rules.map((rule) => ({ rule, files: [] as string[] }));
  const rest: string[] = [];
  for (const f of conflicted) {
    const i = res.findIndex((list) => list.some((re) => re.test(f)));
    if (i === -1) rest.push(f);
    else runs[i]!.files.push(f);
  }
  return { runs: runs.filter((r) => r.files.length), rest };
}

/**
 * Items the agent "left to a human" without a word of reason. That isn't a verdict: the owner would get silence, so
 * it counts as a failed try of the item (it comes back at the next check, and is given up after the usual attempts).
 * `except` holds items whose empty reply is deliberate (a conflict the code itself undid).
 */
export function silentHumanKeys(decisions: readonly AttendDecision[], except: ReadonlySet<string> = new Set()): string[] {
  return decisions.filter((d) => d.action === "needs-human" && !d.reply.trim() && !except.has(d.key)).map((d) => d.key);
}

/** What a round did about a conflict with the base, from what the agent left in the files. */
export interface ConflictInputs {
  /** The base was merged into the working copy (false: git found nothing to merge). */
  merged: boolean;
  /** Files still holding conflict markers. */
  unresolved: readonly string[];
  /** A generator that rebuilds conflicted files failed: its files hold one side of the merge, not a resolution. */
  generatorFailed: boolean;
  /** Files the agent was asked to resolve (the ones a generator rebuilt aren't among them). */
  toResolve: number;
  /** The agent edited at least one file. */
  edited: boolean;
  /** What the agent said about the conflict item. */
  agent: Pick<AttendDecision, "action" | "reply">;
  /** Failed tries of this item before this round, and the most a repository allows. */
  attempts: number;
  maxAttempts: number;
}

export type ConflictVerdict =
  /** Resolved: the merge is the fix. */
  | { kind: "resolved" }
  /** The conflict goes to a person now, with the reason the agent (`agent`) or the generator gave. */
  | { kind: "human"; cause: "agent" | "generator" }
  /** Not resolved: a failed try; the item comes back at the next check. */
  | { kind: "retry" }
  /** Not resolved and out of tries: left to a person with a reason code wrote. */
  | { kind: "give-up" };

/**
 * A conflict is resolved only when the merge happened, no marker is left and the agent didn't say otherwise (or did
 * the work anyway). An agent
 * that wrote a reason for leaving it is a verdict; one that left it silent, or left markers, or changed nothing, made
 * a failed try. Never "handled" without a resolution.
 */
export function conflictVerdict(i: ConflictInputs): ConflictVerdict {
  if (i.generatorFailed) return { kind: "human", cause: "generator" };
  const clean = i.merged && i.unresolved.length === 0;
  // Nothing was left for the agent (a generator or git did it all): its answer doesn't matter.
  if (clean && i.toResolve === 0) return { kind: "resolved" };
  if (i.agent.action === "needs-human" && i.agent.reply.trim()) return { kind: "human", cause: "agent" };
  // Files with no marker left, and the agent says it couldn't: that holds only if it changed something.
  if (clean && (i.agent.action !== "needs-human" || i.edited)) return { kind: "resolved" };
  return i.attempts + 1 >= i.maxAttempts ? { kind: "give-up" } : { kind: "retry" };
}

/** Whether the conflict of this head waits on a person: the host still reports one and its item is left or given up. */
export function conflictWaitsOnYou(i: { conflicts: boolean | undefined; headSha: string; blocked: readonly { key: string; status: string }[] }): boolean {
  return i.conflicts === true && i.blocked.some((b) => b.key === `conflict:${i.headSha}` && (b.status === "needs-human" || b.status === "gave-up"));
}

/**
 * The agent's summary talks about work, but nothing changed and no item was fixed or answered: the summary can't be
 * taken for what happened. The run says so instead of inventing an edit.
 */
export function claimWithoutChange(r: { summary: string; changed: readonly string[]; decisions: readonly AttendDecision[]; titled?: boolean }): boolean {
  return r.summary.trim() !== "" && r.changed.length === 0 && !r.titled && !r.decisions.some((d) => d.action === "fixed" || d.action === "replied");
}

/** The harness to announce as ready: the configured default if it's ready, else the first of `fallback`, else the first ready one. */
export function preferredReady(ready: readonly string[], wanted: string, fallback: readonly string[] = []): string | undefined {
  if (wanted !== "auto" && ready.includes(wanted)) return wanted;
  return fallback.find((f) => ready.includes(f)) ?? ready[0];
}
