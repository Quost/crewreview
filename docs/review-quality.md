# Reading the review quality numbers

`crewreview stats` and the Statistics page of the dashboard have a "Review quality" section. It is counted from the
`report.json` the crew already saves for each review, so it adds nothing to your database and works on old reviews too.
Use `crewreview stats --days 30 --repo <id>` to narrow it, and `--json` (under `quality`) to read it from a script.

Shares are of the reviews whose report could be read, whether or not the review was posted. A review that stopped
before it wrote a report counts under "failed reviews" in the Reviews section, not here. With no reviews in the period
the shares show "–", not 0%.

| Number | What it counts | What a high value means |
|---|---|---|
| With a failed lens | Reviews where at least one lens ended `failed` or `hallucinated` | A review that was not whole. Look at timeouts, quota and the harness (`crewreview report`). |
| With files no lens read | Reviews where a changed file was listed as not reviewed and no lens that finished read it | Holes in the coverage, and a "not reviewed" note in the post. |
| Verifier skipped or not run | Reviews where the verifier did not run, on purpose (the profile only verifies serious findings and there were none) or not | Findings that reached the post unchecked. A review with no findings counts here too, so read it next to the findings you posted. |
| Dropped by the verifier | Findings the verifier checked against the code and removed | The lenses guess. Rising numbers after a prompt change are a regression, falling ones an improvement. |
| Dropped, no evidence | Findings removed because they did not point at a real place in the diff | Same, caught earlier. |
| Dropped, file unread | Findings on a file their own lens said it could not read | Lenses reporting on code they did not open. |

Not shown: findings the author answered "won't fix" or left unanswered. The crew does not record how an author
answered its own threads (the attendant's "declined" counts its own decisions on other people's comments), so there is
nothing honest to count yet.

Use the per-day table to see whether a change moved a number, and the per-repository table to see where it is worse.
Days follow the daemon's time zone.

## Before each release

The statistics watch real reviews over time; `crewreview eval` measures a fixed set of cases you wrote. Re-run it
before every release that touches prompts, lenses or `planVerifier`, and compare with the last baseline: recall,
false positives and underrated findings must not get worse, and the shares above should move the way you intended.

```bash
crewreview eval            # cases from the eval/ folder in your config directory
```

## Is a lens worth running?

A lens that is off by default has to earn its place. `ux-heuristics` goes deeper than `ui` on screens, flows and
messages, and costs one more reading of the interface. To compare them on your own cases, run the cases that touch
interface files twice, with `--lens` naming one and then the other, and keep both outputs next to the baseline:

```bash
crewreview eval --case ui-missing-error-state,ui-unlabeled-icon-button --lens ui
crewreview eval --case ui-missing-error-state,ui-unlabeled-icon-button --lens ux-heuristics
```

Read recall (what it found that you planted), false positives (what it claimed that is not there) and the number of
findings per case. If the deep lens finds no more than `ui` does, or finds it with more noise, leave it off. Cases worth
having for this: a screen with no error state, an icon button with no label, a destructive action with no undo, a layout
that overflows a small window, and a form that loses its text on an error.

## The shorter review post (prompt v13)

Measured in December 2026 by rendering the saved `report.json` of the last 81 reviews on one machine (all it had) with
the 0.38.0 renderer and with the new one, same reports, same style (`crewreview`, 3 nits, 5 minors):

| | 0.38.0 | new | change |
|---|---|---|---|
| Visible words (outside folds), summary and comments | 40,266 | 26,030 | −35% |
| Visible characters | 275,961 | 188,875 | −32% |
| All words, folds included | 57,993 | 58,941 | +2% (fold titles; nothing is dropped) |
| Visible lines | 1,631 | 1,648 | +1% (a "More" fold under long findings) |
| Visible lines of the summary, median | 8 | 7 | −1 |
| Inline comments | 247 | 247 | 0 |

The comment count did not move because those reports were made with prompt v12, which had no `cause` field; merging
by cause only starts with reviews made with v13. The script is in the pull request description.
