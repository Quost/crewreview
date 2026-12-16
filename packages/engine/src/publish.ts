import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  countChecks,
  mergeByCause,
  newReasons,
  shapeFinding,
  suggestionFor,
  type AlsoAt,
  guidelinesToMention,
  makeMarker,
  parseMarker,
  parseUnifiedDiff,
  planPost,
  redactSecrets,
  sortEarlier,
  splitInline,
  unreviewedFiles,
  type Finding,
  type LeftOut,
  makeLabeler,
  type LabelOverrides,
  type Labeler,
  type Severity,
  type SeverityStyle,
  type ThreadCaps,
} from "@crewreview/core";
import type { InlineComment, PostReviewInput, Thread } from "@crewreview/hosts";
import type { MessageKey, Translator } from "@crewreview/i18n";
import type { ReviewReport } from "./review.ts";
import { crewreviewLink, type MergeReadiness, type MergeReason } from "@crewreview/core";

export interface PostStyle {
  severityStyle: SeverityStyle;
  /** Icons and names changed by hand (review.labels). Only text: nothing here reaches the hidden markers. */
  labels?: LabelOverrides;
  /** At most this many nits go inline; the rest are listed in the summary, in one place. */
  maxNits: number;
  /** Minors past this many are listed in the summary. Unset: no limit. */
  maxMinors?: number;
  /** Ask low-confidence findings nobody confirmed as questions (review.askUnconfirmed). Off: leave them out. */
  askUnconfirmed?: boolean;
  /** Limits on inline threads beyond the nit cap. Unset: no limit. */
  threads?: ThreadCaps;
}

const DEFAULT_STYLE: PostStyle = { severityStyle: "crewreview", maxNits: Number.POSITIVE_INFINITY };

/** How severities and categories read in a post, in the comment language. */
export function labelerFor(t: Translator, style: Pick<PostStyle, "severityStyle" | "labels">): Labeler {
  return makeLabeler({
    style: style.severityStyle,
    overrides: style.labels,
    severityName: (s) => t.t(`severity.${s}`),
    categoryName: (id) => {
      const key = `lens.${id}` as MessageKey;
      const name = t.t(key);
      return name === key ? undefined : name;
    },
  });
}

/** Model text shown as prose inside the fold: no HTML, so it can't close the fold or open another one. */
/** "🔴 blocker", or just "blocker" in a style with no icons. */
function mark(L: Labeler, s: Severity): string {
  const v = L.severity(s);
  return v.icon ? `${v.icon} ${v.label}` : v.label;
}

/** The icon and a space, or nothing in a style with no icons. */
function iconOf(L: Labeler, s: Severity): string {
  const icon = L.severity(s).icon;
  return icon ? `${icon} ` : "";
}

