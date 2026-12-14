// Which item a list selects after one is acted on.

/**
 * After acting on `acted`: the same item if it is still in the list (the action failed or the item stays), else the
 * one that came after it, else the one before it, else the first one left.
 */
export function nextAfter(before: readonly string[], acted: string, after: readonly string[]): string | undefined {
  if (after.includes(acted)) return acted;
  const left = new Set(after);
  const i = before.indexOf(acted);
  if (i >= 0) {
    for (let j = i + 1; j < before.length; j++) if (left.has(before[j]!)) return before[j];
    for (let j = i - 1; j >= 0; j--) if (left.has(before[j]!)) return before[j];
  }
  return after[0];
}
