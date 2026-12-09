import { expect, test } from "bun:test";
import { parseMarker } from "@crewreview/core";
import { createTranslator } from "@crewreview/i18n";
import { pullRequestBody, type TaskRecord } from "../src/index.ts";

const rec = {
  id: "t1",
  text: "Add a discount",
  reviewRounds: 2,
  plan: { summary: "Clamp it", steps: [{ title: "Clamp", status: "done" }], risks: ["Rounding"] },
  lastReview: { findings: 1, blocking: 0, items: [{ severity: "minor", path: "a.ts", line: 3, title: "Name" }] },
  handoffs: [{ seat: "claude" }],
} as unknown as TaskRecord;

test("the description of a crew pull request is in the comment language, with the same marker", () => {
  const en = pullRequestBody(rec, "1.0.0");
  expect(en).toContain("### Plan");
  expect(en).toContain("### Self-review\n\n1 finding in the last round, 0 blocking, after 2 rounds.");
  expect(en).toContain("Planned, built and self-reviewed by Crewreview 1.0.0's crew (claude). Merging stays with a person.");
  const pt = pullRequestBody(rec, "1.0.0", createTranslator("pt-BR"));
  expect(pt).toContain("### Plano");
  expect(pt).toContain("### Riscos");
  expect(pt).toContain("### Autorrevisão\n\n1 achado na última rodada, 0 bloqueando, depois de 2 rodadas.");
  expect(pt).toContain("- menor · `a.ts:3` Name");
  expect(pt).toContain("O merge fica com uma pessoa.");
  expect(parseMarker(pt)).toEqual(parseMarker(en));
});