function prose(s: string): string {
  return s.trim().replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** A code block the quoted text can't end early: the fence is longer than any run of backticks in it. */
function codeBlock(s: string): string[] {
  const longest = Math.max(0, ...[...s.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [fence, s.replace(/^\n+/, "").trimEnd(), fence];
}

/**
 * Why a finding was flagged, folded under its statement: the scenario, the code it points at, and what the verifier
 * said when it checked it. Empty when there is nothing to show, so a plain finding stays one short comment.
 */
export function whyFlagged(f: Finding, t: Translator, L: Labeler = labelerFor(t, DEFAULT_STYLE)): string[] {
  const parts: string[][] = [];
  if (f.scenario?.trim()) parts.push([`**${t.t("post.scenario")}** ${prose(f.scenario)}`]);
  if (f.evidence?.trim()) parts.push([`**${t.t("post.evidence")}**`, "", ...codeBlock(f.evidence)]);
  const v = f.verification;
  const reason = v?.reason?.trim() ? prose(v.reason) : "";
  if (v && reason) {
    const from = v.from ? L.severity(v.from).label : "";
    if (v.action === "confirm") parts.push([t.t("post.verifier.confirm", { reason })]);
    if (v.action === "downgrade" && from) parts.push([t.t("post.verifier.downgrade", { from, reason })]);
    if (v.action === "upgrade" && from) parts.push([t.t("post.verifier.upgrade", { from, place: `\`${(v.evidence ?? "").replace(/`/g, "")}\``, reason })]);
  }
  if (!parts.length) return [];
  return [`<details><summary>${t.t("post.whyFlagged")}</summary>`, "", ...parts.flatMap((p, i) => (i ? ["", ...p] : p)), "", "</details>"];
}

/** One summary entry: the statement and, folded, why it was flagged, indented to sit inside the list item. */
function summaryEntry(f: Finding, t: Translator, L: Labeler): string[] {
  const why = whyFlagged(f, t, L);
  const inner = [f.body.trim(), ...(why.length ? ["", ...why] : [])].join("\n").split("\n");
  return [`- ${iconOf(L, f.severity)}\`${f.path}:${f.line}\` **${f.title}**`, "", ...inner.map((l) => (l ? `  ${l}` : l)), ""];
}

/** What a review didn't comment on and why, one line per reason; core decides and counts. */
export function leftOutLine(l: LeftOut, t: Translator, L: Labeler = labelerFor(t, DEFAULT_STYLE)): string {
  switch (l.reason) {
    case "already-raised": {
      const severities = (l.severities ?? []).map((s) => `${s.count} ${L.severity(s.severity).label}`).join(", ");
      return t.tp("post.notRepeated", l.count, { severities });
    }
    case "over-nit-cap":
      return t.tp("post.overNitCap", l.count, { cap: l.cap ?? 0 });
    case "over-thread-cap": {
      const severities = (l.severities ?? []).map((s) => `${s.count} ${t.t(`severity.${s.severity}`)}`).join(", ");
      return t.tp("post.overThreadCap", l.count, { severities });
    }
    case "over-minor-cap":
      return t.tp("post.overMinorCap", l.count, { cap: l.cap ?? 0 });
    case "unconfirmed":
      return t.tp("post.droppedUnconfirmed", l.count);
    case "no-evidence":
      return t.tp("post.droppedNoEvidence", l.count);
    case "unread":
      return t.tp("post.droppedUnread", l.count);
    case "verifier":
      return t.tp("post.droppedByVerifier", l.count);
  }
}

function findingBody(f: Finding & { alsoAt?: AlsoAt[] }, t: Translator, version: string, headSha: string, L: Labeler, right: ReadonlySet<number> | undefined): string {
  // What is wrong, who it hurts and the fix stay on top; the rest folds below it, word for word.
  const shaped = shapeFinding(f);
  const lines = [findingHeading(L, f.severity, f.lenses, shaped.title), "", shaped.visible];
  if (f.alsoAt?.length) lines.push("", t.t("post.alsoAt", { places: f.alsoAt.map((a) => `\`${a.path}:${a.line}\``).join(", ") }));
  // A fix for exactly this line is offered as a one-click change; anything else stays a folded snippet.
  const oneClick = suggestionFor(f, right);
  if (oneClick !== undefined) lines.push("", ...suggestionBlock(oneClick));
  const why = whyFlagged(f, t, L);
  if (shaped.folded) lines.push("", `<details><summary>${t.t("post.more")}</summary>`, "", shaped.folded, "", "</details>");
  if (why.length) lines.push("", ...why);
  if (oneClick === undefined && f.suggestion?.trim()) lines.push("", `<details><summary>${t.t("post.suggestion")}</summary>`, "", "```", f.suggestion.trim(), "```", "", "</details>");
  const meta = [t.t(`confidence.${f.confidence}`)];
  if (f.verification?.action === "confirm") meta.push(t.t("post.verified"));
  if (f.verification?.action === "downgrade" && f.verification.from) meta.push(t.t("post.downgraded", { from: L.severity(f.verification.from).label }));
  if (f.capped) meta.push(t.t("post.noScenario", { from: L.severity(f.capped.from).label }));
  if (f.verification?.action === "upgrade" && f.verification.from) meta.push(t.t("post.upgraded", { from: L.severity(f.verification.from).label, place: f.verification.evidence ?? "" }));
  const crewreview = crewreviewLink("github");
  lines.push("", `<sub>${crewreview} · ${meta.join(" · ")}</sub>`, makeMarker({ kind: "finding", ref: `${f.id}@${headSha.slice(0, 12)}`, version, severity: f.severity }));
  return lines.join("\n");
}

/** A GitHub and GitLab suggested change: the fence is longer than any run of backticks in the code. */
function suggestionBlock(code: string): string[] {
  const longest = Math.max(0, ...[...code.matchAll(/`+/g)].map((m) => m[0].length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [`${fence}suggestion`, code, fence];
}

/** What the first line of a finding comment and the count line of the summary look like with these settings, for the dashboard. */
export function previewLabels(t: Translator, style: PostStyle): { summary: string; findings: { severity: Severity; heading: string }[] } {
  const L = labelerFor(t, style);
  const sample: Record<Severity, string[]> = { blocker: ["security"], major: ["correctness", "tests"], minor: ["architecture"], nit: ["docs"] };
  const findings = (["blocker", "major", "minor", "nit"] as const).map((severity) => ({ severity, heading: findingHeading(L, severity, sample[severity], t.t("post.sampleTitle")) }));
  const summary = (["blocker", "major", "minor", "nit"] as const).map((s) => `${mark(L, s)}: 1`).join(" · ");
  return { summary, findings };
}

function findingHeading(L: Labeler, severity: Severity, lenses: readonly string[], title: string): string {
  const sev = L.severity(severity);
  return `${sev.icon ? `${sev.icon} ` : ""}**${sev.label}** · ${L.categories(lenses)} — **${title}**`;
}

export interface RenderedReview extends PostReviewInput {
  outside: Finding[];
}

/**
 * Turn a report into what gets posted: one summary and inline comments on lines the diff shows. The version is the
 * one that ran the review, not the one posting it: posting the same report twice renders the same text, which is how
 * a retry tells what it already posted.
 */
export async function renderHostReview(report: ReviewReport, t: Translator, fallbackVersion: string, style: PostStyle = DEFAULT_STYLE): Promise<RenderedReview> {
  const version = report.version || fallbackVersion;
  const L = labelerFor(t, style);
  const diff = parseUnifiedDiff(await readFile(join(report.jobDir, "ctx", "diff.patch"), "utf8"));
  const lines = new Map(diff.map((f) => [f.path, f.rightLines]));
  const files = new Map(diff.map((f) => [f.path, f]));
  // Decided in core: what gets its own comment, what is asked, what is only listed, and what is left out and why.
  const { posted, unconfirmed, extraNits, extraMinors, stillOpen, leftOut } = planPost({
    findings: report.findings,
    repeated: report.repeated ?? [],
    maxNits: style.maxNits,
    maxMinors: style.maxMinors,
    askUnconfirmed: style.askUnconfirmed,
    caps: style.threads,
    verifierDropped: report.verifier.dropped.length,
    droppedByEvidence: report.droppedByEvidence ?? 0,
    droppedUnread: report.droppedUnread ?? 0,
  });
  const { inline, outside } = splitInline(mergeByCause(posted), (p) => lines.get(p));
  const head = report.target.headSha;

  const counts = (Object.keys(report.verdict.counts) as Severity[])
    .filter((s) => report.verdict.counts[s] > 0)
    .map((s) => `${mark(L, s)}: ${report.verdict.counts[s]}`);
  const body: string[] = [`### Crewreview · ${t.t(`verdict.${report.verdict.event}`)}`, ""];
  // One block on top: whether it can merge and why, the head reviewed, how far to trust it (only when not fully), and
  // the counts. A reason the merge or trust line already gave is not said again below it.
  const said: string[] = [];
  if (report.trust) {
    const merge = mergeLines(report.trust.merge, t);
    body.push(...merge);
    if (report.trust.merge && report.trust.merge.level !== "ready") said.push(...report.trust.merge.reasons);
    const seen = t.t("trust.reviewedUpTo", { sha: `\`${head.slice(0, 7)}\`` });
    if (report.trust.level === "trusted") body.push(seen);
    else {
      body.push(`**${t.t(`trust.${report.trust.level}`)}** · ${seen}`);
      if (report.trust.reasons.length) body.push(t.t("trust.because", { reasons: report.trust.reasons.map((r) => t.t(`trust.reason.${r}`)).join("; ") }));
      said.push(...report.trust.reasons);
    }
  }
  body.push(counts.length ? counts.join(" · ") : t.t("post.noFindings"));
  const why = newReasons(report.verdict.reasons, said);
  if (why.length) body.push(t.t("post.why", { reasons: why.map((r) => t.t(`reason.${r}`)).join("; ") }));
  if (report.delta) body.push("", t.t("post.delta", { sha: report.delta.slice(0, 7) }));
  // What changes how far to trust the review stays visible; how it was made folds away.
  const notes: string[] = [];
  const provenance: string[] = [];
  const uncovered = unreviewedFiles(report.lenses);
  if (uncovered.length) notes.push(t.t("post.notCovered", { files: uncovered.map((f) => `\`${f}\``).join(", ") }));
  if (report.reviewGuide) provenance.push(t.t("post.reviewGuide", { file: `\`${report.reviewGuide}\`` }));
  // The full list stays in the local log; the post names only the cut rules that mattered (see guidelinesToMention).
  const cutThatMatter = guidelinesToMention(report.guidelinesCut ?? [], report.reviewGuide, [
    ...report.findings.flatMap((f) => [f.title, f.body, f.evidence, f.scenario, f.suggestion]),
    ...(report.checks ?? []).flatMap((c) => [c.text, c.source, c.evidence]),
  ].filter((x): x is string => !!x));
  if (cutThatMatter.length) provenance.push(t.t("post.guidelinesCut", { files: cutThatMatter.map((f) => `\`${f}\``).join(", ") }));
  const minified = (report.omitted ?? []).filter((f) => f.reason === "minified");
  const cut = (report.omitted ?? []).filter((f) => f.reason === "cut");
  if (minified.length) notes.push(t.t("post.leftOut", { files: minified.map((f) => `\`${f.path}\``).join(", ") }));
  if (cut.length) notes.push(t.t("post.cut", { files: cut.map((f) => `\`${f.path}\``).join(", ") }));
  // A re-review that finds less because it doesn't repeat itself says so: how many, and why.
  for (const l of leftOut) notes.push(leftOutLine(l, t, L));
  const failed = report.lenses.filter((l) => l.status !== "ok").map((l) => l.lens);
  if (failed.length) notes.push(t.t("post.lensesFailed", { lenses: failed.join(", ") }));
  if (notes.length) body.push("", ...notes.map((n) => `- ${n}`));
  if (provenance.length) body.push("", `<details><summary>${t.t("post.howReviewed")}</summary>`, "", ...provenance.map((n) => `- ${n}`), "", "</details>");
  // What became of earlier findings, decided by code from the threads and the delta; without it (older comments carry
  // no severity), the findings this review raised again are listed as still open.
  if (report.earlier?.length) {
    body.push("", `#### ${t.t("post.earlier")}`, "");
    for (const e of sortEarlier(report.earlier)) body.push(`- ${t.t(`post.earlier.${e.status}`)}: ${iconOf(L, e.severity)}\`${e.path}:${e.line}\` ${e.title.replace(/[<>]/g, "")}`);
  } else if (stillOpen.length) {
    body.push("", `#### ${t.t("post.stillOpen")}`, "");
    for (const f of stillOpen) body.push(`- ${iconOf(L, f.severity)}\`${f.path}:${f.line}\` ${f.title}`);
  }
  if (unconfirmed.length) {
    body.push("", `#### ${t.t("post.unconfirmed")}`, "");
    for (const f of unconfirmed) body.push(...summaryEntry(f, t, L));
  }
  if (report.checks?.length) {
    // Counted by code, failures first: the model only says what it checked and where.
    const n = countChecks(report.checks);
    const order = { fails: 0, unverified: 1, holds: 2 } as const;
    const mark = { holds: "✅", fails: "❌", unverified: "❔" } as const;
    body.push("", `<details><summary>${t.t("post.checks", n)}</summary>`, "");
    for (const c of [...report.checks].sort((a, b) => order[a.status] - order[b.status])) {
      const where = c.evidence && !c.unproven ? ` · \`${c.evidence.replace(/`/g, "").trim()}\`` : c.unproven ? ` · ${t.t("post.check.unproven")}` : "";
      const from = c.source ? ` (${t.t(`post.check.${c.kind}`)}, ${c.source.replace(/[`<>]/g, "")})` : ` (${t.t(`post.check.${c.kind}`)})`;
      body.push(`- ${mark[c.status]} ${c.text.replace(/[<>]/g, "")}${from}${where}`);
    }
    body.push("", "</details>");
  }
  if (extraNits.length) {
    body.push("", `<details><summary>${t.tp("post.moreNits", extraNits.length)}</summary>`, "");
    for (const f of extraNits) body.push(`- ${iconOf(L, "nit")}\`${f.path}:${f.line}\` ${f.title}`);
    body.push("", "</details>");
  }
  if (extraMinors.length) {
    body.push("", `<details><summary>${t.tp("post.moreMinors", extraMinors.length)}</summary>`, "");
    for (const f of extraMinors) body.push(`- ${iconOf(L, "minor")}\`${f.path}:${f.line}\` ${f.title}`);
    body.push("", "</details>");
  }
  if (outside.length) {
    body.push("", `#### ${t.t("post.outsideDiff")}`, "");
    for (const f of outside) body.push(...summaryEntry(f, t, L));
  }
  const harness = report.lenses[0]?.harness ?? "?";
  const verifier = report.verifier.harness && report.verifier.harness !== harness ? ` · ${t.t("post.verifiedBy", { harness: report.verifier.harness })}` : "";
  const crewreview = crewreviewLink("github");
  body.push("", `<sub>${t.t("post.footer", { crewreview, version, harness: `${harness}${verifier}`, prompt: report.promptVersion, sha: head.slice(0, 7) })}</sub>`);
  body.push(makeMarker({ kind: "review", ref: head, version }));

  const comments: InlineComment[] = inline.map((f) => {
    const file = files.get(f.path);
    const oldLine = file?.contextOld.get(f.line);
    return { path: f.path, line: f.line, body: redactSecrets(findingBody(f, t, version, head, L, lines.get(f.path))), ...(file?.oldPath ? { oldPath: file.oldPath } : {}), ...(oldLine ? { oldLine } : {}) };
  });
  // Findings quote code, and code can hold a secret: what goes to the host carries none that we recognize.
  return { headSha: head, event: report.verdict.event, body: redactSecrets(body.join("\n")), comments, fallbackHeading: t.t("post.outsideDiff"), outside };
}

