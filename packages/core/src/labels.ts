import { z } from "zod";
import { SEVERITIES, type Severity } from "./model.ts";

/** How severities look in posts: crewreview (🔴 🟠 🟡 ⚪), signs (⛔ ⚠ 💅), or custom (your own, from review.labels). */
export const SEVERITY_STYLES = ["crewreview", "signs", "plain", "conventional", "custom"] as const;
export type SeverityStyle = (typeof SEVERITY_STYLES)[number];

/** An icon or a name set by hand. Either may be left out: it then keeps its default. */
export interface LabelEntry {
  icon?: string;
  label?: string;
}

/**
 * What a person changed about how comments look. Severities apply with the `custom` style; categories (the lens names
 * shown on a finding) apply with every style. Kept apart from the markers that identify a comment: nothing here is
 * ever read back from a posted comment.
 */
export interface LabelOverrides {
  severity?: Partial<Record<Severity, LabelEntry>>;
  category?: Record<string, LabelEntry>;
}

export const MAX_ICON_CHARS = 8;
export const MAX_LABEL_CHARS = 40;

const ICONS: Record<Exclude<SeverityStyle, "custom">, Record<Severity, string>> = {
  crewreview: { blocker: "🔴", major: "🟠", minor: "🟡", nit: "⚪" },
  // ⛔ blocks, ⚠ is worth fixing, 💅 is polish.
  signs: { blocker: "⛔", major: "⚠\uFE0F", minor: "⚠\uFE0F", nit: "💅" },
  // Text only: the severity's name, no emoji.
  plain: { blocker: "", major: "", minor: "", nit: "" },
  conventional: { blocker: "", major: "", minor: "", nit: "" },
};

/**
 * The labels of Conventional Comments (conventionalcomments.org): a label and whether it blocks. They are the
 * convention's own words, so they are the same in every language, like a keyword.
 */
export const CONVENTIONAL_LABELS: Record<Severity, string> = {
  blocker: "issue (blocking)",
  major: "issue (blocking)",
  minor: "suggestion (non-blocking)",
  nit: "nitpick (non-blocking)",
};

/** The icons a built-in style uses; `custom` starts from crewreview's. */
export function defaultSeverityIcons(style: SeverityStyle): Record<Severity, string> {
  return ICONS[style === "custom" ? "crewreview" : style];
}

export type LabelProblem = "too-long" | "newline" | "markdown";

/** Characters that would turn a label into markup: links, HTML, code spans. */
const MARKUP = /[[\]<>`]|https?:\/\/|\]\(/i;

function checkText(text: string, max: number): LabelProblem | undefined {
  if (/[\r\n\u2028\u2029\u0000-\u001f\u007f]/.test(text)) return "newline";
  if (MARKUP.test(text)) return "markdown";
  if ([...text].length > max) return "too-long";
  return undefined;
}

/** Why an icon can't be used, or undefined when it can: at most 8 characters, one line, no links or markup. */
export function iconProblem(icon: string): LabelProblem | undefined {
  return checkText(icon.trim(), MAX_ICON_CHARS);
}

/** Why a name can't be used, or undefined when it can: at most 40 characters, one line, no links or markup. */
export function labelProblem(label: string): LabelProblem | undefined {
  return checkText(label.trim(), MAX_LABEL_CHARS);
}

const entry = z
  .object({
    icon: z.string().optional(),
    label: z.string().optional(),
  })
  .strict()
  .superRefine((e, ctx) => {
    const icon = e.icon === undefined ? undefined : iconProblem(e.icon);
    if (icon) ctx.addIssue({ code: "custom", path: ["icon"], message: `icon: ${icon}` });
    const label = e.label === undefined ? undefined : labelProblem(e.label);
    if (label) ctx.addIssue({ code: "custom", path: ["label"], message: `label: ${label}` });
  });

/** `[review.labels]` as config.toml and repos.toml hold it. Category ids are lens ids. */
export const LabelOverridesSchema = z
  .object({
    severity: z.partialRecord(z.enum(SEVERITIES), entry).optional(),
    category: z.record(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/), entry).optional(),
  })
  .strict();

/** Trim every entry and drop the empty ones, so "" means "back to the default". */
export function cleanLabels(labels: LabelOverrides | undefined): LabelOverrides {
  const tidy = (e: LabelEntry | undefined): LabelEntry | undefined => {
    const icon = e?.icon?.trim();
    const label = e?.label?.trim();
    return icon || label ? { ...(icon ? { icon } : {}), ...(label ? { label } : {}) } : undefined;
  };
  const severity: NonNullable<LabelOverrides["severity"]> = {};
  for (const s of SEVERITIES) {
    const e = tidy(labels?.severity?.[s]);
    if (e) severity[s] = e;
  }
  const category: Record<string, LabelEntry> = {};
  for (const [id, raw] of Object.entries(labels?.category ?? {})) {
    const e = tidy(raw);
    if (e) category[id] = e;
  }
  return { ...(Object.keys(severity).length ? { severity } : {}), ...(Object.keys(category).length ? { category } : {}) };
}

/** A repository's labels over the global ones, entry by entry and field by field. */
export function mergeLabels(global: LabelOverrides | undefined, repo: LabelOverrides | undefined): LabelOverrides {
  const field = (a?: LabelEntry, b?: LabelEntry): LabelEntry => ({ ...a, ...b });
  const severity: NonNullable<LabelOverrides["severity"]> = {};
  for (const s of SEVERITIES) {
    const e = field(global?.severity?.[s], repo?.severity?.[s]);
    if (e.icon !== undefined || e.label !== undefined) severity[s] = e;
  }
  const category: Record<string, LabelEntry> = {};
  for (const id of new Set([...Object.keys(global?.category ?? {}), ...Object.keys(repo?.category ?? {})])) category[id] = field(global?.category?.[id], repo?.category?.[id]);
  return cleanLabels({ severity, category });
}

export interface LabelSource {
  style: SeverityStyle;
  overrides?: LabelOverrides;
  /** The name in the comment language: `severity.blocker` translated. */
  severityName(severity: Severity): string;
  /** The category's name in the comment language, or undefined when there is no translation (a repository's own lens). */
  categoryName(id: string): string | undefined;
}

export interface Labeler {
  /** The icon in front of a severity and its name, e.g. 🔴 and "blocker". */
  severity(severity: Severity): { icon: string; label: string };
  /** A category as shown on a finding: icon (if any) and name. */
  category(id: string): { icon?: string; label: string };
  /** "🔒 Security, Tests": the categories of a finding, one line. */
  categories(ids: readonly string[]): string;
}

/** Decide how a severity or category reads in a post. Pure: the same inputs always give the same text. */
export function makeLabeler(src: LabelSource): Labeler {
  const base = defaultSeverityIcons(src.style);
  const custom = src.style === "custom";
  const severity = (s: Severity) => {
    const o = custom ? src.overrides?.severity?.[s] : undefined;
    if (src.style === "conventional") return { icon: "", label: CONVENTIONAL_LABELS[s] };
    return { icon: o?.icon?.trim() || base[s], label: o?.label?.trim() || src.severityName(s) };
  };
  const category = (id: string) => {
    const o = src.overrides?.category?.[id];
    const icon = o?.icon?.trim();
    return { ...(icon ? { icon } : {}), label: o?.label?.trim() || src.categoryName(id) || id };
  };
  return {
    severity,
    category,
    categories: (ids) =>
      ids
        .map((id) => {
          const c = category(id);
          return c.icon ? `${c.icon} ${c.label}` : c.label;
        })
        .join(", "),
  };
}
