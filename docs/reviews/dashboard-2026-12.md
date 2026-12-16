# The dashboard, reviewed through its own lens (December 2026)

The first real use of `ux-heuristics`: each page of `apps/web/src/pages/` was reviewed as if it were a new change, with the
`ui` and `ux-heuristics` lenses together, by the local review (`crewreview local --lens ux-heuristics,ui`). The rest of
`apps/web/src/` was in the tree, so the agents could follow what each page uses. Reviewing the whole web app as one
change did not work: both lenses said `coverage: partial` and listed 8 to 45 files they couldn't read, so the reviews
were redone one page at a time, which every lens finished reading.

Then a person checked each finding against the code. "Fixed" means fixed in this pull request. The rest are below,
most severe first, to be filed as issues.

## Fixed here

| Severity | Where | What | Principle |
|---|---|---|---|
| major | Repositories, Settings, review style | Switches were announced as only "On" or "Off", with no name. `Toggle` takes a `name` now, and every switch whose visible label is On or Off gets the setting's name; they are also `role="switch"`. | WCAG 4.1.2 Name, Role, Value |
| minor | Inbox | Discard threw away what the crew prepared with one click. It asks first now. | Norman, error prevention; Nielsen 3, user control |
| minor | Inbox | Approve was enabled before the item's detail had loaded, so you could publish what you hadn't seen. It waits now, and says why. | Nielsen 1, visibility of system status |
| minor | Team | Every seat's Remove button had the same name. Each one now names its seat. | WCAG 2.4.6 Headings and Labels |
| minor | Team | Clearing a seat's name to type a new one took the seat out of every job. The jobs keep it while the field is empty. | Norman, error prevention |
| minor | Now | An agent's state was announced as the raw code (`ok`, `failed`). It is translated now. | Nielsen 2, match with the real world |
| minor | Lenses | Cancel in the editor didn't throw away the edits. It does now. | Nielsen 3, user control |
| minor | Stats | The daily quality table was titled "Day", its column name. It says "Per day" now. | Nielsen 4, consistency |
| nit | Inbox | "Changed:" was built with an empty placeholder and the list put after it, which breaks in a language where the list goes first. The list goes in the placeholder now. | Whole sentences for translation |

## To file

| Severity | Where | What | Principle |
|---|---|---|---|
| minor | Repositories, Pull requests, Setup | Why a button is disabled is only in its `title` tooltip, which touch screens and many screen readers don't show. | WCAG 1.3.1; Nielsen 1 |
| minor | Repositories | Text settings save on blur or Enter, with no saved or error cue next to them. | Nielsen 1 |
| minor | Pull requests, Reviews, Account | A raw error string from the daemon is shown as is, and the per-repository error on Pull requests has no retry. | Nielsen 9, help users recover from errors |
| minor | Setup | Error and success notices are not in a live region, so a screen reader doesn't hear them. | WCAG 4.1.3 Status Messages |
| minor | Limits | Today's usage has no loading or error state; it is just missing until it loads. | Nielsen 1 |
| minor | Stats | After a filter change, the old numbers stay with no loading cue. | Nielsen 1 |
| minor | Account | The tabs use `role="tab"` without tab panels or arrow keys. | WAI-ARIA tabs pattern |
| minor | Tasks | Approving a step that opens a pull request has no confirmation. | Norman, error prevention |
| minor | Team | A bad seat name is reported for the form, not on the field that has it. | WCAG 3.3.1 Error Identification |
| nit | Pull requests | Dismissing a blocked item has no undo or message; chain links say only `#N`. | Nielsen 3; WCAG 2.4.4 |
| nit | History | Copy and Save stay enabled with an empty history; a long failure reason is only in a tooltip. | Nielsen 1 |
| nit | Account | A placeholder in the link form is English in every language. | Nielsen 4, consistency |
| nit | Limits | A harness that isn't installed leaves its capability cells empty; a screen reader reads nothing there. | WCAG 1.3.1 |
| nit | Reviews | Cancelling a running review has no confirmation. | Norman, error prevention |

Every finding the agents made was checked against the code; none turned out wrong.
