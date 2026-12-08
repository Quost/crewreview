import { parseStatsDays } from "@crewreview/core";
import { readStats, renderStats } from "@crewreview/engine";
import { openStore, type Ctx } from "../ctx.ts";

/** `crewreview stats [--days N|all] [--repo id] [--json]`: what the crew did, read from its own database. */
export async function stats(c: Ctx, o: { days?: string; repo?: string; json: boolean }): Promise<number> {
  const days = o.days === undefined ? 7 : parseStatsDays(o.days);
  if (days === undefined) return (c.err(c.t.t("error.statsDays")), 2);
  const store = openStore(c);
  try {
    const s = readStats(store, c.config, { days, repo: o.repo });
    c.out(o.json ? JSON.stringify(s, null, 2) : renderStats(s, c.t, c.style));
    return 0;
  } finally {
    store.close();
  }
}
