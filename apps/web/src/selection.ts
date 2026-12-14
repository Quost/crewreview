// Which item a list selects after one is acted on, and how the selection shows in the address.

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

/** The address hash with `item=<id>` set, or removed when there is none, keeping the page and other parameters. */
export function hashWithItem(hash: string, id: string | undefined): string {
  const raw = hash.replace(/^#/, "");
  const q = raw.search(/[?&]/);
  const path = q < 0 ? raw : raw.slice(0, q);
  const params = new URLSearchParams(q < 0 ? "" : raw.slice(q + 1));
  if (id) params.set("item", id);
  else params.delete("item");
  const query = params.toString();
  return `#${path}${query ? `?${query}` : ""}`;
}