/** The heads Crewreview already reviewed on the host, read from its own hidden markers. */
export function reviewedHeadsOnHost(threads: readonly Thread[], reviewBodies: readonly string[]): Set<string> {
  const out = new Set<string>();
  const scan = (body: string) => {
    const m = parseMarker(body);
    if (m?.kind === "review" && m.ref) out.add(m.ref);
  };
  for (const th of threads) for (const c of th.comments) scan(c.body);
  for (const b of reviewBodies) scan(b);
  return out;
}

/** The merge-readiness lines of the seal: none when the change is ready. */
function mergeLines(m: MergeReadiness | undefined, t: Translator): string[] {
  if (!m || m.level === "ready") return [];
  const checks = m.failing.map((c) => `\`${c}\``).join(", ");
  // Red CI that looks unrelated, with nothing else to say, is a note and not a headline.
  if (m.reasons.length === 1 && m.reasons[0] === "ci-red-unrelated") return [t.t("trust.merge.unrelated", { checks })];
  const reason = (r: MergeReason) => (r === "ci-red" && checks ? t.t("trust.reason.ci-red-checks", { checks }) : r === "ci-red-unrelated" ? t.t("trust.reason.ci-red-unrelated", { checks }) : t.t(`trust.reason.${r}`));
  return [`**${t.t(`trust.merge.${m.level}`)}**`, t.t("trust.because", { reasons: m.reasons.map(reason).join("; ") })];
}
