/**
 * What a seat on a harness can be asked for. Only the harnesses whose adapters pass a model or an effort on appear
 * here, with the names the docs show; they're suggestions, since a seat may use anything the harness itself accepts.
 */
export interface SeatChoices {
  /** Model names to suggest, in the order to show them. */
  models: string[];
  /** Effort words to suggest, in the order to show them. */
  efforts: string[];
}

/**
 * Every effort word a harness below takes, shallowest first. The dashboard labels each of them in the reader's
 * language, so a word here without a label would show up in English.
 */
export const EFFORT_LEVELS = ["minimal", "low", "medium", "high", "xhigh", "max", "ultra"] as const;
export type EffortLevel = (typeof EFFORT_LEVELS)[number];

/** What Claude Code and Kiro CLI name: their `--effort` takes these five, as far as the model does. */
const COMMON: EffortLevel[] = ["low", "medium", "high", "xhigh", "max"];

/** The harnesses that take a model or an effort, and the names worth offering. */
const CHOICES: Record<string, SeatChoices> = {
  claude: { models: ["claude-opus-5-5", "claude-sonnet-5-5", "opus", "sonnet"], efforts: COMMON },
  // Codex's model_reasoning_effort also names minimal and ultra; a model that lacks a level rejects the run.
  codex: { models: ["gpt-6.1-sol"], efforts: ["minimal", ...COMMON, "ultra"] },
  kiro: { models: [], efforts: COMMON },
  "kilo-gateway": { models: ["auto-free"], efforts: ["low", "medium", "high"] },
};

/** The models and efforts to suggest for a seat on this harness; an agent with no known names gets neither. */
export function seatChoices(harness: string): SeatChoices {
  const found = CHOICES[harness];
  return found ? { models: [...found.models], efforts: [...found.efforts] } : { models: [], efforts: [] };
}
