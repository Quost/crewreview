# Lens studio: reviews you can shape, from the dashboard

A design, not yet built. Today a lens is a markdown file inside the program. You can replace it only from a repository (`.crewreview/lenses/<id>.md`), and the dashboard shows it read-only, on the Tasks page. This plan makes lenses something you pick, read, edit, upload and reset where you already work, adds a deeper design lens, and makes the economical profile the default.

## What exists today

- Seven built-in lenses in `packages/engine/lenses/*.md`. `ui.md` is a short list of checks (states, accessibility, themes, layout, text, destructive actions, consistency).
- `loadLenses` (`packages/engine/src/lenses.ts`) lets a repository replace a built-in lens or add one, read from the base branch. Nothing sits between "built in" and "this repository".
- `review.lenses` and `review.profile` are settings, and `review-style.tsx` shows them as a pick list. The lens text is not shown there.
- `GET /api/skills` returns the lenses as read-only skills; the Tasks page lists them.
- `review.profile` defaults to `standard` (`config.ts`): one agent per lens, every finding verified. `lean` runs two agents and verifies only blockers and majors.
- A repository rubric is fenced in the prompt, so it can't change the output format or the rules (`prompts.ts`, `rubricOf`).
- `ResetDialog` already lists what a reset would change, and `GET /api/settings/defaults` already serves the recommended values. Nothing resets lenses or the whole review setup.

What's missing:

- **Hidden.** You can't read, copy or edit a lens in the app, and some settings exist only in the config file.
- **One shape.** No lighter or deeper variant of a lens, and no per-person layer.
- **No way back.** Nothing says "return to what Crewreview recommends".
- **The default is the expensive one.**

## Principles

- The model proposes; code decides. Resolving which rubric wins, validating an upload and computing a reset are pure functions in `packages/core`, with tests.
- A rubric is criteria only. Every user lens is fenced exactly like a repository one. It can't change the answer format, the verdict rule or the safety rules, and the existing prompt-injection tests must run over it.
- Order of precedence: repository (base branch) > your lenses > built-in. A pull request can't change the rules it is judged by, so nothing in the head is read.
- A lens is a name plus principles, not a name alone. "Review like Don Norman" is a weak instruction. The principles go in the text, and the name is a one-line anchor. The text is written fresh (AGENTS.md). It names its sources (author, work, principle) and may carry a few short quotations that we checked against the source and attribute. The model cites the principle by name in a finding ("Nielsen, heuristic 1"), never a sentence from memory: an invented quotation in a public comment costs more than it adds.
- Nothing is deleted without a way back: edits keep the factory text one click away, and a reset keeps a backup.
- Every new string goes through `@crewreview/i18n`, in all five locales.

## The stack (ten PRs)

Each PR ships on its own and leaves `bun run check` green. They are ordered so each one only needs the ones below it.

### 1. `feat(core): a user layer for lenses`

- `packages/core/src/lens-store.ts`, pure: parse an uploaded file (optional frontmatter `name`, `title`, `applies: always | ui`, `based-on`; body is the rubric), validate (id `[a-z0-9-]`, 20,000 characters like repository lenses, non-empty, no NUL), and `resolveLenses(builtin, user, repo)` with the precedence above. Each result says where it came from and what it replaced.
- `loadLenses` reads `<CREWREVIEW_HOME>/lenses/` as the middle layer; `Lens.source` becomes `"builtin" | "user" | "repo"`.
- Built-in lenses get a `default` flag (on for the seven that run today), so a lens can exist without running.
- Tests: precedence, malformed files skipped with a reason, a user lens fenced in the prompt, injection text in a user lens can't change the output format.

### 2. `feat(engine): lens api`

- `GET /api/lenses`: id, title, source, whether it overrides something, the rubric, the factory rubric when overridden, `applies`, and whether it is on globally.
- `PUT /api/lenses/:id` (save text), `POST /api/lenses/import` (a markdown body, returns what it would create, no write until confirmed), `DELETE /api/lenses/:id` (remove yours, or revert a built-in to factory), `GET /api/lenses/:id/export`.
- Writes are atomic (temp file, rename) and capped in size. The id is checked against the same pattern as on disk, so a path can't escape the folder.
- `GET /api/skills` keeps working and shows the effective text.

### 3. `feat(cli): crewreview lens`

- `lens list`, `lens show <id>`, `lens import <file>`, `lens export <id>`, `lens edit <id>` (opens `$EDITOR` on a temp copy, saves through the same validation), `lens reset <id>`.
- Same pure code and the same errors as the API. Tests run it with a temporary `CREWREVIEW_HOME`.

