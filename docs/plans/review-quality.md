# Review quality: fewer guesses, honest trust

A plan, not yet built. It comes from three to four days of Crewreview 0.35.0 (Kiro, prompt v11) reviewing a private
Elixir/Phoenix repository, mainly two pull requests with several rounds each. The deep findings were worth it: the
author confirmed and fixed four of them in one pull request, one a real bug in a state-recovery path. The rest of what
the crew posted buried them.

## What went wrong, and where in the code

| # | Symptom on the PRs | Cause |
|---|---|---|
| 1 | Minor findings posted as "Não confirmado: perguntas", one saying "I couldn't run grep", another "I didn't open the tests folder" | With cost < 2, `verifyScope` is `"serious"` (`goals.ts:147`): minors never reach the verifier (`lens-groups.ts:74`). Low-confidence findings go to the summary as questions (`posting.ts:89`). Kiro does have `grep` and `glob` trusted (`adapters/kiro.ts:61`): the lens guessed instead of looking. |
| 2 | "Project rules read only in part" listing all 11 files, on every review | 83 KB of rules (AGENTS.md alone is 44 KB) against `GUIDELINE_CTX_ROOM = { perFile: 16_000, total: 24_000 }` (`guidelines.ts:80`). `fitGuidelines` slices each file from the top, so the tail of AGENTS.md is never seen unless a lens opens it in `./head/`. The note shows up even when no finding depended on a cut rule. |
| 3 | One re-review: three changed files "not reviewed", a finding dropped because "the lens couldn't read the file", the remaining one speculative | A failed lens gets one more run (`review.ts`, lens loop), but a lens that finishes with `coverage: "partial"` and `uncovered` files does not. The review is posted with holes. |
| 4 | "⛔ Don't trust this review alone" on a review with **no findings**, because CI was red from an unrelated dependency advisory | `trustLevel` returns `untrusted` on `ci === "red"` before looking at anything else (`trust.ts`). CI state and review quality share one headline. |
| 5 | An approval came from a delta re-review ("Focused on what changed since…"); a later review found a major that the project's own design record already required (a second code path never called the new hook) | Delta-first is on for cost ≤ 3 (`goals.ts`, `deltaFirst`). An approval can rest on a review that only read the delta, and the body doesn't say what happened to earlier findings. Not yet confirmed whether that gap existed at earlier heads: check it while building the eval case below. |
| 6 | Seven minors and a detail on one round, one about loading ~85 rows per scheduled run | No cap on minors (only on nits, `maxNits`), and no rule against performance findings without a scale that matters. |

## Phase 0: a ruler before any change

Without a measure, every change below is a guess too.

1. Write calibration cases for `crewreview evaluate` (`packages/core/src/evaluate.ts`) from real reviews. Cases describe
   someone's code, so they live in the user's config folder (`eval/`), never in this repository. Cover: the real bug the
   author confirmed (`must`, at least major); a finding about a missing test that was in fact covered outside the diff
   (`mustNot`); a "no caller" finding about code that has callers (`mustNot`); a performance finding about a list of a
   few dozen rows (`mustNot`); a gap on a second code path that the design record required (`must`, if it was already
   there at that head).
2. Run them on the current release and save the result as the baseline: recall, false positives, underrated findings,
   and the share of reviews with a failed lens or unread files.
3. Every phase below lands only if the eval doesn't get worse, and moves the number it targets.

## Phase 1: stop posting guesses (problems 1 and 6)

1. **Verify every finding that will be posted.** Change `planVerifier` so the `"serious"` scope still verifies
   minors that would become a thread; only nits past the cap stay unverified. If the cost matters, verify minors in the
   same verifier run as the majors (one run, not two). Test in `test/verifier.test.ts` and `goals` tests.
2. **Don't post unverified low-confidence findings by default.** A finding with `confidence: "low"` that the verifier
   didn't confirm goes to `leftOut` as a count ("2 questions left out, unconfirmed"), not to the summary as a question.
   Keep the current behavior behind a setting (`review.askUnconfirmed`, default off).
3. **Absence claims need a search.** In the lens prompts (`prompts.ts`) and the `tests` and `architecture` lenses:
   a finding that says something has no test, no caller or no doc must cite the search it ran (pattern and folder)
   and its result. In `verify/SKILL.md`: re-run that search; no search, or a search that finds it, means `drop`.
   Phrases like "I couldn't run grep" or "I didn't open" in a finding are a self-report of not looking: drop it in
   code (`evidence` step) and count it as `no-evidence`.
