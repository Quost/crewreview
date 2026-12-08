/** A small memory of answers that stay true for a while: asked again within `ttlMs`, the host isn't called. */
export class TtlCache<V> {
  private readonly entries = new Map<string, { at: number; value: V }>();
  constructor(
    private readonly ttlMs: number,
    private readonly now: () => number = Date.now,
  ) {}

  async get(key: string, load: () => Promise<V>): Promise<V> {
    const hit = this.entries.get(key);
    if (hit && this.now() - hit.at < this.ttlMs) return hit.value;
    const value = await load();
    this.entries.set(key, { at: this.now(), value });
    return value;
  }
}

/** How long the answer to "does this branch need signed commits" is kept. */
export const SIGNATURE_RULE_TTL_MS = 10 * 60_000;