### 4. `feat(lenses): a deep design lens`

- New built-in `ux-heuristics`, off by default. It is written from public principles, not copied from any book or tool: Norman (signifiers and affordances, feedback, mapping, constraints, error prevention and recovery, the gulf of execution and evaluation), Krug (people scan, don't make me think, self-evident labels and conventions, the cost of every question), Nielsen's ten heuristics, and WCAG 2.2 for what can be checked in code.
- It asks for evidence in code: the component, the state that is missing, who is hurt, what to do, and the principle it breaks, by name. Sources are listed with author and work; any quotation is short, checked by hand against the source and attributed. No taste without a user consequence.
- A test fails the build if the rubric holds a quotation without an attribution, so none gets in unchecked.
- A sibling `a11y-deep` can follow if the eval shows value; not part of this PR.
- The current `ui` lens stays the default and stays short.
- `crewreview eval` fixtures: a UI diff with a planted missing error state, an unlabeled icon button, a destructive action with no undo, a layout that overflows. We compare recall and noise of `ui` against `ux-heuristics` and keep the numbers in `docs/review-quality.md`. If the deep lens finds nothing more than `ui` does, we say so and don't ship it.

### 5. `feat(web): lens studio`

A page under Configure, **Lenses**, with a link from the review style card (`agents` group) and from the Tasks catalog.

- **Pick.** One row per lens: title, one line of what it checks, source (Built in · Yours · This repository), an on/off switch for the global default, and the same switch per repository on the repository page.
- **Read.** Selecting a lens opens its full rubric rendered as markdown, with "what it applies to" (always, or only when the change has UI files).
- **Edit here.** An editor with a character counter against the 20,000 limit, a preview, and a diff against the factory text. Saving a built-in creates "your version"; **Back to Crewreview's version** removes it. Unsaved text warns before you leave (the existing draft guard).
- **Start from one.** "Duplicate" copies any lens (a built-in, or this repository's) into a new one of yours.
- **Upload.** Drop or choose a `.md`, or paste. It shows what it would create or replace and the first lines of the text, and nothing is saved until you confirm. A file that is too large or malformed says why.
- **Export.** Download as `.md`, or copy the path to put it in `.crewreview/lenses/` for the team. A repository's own lenses show read-only here, with a note that they are edited in the repository.
- **Cost, in plain words.** Beside the switches: "This review will start N agents." It is computed from the profile and the lens set by the same `groupLenses` the engine uses, so the number can't drift.
- Accessible by construction: labels, focus order, keyboard-only editing, the status of a save announced, light and dark, empty and error states, 420×560 windows.

### 6. `feat: back to the recommended setup`

- Pure `factoryReset(scope)` in core: scopes `lenses`, `review` (profile, lens set, verifier, caps, labels) and `all`. It returns the list of changes, from and to, which the existing `ResetDialog` shows before anything happens.
- `POST /api/reset` and `crewreview reset [--lenses|--review|--all] [--yes]`. Before applying, a copy of the old config and lenses goes to `<CREWREVIEW_HOME>/backups/<timestamp>/`. Tokens and linked accounts are never part of a reset.
- A button in Settings and one on the Lenses page, each with its own scope. Undo is "restore from backup" in the same place.

### 7. `feat(core): the economical default`

- Gate: `crewreview eval` on our fixtures and a sample of real reviews, `lean` against `standard`. The result goes in `docs/review-quality.md`: recall, noise, cost in agents and time.
- If `lean` holds recall, the default `profile` becomes `lean`, and `standard` is offered as "Thorough". If it doesn't, we change `lean`'s grouping (for example a separate security agent) until it does, and say what we changed.
- Only defaults change. A stored `profile` is respected. The changelog says it plainly, and the profile picker explains each option in the Lens studio's cost line.
- If the eval can't justify it, we stop here and keep `standard`, and say that.

### 8. `feat(web): nothing hidden`

- A test that reads the config schema and a list of knobs the dashboard shows. Every key is either on a screen or on an explicit "file only, because …" list in the test. A new setting that is neither fails `bun run check`.
- The first pass moves the biggest hidden ones into the UI: the ones found by the test.
- Short help text on each control, in the words of the person using it (harness, lens, seat, attendant explained before they are used).

### 9. `docs: the dashboard, reviewed through its own lens`

- Run `ux-heuristics` and a human pass on the dashboard against Norman, Krug and Nielsen (this is also the first real use of the lens). File what it finds as issues, ordered by severity, and fix the ones that are cheap in the same PR. `docs/plans/ui-quality.md` gets a section linking the results.
- Does not block 1–8; it is the proof that the lens is useful.

### 10. `feat(post): a shorter, sharper review post`

The review a person reads on the pull request is the product. Today the visible part is long, repeats itself and mixes what to do with how the review was made. The shape follows public practice, written fresh: Google's code review guide (comment on the code, say why, one point per comment), Conventional Comments (a label and whether it blocks), and GitHub's suggested changes. Built on `renderHostReview` (`packages/engine/src/publish.ts`), so every change is a pure render over a saved `report.json`.

What a real post showed (a pull request with red CI, 6 findings, 15 checked claims):

- **Two verdicts and a repeated reason.** "Confiança: alta" and "Pronto para merge: não" are two bold statements, and the cause of the red CI is written twice ("Porque: o CI está vermelho (…)", then "Por quê: o CI não está verde").
- **Provenance mixed with warnings.** "Followed REVIEW.md", "AGENTS.md read in part", "the verifier dropped 1" sit in one list with the only lines that change how far to trust the review (files not read, a lens that failed).
- **Findings that read like essays.** Titles of 90 characters, bodies of 80 words, with the path and line written again in the prose and a second paragraph ("Por que isto foi apontado") under each.
- **Same cause, two comments.** Two stale-docs findings in the same file.
- **Fixes you can't apply.** A suggestion is a code fence inside a fold; GitHub's one-click "Commit suggestion" is not used.

Changes:

- **Header in one block:** the action first ("Not ready to merge · red CI: Quality summary, Tests and coverage"), the head reviewed, then the counts. Trust becomes one short clause, and only when it is not high. A reason that the merge line already gave is dropped from the second one, decided in code.
- **Visible = what to act on.** Files not read, a lens that failed, a diff cut short stay visible. How the review was made (guidance followed, rules read in part, findings the verifier dropped, the claims count) moves into one folded "How this was reviewed" with the footer. The claims list stays folded, failures first.
- **A shape for each finding.** Title up to 72 characters. The visible part is what is wrong, who it hurts and the fix, in three sentences or about 60 words, with the location in the comment's anchor and not in the prose. The rest folds. A pure `shapeFinding` in core folds the overflow and never truncates, and prompt v13 asks for the shape.
- **One comment per cause.** Findings the model tags with the same `cause` are merged into one that lists the places. Dedupe in core, with a test that two unrelated findings are never merged.
- **One-click fixes.** A ```` ```suggestion ```` block when the finding gives a replacement for lines inside one hunk on the right side of the diff; code checks the range and falls back to today's folded snippet when it can't.
- **Quiet styles.** Next to `crewreview`, `signs` and `custom`: `plain` (text labels, no emoji) and `conventional` (issue, suggestion, nitpick, question, with blocking or not). Shown with the existing live preview in the review style card.
- **Same words everywhere:** one term per concept in each of the five locales, checked by the translation test.
- **Tests:** a snapshot of the whole post in five languages for a clean review, one with a blocker, one with red CI and one re-review; a budget test that a typical review's visible part stays under about 12 lines before the first finding.
- **Proof:** re-render the saved reports of the last 100 reviews with the old and the new renderer and put words, lines and visible characters side by side in the pull request. If it is not shorter, it doesn't ship.

## Order and size

| PR | Depends on | Size |
|---|---|---|
| 1 core user layer | none | small |
| 2 lens api | 1 | small |
| 3 cli | 2 | small |
| 4 deep lens | 1 | small, mostly text and fixtures |
| 5 lens studio | 2, 4 | large (the page, the editor, the import flow) |
| 6 reset | 1, 2 | medium |
| 7 economical default | 4 (eval fixtures) | small in code, large in measurement |
| 8 nothing hidden | 5 | medium |
| 9 dashboard review | 4, 5 | open-ended |
| 10 shorter review post | none (can go first) | medium |

PRs 3, 4 and 6 can be reviewed in parallel once 2 is in. PR 10 touches only the post renderer, so it can ship before all of them; it is the part people see first.

## Not in this plan

- Writing to a repository from the app (a "save into the repo" button that commits). The agents never receive tokens and the orchestrator is what pushes; a change to `.crewreview/` is a protected path. Export a file instead, for now.
- A public catalog of lenses to download. Uploading a file covers sharing without a service.
- Changing the answer format, the verdict rule or the safety rules per lens. Those stay in code.

## Open questions

- Is `ux-heuristics` one lens or two (a11y apart)? The eval should decide.
- Should "Thorough" be named `standard` still, to keep stored configs valid, with only the label changing? The plan assumes yes.
- Should user lenses sync between a person's machines? Not here; the export file is the answer.
