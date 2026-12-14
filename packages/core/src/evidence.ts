import type { Finding } from "./model.ts";

/** Answers questions about files in the reviewed tree. `null` means the file does not exist. */
export interface FileOracle {
  lineCount(path: string): number | null;
}

/**
 * Normalize a path an agent cited into a safe repository-relative POSIX path, or null when it can't be one.
 * Agents run from a job folder that holds `head/` and `ctx/`, so a leading `head/` is accepted and removed.
 */
export function normalizeRepoPath(raw: string): string | null {
  let p = raw.trim().replace(/\\/g, "/");
  // "path:12" or "path#L12" slipped into the path field
  p = p.replace(/(?::\d+(?:-\d+)?|#L\d+(?:-L?\d+)?)$/, "");
  while (p.startsWith("./")) p = p.slice(2);
  if (p.startsWith("head/")) p = p.slice(5);
  if (p === "" || p.startsWith("/") || /^[a-zA-Z]:\//.test(p)) return null;
  const parts = p.split("/").filter((s) => s !== "" && s !== ".");
  if (parts.some((s) => s === "..")) return null;
  return parts.join("/");
}

export type DropReason = "invalid-path" | "missing-file" | "line-out-of-range";

export interface EvidenceResult {
  kept: Finding[];
  dropped: { finding: Finding; reason: DropReason }[];
  /** Distinct cited paths that don't exist / distinct cited paths. */
  phantomRatio: number;
  /** The whole output looks invented: too many cited files don't exist. */
  hallucinated: boolean;
}

/**
 * Keep only findings that point at a real file and line. If two or more of the cited files don't exist and they are
 * at least half of those cited, the output as a whole is treated as hallucinated. One missing file only costs the
 * findings that cite it: a lens that cites a real file and one it got wrong is not inventing the whole review.
 */
export function checkEvidence(findings: readonly Finding[], oracle: FileOracle): EvidenceResult {
  const kept: Finding[] = [];
  const dropped: EvidenceResult["dropped"] = [];
  const cited = new Set<string>();
  const phantom = new Set<string>();

  for (const f of findings) {
    const path = normalizeRepoPath(f.path);
    if (path === null) {
      dropped.push({ finding: f, reason: "invalid-path" });
      continue;
    }
    cited.add(path);
    const lines = oracle.lineCount(path);
    if (lines === null) {
      phantom.add(path);
      dropped.push({ finding: f, reason: "missing-file" });
      continue;
    }
    if (!Number.isInteger(f.line) || f.line < 1 || f.line > Math.max(lines, 1)) {
      dropped.push({ finding: f, reason: "line-out-of-range" });
      continue;
    }
    const endLine = f.endLine !== undefined && f.endLine >= f.line ? Math.min(f.endLine, lines) : undefined;
    kept.push({ ...f, path, endLine: endLine !== undefined && endLine > f.line ? endLine : undefined });
  }

  const phantomRatio = cited.size === 0 ? 0 : phantom.size / cited.size;
  const hallucinated = phantom.size >= 2 && phantomRatio >= 0.5;
  return { kept: hallucinated ? [] : kept, dropped, phantomRatio, hallucinated };
}

/**
 * Findings on files the same lens said it couldn't review. Its own answer says it didn't read them, so it can't make
 * claims about them: they're left out, whatever their confidence.
 */
export function unreadFindings(findings: readonly Finding[], uncovered: readonly string[]): { kept: Finding[]; dropped: number } {
  const unread = new Set(uncovered.map((p) => normalizeRepoPath(p) ?? p));
  const kept = findings.filter((f) => !unread.has(f.path));
  return { kept, dropped: findings.length - kept.length };
}

/**
 * First-person admissions that the lens did not look: "I couldn't run grep", "I didn't open the tests folder", "não
 * consegui rodar", "no pude abrir", "konnte nicht öffnen", "我没有打开". Written as first person on purpose, so a finding
 * that describes the code ("the handler doesn't open the file") is not mistaken for one. Lowercase text is matched.
 */
const NOT_LOOKED: readonly RegExp[] = [
  // English
  /\b(?:i|we)\s+(?:could\s?n[o']?t|can\s?n[o']?t|did\s?n[o']?t|do\s?n[o']?t|have\s?n[o']?t|has\s?n[o']?t|never|was\s?n[o']?t able to|was unable to|am unable to|am not able to|were unable to)\s+(?:actually\s+|really\s+|fully\s+)?(?:run|ran|execute|open|opened|read|search|searched|grep|check|checked|look|looked|inspect|inspected|verify|verified|access|browse|find)\b/,
  /\b(?:could\s?n[o']?t|unable to|not able to|failed to)\s+(?:run|execute)\s+(?:the\s+|a\s+|any\s+)?(?:grep|rg|ripgrep|search|find|glob|tests?|command|shell)\b/,
  // Portuguese (first-person past: "não consegui rodar", "não abri")
  /\bn[ãa]o\s+(?:consegui|pude|cheguei a)\s+(?:rodar|executar|abrir|ler|verificar|procurar|buscar|acessar|checar|conferir|pesquisar)/,
  /\bn[ãa]o\s+(?:abri|li|rodei|executei|verifiquei|procurei|busquei|chequei|conferi|pesquisei|olhei)\b/,
  // Spanish
  /\bno\s+(?:pude|logr[ée]|he podido|puedo)\s+(?:ejecutar|correr|abrir|leer|buscar|verificar|comprobar|acceder|revisar)/,
  /\bno\s+(?:abr[ií]|le[ií]|ejecut[ée]|busqu[ée]|verifiqu[ée]|comprob[ée]|mir[ée]|revis[ée])\b/,
  // German
  /\b(?:konnte|kann)\s+(?:\S+\s+){0,3}?nicht\s+(?:ausf[üu]hren|[öo]ffnen|lesen|durchsuchen|pr[üu]fen|suchen|zugreifen|nachsehen)/,
  /\bhabe\s+(?:\S+\s+){0,3}?nicht\s+(?:ge[öo]ffnet|gelesen|ausgef[üu]hrt|gesucht|gepr[üu]ft|nachgesehen|durchsucht)/,
  // Chinese: the first person is part of the phrase, so "没有检查返回值" about code does not match
  /我(?:没有|没|未|无法|不能|没能|未能)(?:能够)?(?:运行|执行|打开|阅读|读取|搜索|检索|检查|查看|查找|核实)/,
];

/** Whether a finding's own words say its author did not look (and so could not back what it claims). */
export function selfReportsNotLooking(f: Pick<Finding, "title" | "body">): boolean {
  const text = `${f.title}\n${f.body}`.toLowerCase().replace(/[‘’ʼ`]/g, "'");
  return NOT_LOOKED.some((re) => re.test(text));
}

/** Drops findings that admit they didn't look. They count as no evidence: nothing they say was checked by their author. */
export function dropSelfReported<T extends Pick<Finding, "title" | "body">>(findings: readonly T[]): { kept: T[]; dropped: T[] } {
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const f of findings) (selfReportsNotLooking(f) ? dropped : kept).push(f);
  return { kept, dropped };
}
