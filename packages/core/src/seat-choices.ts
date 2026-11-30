/**
 * What a seat on a harness can be asked for. Only the harnesses whose adapters pass a model or an effort on appear
 * here, with the names the docs show; they're suggestions, since a seat may use anything the harness itself accepts.
 */
export interface SeatChoices {
  /** Model names to suggest, in the order to show them. */
  models: string[];
  /** Effort words to suggest. */
  efforts: string[];
}

const EFFORTS = ["low", "medium", "high"];

/** The harnesses that take a model or an effort, and the names worth offering. */
const CHOICES: Record<string, SeatChoices> = {
  claude: { models: ["claude-opus-5-5", "claude-sonnet-5-5", "opus", "sonnet"], efforts: EFFORTS },
  codex: { models: ["gpt-6.1-sol"], efforts: EFFORTS },
  kiro: { models: [], efforts: EFFORTS },
  "kilo-gateway": { models: ["auto-free"], efforts: EFFORTS },
};

/** The models and efforts to suggest for a seat on this harness; an agent with no known names gets neither. */
export function seatChoices(harness: string): SeatChoices {
  const found = CHOICES[harness];
  return found ? { models: [...found.models], efforts: [...found.efforts] } : { models: [], efforts: [] };
}