4. **Cap minors.** Add `maxMinors` next to `maxNits` (quality-driven, e.g. 3), past the cap listed in one line like
   extra nits. Blockers and majors are never capped.
5. **Performance needs a scale.** In the architecture lens: a performance finding names the input size where it hurts
   and why the code will meet it. Without that, it is a nit at most.

## Phase 2: trust says one thing (problem 4)

1. Split the headline in `trust.ts` and the post: **review confidence** (lenses, files read, verifier, size) and
   **merge readiness** (CI, open blockers and majors). CI red no longer makes the review itself "untrusted".
2. When CI is red, say which checks failed (`ci.ts` already reads them). If none of the failing checks is a test or
   lint job touching changed files, say "CI red, probably unrelated: `audit`", with no ⛔ when there are no findings.
3. The verdict doesn't change: `decideVerdict` still never approves on red CI. Only the wording and the trust level
   change. Update `trust.test.ts` and the i18n strings in all five locales.

## Phase 3: whole reviews (problems 3 and 5)

1. **Retry for coverage, not only failure.** When a lens finishes `ok` but lists changed files in `uncovered`, run a
   focused second pass on only those files (same seat, a short prompt naming them). Post "not reviewed" only if the
   second pass also leaves them out. Pure decision in `core` (`needsCoveragePass(lenses, files)`), with tests.
2. **No approval from a delta-only review.** In `decideVerdict`: if the review was delta-first, the outcome is at most
   `comment` with a new reason `delta-only`; the engine then queues a full review of the same head (cheap profiles
   only pay it once, at the end). Approve only from a full read.
3. **Say what happened to earlier findings.** The post of a re-review lists each earlier blocker, major and minor as
   fixed, still open or no longer applies, from the threads and the delta. `stillOpen` already exists for blocker and
   major (`posting.ts:95`); extend it to minors and add "fixed".

## Phase 4: rules that fit (problem 2)

1. **Rank inside files, not only between them.** Split each rules file by heading and keep the sections that mention
   the changed paths, extensions or domains first (`rankGuidelines` already ranks whole files by path). Cut whole
   sections, never mid-sentence, and list the left-out headings in `guidelines.md` so a lens knows what to open in
   `./head/`.
2. **Say "rules read in part" only when it matters.** Keep the full list in the local log; in the post, mention it
   only if a finding cites a rule file that was cut, or if the review guide itself was cut.
3. **Project side (the reviewed repository, a separate change):** the review guide (`REVIEW.md`) is the main source; slim
   `AGENTS.md` where it repeats the steering files. Remember the guide is read from the base branch, so it only counts
   after it merges (one pull request here was reviewed without it).

## Phase 5: watch it

- Add to `crewreview stats`: per repository and day, share of reviews with a failed lens, with unread files, with the
  verifier skipped, findings dropped by the verifier, and findings the author answered "won't fix" or left
  unanswered. These measure the problems above over time, not only on the eval cases.
- Re-run the Phase 0 eval on every release that touches prompts, lenses or `planVerifier`.

## Order and size

| Phase | Effort | Gain |
|---|---|---|
| 0: eval cases | half a day | a baseline; needed before the rest |
| 1: no guesses | 1–2 days | most of the noise people see |
| 2: split trust | 1 day | no false ⛔ headlines |
| 3: whole reviews | 2–3 days | approvals that cover the whole change |
| 4: rules that fit | 1–2 days | rules actually applied; a cleaner post |
| 5: stats | 1 day | knowing if it holds |

Phases 1 and 2 are independent and can ship together in one release. Phase 3.2 raises the cost of re-reviews on cheap
profiles; check the estimate in `goals.ts` (`estimateReview`) and say it in the settings page.

## Open questions

- Why did the lenses fail or leave files unread in that re-review? Timeout, stall, quota or a bad answer: the local logs
  (`crewreview report`) on the machine that ran the crew will say. That decides whether Phase 3.1 is enough, or whether
  timeouts must grow for large diffs.
- Should unconfirmed questions stay available at all (Phase 1.2), or go away?
- Should a red CI from a dependency advisory block approval, or only checks touching the change?
