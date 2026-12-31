# Public review benchmarks

Proposed workstream. The targets below are hypotheses. We have no comparative results yet.

**Decision to make:** When does a crew catch more important defects than one agent using the same
model, and what does each additional confirmed finding cost in time, money and reviewer attention?

Start with [review quality](review-quality.md) and the existing
[`crewreview evaluate` scorer](../../packages/core/src/evaluate.ts). Keep personal calibration
cases in the user's config directory. Publish only original, synthetic examples and sanitized results.

## First 30 days

1. **Week 1 — Pilot.** Build ten pairs of small pull requests. Each pair contains one defect and
   its corrected counterpart. For example, retry a timed-out job after it already wrote its output.
   The buggy version appends twice. The control reuses the completed result. Keep the regression
   test and answer key outside the checkout seen by the reviewer. Pin base and head commits.
2. **Week 2 — Baseline.** Run the same changes through a single agent and Crewreview with that
   agent. Compare default settings and matched budgets separately. Repeat each configuration
   three times. Record timeouts, partial reviews and failures alongside completed reviews.
3. **Week 3 — Improve one thing at a time.** Measure the effect of independent verification,
   evidence requirements, deduplication, and incremental versus full reviews. Include a second
   commit where a previous finding persists. Check whether a later review overlooks it.
   Test repository conventions and previously dismissed feedback on separate cases.
4. **Week 4 — Publish a pilot report.** Include misses, false alarms, sample sizes and uncertainty.
   Use the largest observed failure category to choose the next engineering task. Expand to
   100 PRs across TypeScript, Python, Elixir, Kotlin and Dart. Reserve 20 unseen PRs for a final
   comparison, keeping related pairs together. Replace the holdout after revealing its answers.

## Fair comparisons

Compare Codex and Claude Code alone with their respective crews first. Add CodeRabbit and Greptile
where authorized and supported. Use isolated repositories with identical diffs and no previous
review comments. Record the product tier, release, model, prompt version, settings, repository
context, warm-up time, run date and limits. Mark unavailable configurations explicitly.

Use `must`, `mustNot` and severity thresholds for regression checks. Keyword matches can miss a
paraphrase or reward a wrong explanation. Have two reviewers independently label findings without
tool names, resolve disagreements against the regression test and record the rationale. Credit
valid unexpected defects and update the answer key for every tool before comparing scores.

## Scorecard

| Measure | How to count it | Initial target |
|---|---|---|
| Precision | Confirmed distinct findings / all distinct findings | ≥ 90% |
| Critical recall | Critical defects found at the required severity / known critical defects | ≥ 95% |
| Duplicate rate | Redundant comments / all finding comments | < 2% |
| Small PR latency | Median wall time for ≤ 100 changed lines, with p95 alongside | < 2 minutes |
| Setup | Median time from fresh install to first successful review with agent credentials ready | < 3 minutes |

Report zero denominators as unavailable. Show raw counts and per-language results. Include the
share of clean controls that triggered false alarms. Count missed defects on failed runs. For
suggested fixes, report how many pass the regression test and existing suite in an isolated copy.
Separate metered costs, subscription fees and token usage. Missing usage data is unknown.

## Release checklist

- Version the cases, scoring rules and run instructions. Provide a small offline scoring example.
- Run deterministic scoring tests in CI. Keep paid executions manual with an explicit budget.
- Rerun the public suite per release. Archive the manifest, sanitized outputs and adjudications.
- Publish the methodology and versioned results at the proposed `/benchmarks` page, with links
  to reproducible cases. Distinguish historical results from current runs and disclose regressions.
