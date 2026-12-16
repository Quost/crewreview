// What the Lenses page shows, worked out without a browser: a small Markdown reader (no raw HTML, no links that run),
// the line difference between two texts, and which words go with a problem the daemon reports.

export type Inline = { kind: "text" | "strong" | "em" | "code"; text: string };

export type Block =
  | { kind: "heading"; level: 1 | 2 | 3 | 4; inline: Inline[] }
  | { kind: "paragraph"; inline: Inline[] }
  | { kind: "list"; ordered: boolean; items: Inline[][] }
  | { kind: "quote"; inline: Inline[] }
  | { kind: "code"; text: string }
  | { kind: "rule" };

/** `**bold**`, `*italic*` or `_italic_`, and `code`. A link keeps its words and its address, as text. Nothing else is read. */
export function parseInline(source: string): Inline[] {
  const text = source.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)");
  const out: Inline[] = [];
  const re = /`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\s][^*]*)\*|(?<![\w])_([^_\s][^_]*)_(?![\w])/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index > last) out.push({ kind: "text", text: text.slice(last, m.index) });
    if (m[1] !== undefined) out.push({ kind: "code", text: m[1] });
    else if (m[2] !== undefined) out.push({ kind: "strong", text: m[2] });
    else out.push({ kind: "em", text: (m[3] ?? m[4])! });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** Reads the Markdown a rubric is written in: headings, paragraphs, lists, quotes, fenced code and rules. */
export function parseMarkdown(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ kind: "paragraph", inline: parseInline(para.join(" ")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^\s*```/.test(line)) {
      flush();
      const body: string[] = [];
      for (i++; i < lines.length && !/^\s*```/.test(lines[i]!); i++) body.push(lines[i]!);
      blocks.push({ kind: "code", text: body.join("\n") });
      continue;
    }
    const h = /^(#{1,4})\s+(.*)$/.exec(line);
    if (h) {
      flush();
      blocks.push({ kind: "heading", level: h[1]!.length as 1 | 2 | 3 | 4, inline: parseInline(h[2]!.trim()) });
      continue;
    }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) {
      flush();
      blocks.push({ kind: "rule" });
      continue;
    }
    if (/^>\s?/.test(line)) {
      flush();
      const quote: string[] = [line.replace(/^>\s?/, "")];
      while (i + 1 < lines.length && /^>\s?/.test(lines[i + 1]!)) quote.push(lines[++i]!.replace(/^>\s?/, ""));
      blocks.push({ kind: "quote", inline: parseInline(quote.join(" ")) });
      continue;
    }
    const li = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(line);
    if (li) {
      flush();
      const ordered = li[2] !== undefined;
      const items: Inline[][] = [parseInline(li[3]!)];
      while (i + 1 < lines.length) {
        const next = /^\s*(?:([-*+])|(\d+)[.)])\s+(.*)$/.exec(lines[i + 1]!);
        if (next && (next[2] !== undefined) === ordered) (items.push(parseInline(next[3]!)), i++);
        // A wrapped line of the same item.
        else if (/^\s{2,}\S/.test(lines[i + 1]!) && !/^\s*(?:[-*+]|\d+[.)])\s/.test(lines[i + 1]!)) {
          i++;
          items[items.length - 1] = [...items[items.length - 1]!, ...parseInline(` ${lines[i]!.trim()}`)];
        } else break;
      }
      blocks.push({ kind: "list", ordered, items });
      continue;
    }
    if (line.trim() === "") flush();
    else para.push(line.trim());
  }
  flush();
  return blocks;
}

export interface DiffLine {
  kind: "same" | "add" | "del";
  text: string;
}

/** The line difference of two texts (longest common subsequence). Very long texts fall back to "all out, all in". */
export function diffLines(before: string, after: string): DiffLine[] {
  const a = before.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  const b = after.replace(/\r\n?/g, "\n").trimEnd().split("\n");
  if (a.length * b.length > 4_000_000) return [...a.map((text): DiffLine => ({ kind: "del", text })), ...b.map((text): DiffLine => ({ kind: "add", text }))];
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) (out.push({ kind: "same", text: a[i]! }), i++, j++);
    else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: "del", text: a[i++]! });
    else out.push({ kind: "add", text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++]! });
  while (j < b.length) out.push({ kind: "add", text: b[j++]! });
  return out;
}

/** Whether the difference holds a change at all. */
export const changed = (d: readonly DiffLine[]) => d.some((l) => l.kind !== "same");

/** Which lenses are on, after one is switched: the list keeps the order of `all`, and never ends up empty. */
export function toggled(all: readonly string[], on: readonly string[], id: string, value: boolean): string[] | undefined {
  const next = all.filter((x) => (x === id ? value : on.includes(x)));
  // Lenses that are on but not in `all` (a repository's own) stay where they were.
  const extra = on.filter((x) => !all.includes(x) && x !== id);
  const result = [...next, ...extra];
  return result.length === 0 ? undefined : result;
}

/** The id for a copy: the name with `-copy`, then `-copy-2`…, the first that isn't taken. */
export function copyId(from: string, taken: readonly string[]): string {
  const base = `${from}-copy`.slice(0, 60);
  if (!taken.includes(base)) return base;
  for (let n = 2; ; n++) if (!taken.includes(`${base}-${n}`)) return `${base}-${n}`;
}
