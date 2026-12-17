# Changelog

Notable changes to Crewreview. The format follows [Keep a Changelog](https://keepachangelog.com), and versions follow [Semantic Versioning](https://semver.org).

## Unreleased

## 0.40.2 — 2026-12-17

### Fixed

- **Crewreview slows down when GitHub asks it to.** GitHub limits how much an account may write in a short time, on
  top of the hourly quota. When a round answered several pull requests at once, replies came back as `422 Validation
  Failed` (`abuse`), were read as an ordinary failure, and were tried again at the next check, which kept the account
  blocked. Now an account's writes go out one at a time, a second apart. When the host says to slow down (a 422 with
  `abuse`, a 403 or 429 that names a secondary limit, or a `Retry-After`), every write of that account pauses for a
  minute, then twice as long each time up to half an hour, or as long as `Retry-After` says. Reads go on. The log says
  when posting resumes, and no comment loses an attempt meanwhile.

## 0.40.1 — 2026-12-17

_Tagged, but its release was never published (the macOS signing job got no runner). Everything in it ships in 0.40.2._

### Fixed

- **A pull request on top of a stack no longer waits for ever for the one below it.** The pull request below leads and
  the ones above wait while it has work in flight. But a pull request at the bottom that gets a new round every few
  minutes (a reviewer answers each push, CI runs, another round) held the ones above for hours, with their reviews
  unanswered and nothing said. Now a pull request waits at most `attend.stackPatience` (20 minutes by default, in the
  settings) and is answered anyway; the wait then starts over. The log says when one is waiting and for which pull
  request. A colleague's pull request you can't push to is also said as such, not as "settling".

## 0.40.0 — 2026-12-16

_Tagged, but its release was never published (the macOS build jobs got no runner). Everything in it ships in 0.40.1._

### Added

- **Answer reviews on a colleague's pull request, if you choose to.** `attend.authors` (`mine`, `all` or `others`) was
  in the settings file but only partly wired: the daemon skipped every pull request that wasn't yours. It works now, and
  you set it with `crewreview repo set <id> --attend-authors all` or in the repository's settings in the dashboard.
  It is off by default. On a colleague's pull request the attendant needs your push rights on the repository, and it
  never pushes or replies by itself: what it prepares waits in the inbox for you, even when the mode is `auto`. Auto-merge
  still only touches your own. A pull request from a fork is still left alone.

## 0.39.0 — 2026-12-16

### Added

- **A local API for lenses.** `GET /api/lenses` lists every lens in use and which of them the review runs. `PUT
  /api/lenses/:id` keeps a lens, or your version of a built-in one; saving a built-in lens with its own text goes back
  to Crewreview's version. `DELETE` removes yours. `POST /api/lenses/import` shows what an uploaded `.md` would create
  or replace and writes it only when you confirm. `GET /api/lenses/:id/export` and `POST /api/lenses/:id/duplicate`
  hand a lens out or copy it. Text is checked as it is read back and capped at 20,000 characters; files are written
  atomically. The skills catalog shows the text in use. (0.38.0 listed this, but it ships now.)
- **`crewreview lens`.** `list`, `show <id>`, `on <id>` and `off <id>` (which lenses the review runs), `import <file>`
  (shows what it would create or replace; `--yes` saves), `export <id>`, `edit <id>` (opens `$VISUAL` or `$EDITOR` on a
  copy and saves through the same checks, keeping your text if it is refused), `copy <from> <to>` and `reset <id>`.
  They work on files, so the daemon doesn't need to run. (0.38.0 listed this, but it ships now.)
- **A deeper design lens, `ux-heuristics`.** It reads interface changes through Norman's *The Design of Everyday
  Things*, Krug's *Don't Make Me Think*, Nielsen's ten heuristics and WCAG 2.2, and names the principle in each finding.
  It is off by default: turn it on in `review.lenses` (`crewreview lens on ux-heuristics`). On planted-defect fixtures
  it found as much as `ui` with fewer small findings (`docs/review-quality.md`). (0.38.0 listed this, but it ships now.)
- **A Lenses page in the dashboard.** Switch each lens on or off, read its rubric, edit it with a character counter and
  a diff against Crewreview's text, go back to Crewreview's version, duplicate, export, or upload a `.md` and see what
  it would create before anything is saved. It says how many agents a review will start with the lenses and profile
  you have.
- **Back to the recommended setup.** `crewreview reset --lenses | --review | --all` shows what would change and applies
  it with `--yes`; `--undo` puts the last copy back. The dashboard does the same from Settings and from the Lenses
  page. A copy of `config.toml` and your lenses is kept first, under the data folder; tokens and accounts are never
  part of it.
- **Eight settings that were only in the file now have a screen,** each with help: approve only a trusted review,
  approve only after the double-check, the largest change it approves, asking about unconfirmed findings, the time
  limit of each check command, task turns, self-review rounds, and installing updates by itself. A test now fails when
  a new setting has no screen and no reason to be file only.
- **Run an agent without the read-only proof, if you choose to.** `harness.unproven` lists agents you allow to review
  although they haven't passed, or failed, the proof on this machine. The harnesses table asks first, with a warning
  you confirm, and marks the agent in red; `crewreview doctor` and every CLI run say so too. It covers reading only:
  writing still needs the write proof, and an agent with no read-only lock is never allowed.
- **Planted-defect fixtures for the review itself.** `bun scripts/eval-fixtures.ts` reviews the changes in
  `eval/fixtures/` for real and scores them like `crewreview eval`. The agents it starts get a home of their own,
  with no MCP servers, steering or skills from yours.

### Changed

- **A shorter review post.** One block on top says whether it can merge and why, the commit reviewed, and how far to
  trust the review only when not fully; a reason given there isn't said again. How the review was made folds away. A
  finding shows a title of up to 72 characters and its first three sentences or so, with the rest folded word for
  word. Findings with one cause in one file are one comment that lists the places, and a fix for exactly the commented
  line is a one-click suggestion. Two new severity styles: `plain` (no emoji) and `conventional` (Conventional
  Comments labels). Re-rendering the last 81 saved reviews with the new post cut the visible words by 35%. Prompt v13.
- **The default review profile stays `standard`.** `lean` matched it on small fixtures at a third of the agents, but
  found less on real pull requests; the numbers are in `docs/review-quality.md`.

### Fixed

- **Dashboard switches are announced by name,** not only as "On" or "Off". Discarding an inbox item asks first,
  approving waits until the item has loaded, each seat's remove button names its seat, clearing a seat's name no longer
  drops it from its jobs, and an agent's state is read out in your language. The rest of what the dashboard review
  found is in #148.
- **No slow regular expressions on lens or finding text** from an upload or a model.
- **The desktop app builds with tauri 2.13,** which replaced the tray's template-icon call.

## 0.38.0 — 2026-12-16

### Added

- **Your own lenses.** A lens you keep in `lenses/` next to your config file (`<id>.md`, with an optional frontmatter
  for `title`, `applies` and `based-on`) replaces the built-in one of the same name or adds a new one, behind a
  repository's own. It is fenced in the prompt as criteria only, like a repository's, and a file that doesn't parse is
  skipped and reported instead of half-used.

### Fixed

- **A review that skipped the verifier on purpose no longer says "the verifier didn't run".** In the lean and solo
  styles, nits past the cap go out unverified. Such a review is still partial and never approves, but it now says
  "not verified: only nits, which aren't checked past the cap". A verifier that failed keeps the old wording.
- **A run GitHub Actions cancelled no longer turns CI red.** When a push or a re-run replaces a workflow run, the
  cancelled run's jobs stay on the commit, and a summary job that runs regardless fails in seconds. Crewreview read
  that as red CI and only commented on a clean review while the new run was still testing. Jobs of a run that a newer
  run of the same workflow replaced on the same commit are now left out, so CI reads as running and the crew waits.

## 0.37.0 — 2026-12-14

### Added

- **The local API can approve a review with edits, preview the post, show the code around a finding and keep
  feedback.** For the dashboard's coming review workflow. Approving from the inbox (`POST /api/inbox/:id/approve`)
  takes optional edits: findings to drop, and a finding's title, body or severity to change. The verdict and the trust
  seal are decided again by the same rules from what's left; the request can't set them. Edited text is plain text,
  redacted and capped like what a model writes. `POST /api/inbox/:id/preview` returns exactly what approving would
  post (summary, inline comments and verdict), rendered by the same code as the real post. `GET
  /api/findings/:id/:finding/context` returns the lines around a finding at the reviewed commit from the crew's own
  mirror, with a link to the line on GitHub or GitLab. You can mark a finding useful or noise; the database keeps it on
  this machine only, the inbox and history show it, and `GET /api/feedback` counts it per lens and per harness. `GET
  /api/agents/:id/events` returns the recent steps of a running or recently finished agent (tools, messages cut
  short, status, start and end, redacted), and the dashboard's live connection pushes each tool call as it happens.
  Approving without edits works as before.

### Fixed

- **Crews of several people on one pull request now complement each other.** A teammate's comment-only review no
  longer keeps your crew from reviewing the same commit when yours can approve (approving on, and you aren't the
  author). Before, whoever posted first covered the commit for everyone, so a crew with approving off could leave the
  pull request with no approval. A teammate's approval or change request still covers the commit, and so does any
  review when your crew can't approve.

### Changed

- **The dashboard keeps your place in the address, and Back works.** The open inbox item (`#/inbox/r12`), task
  (`#/tasks/<id>`), repository (`#/repos/<id>`) and history entry (`#/history/<id>`) each have an address, so a reload
  or a shared link lands on them, and Back and Forward step through what you opened. Old `#/inbox?item=` links still
  work. The review queue's filter and the statistics' period and repository are kept in the address too.
- **Pages open at once and refresh only when something changed.** What a page read is kept: coming back shows it
  right away and refreshes in the background, and two places that need the same list ask the crew once. Lists are read
  again when the crew says they changed, so the review queue no longer asks every 30 seconds. Times such as "5 minutes
  ago" keep themselves fresh without redrawing the whole page every second.
- **Results of actions show in a corner message instead of pushing the page down.** Successes leave by themselves;
  errors stay until you close them. While the crew can't be reached, a banner says so and actions are off, with the
  reason on each button. Lists that are loading show their shape instead of "Loading…".
- **Failures that looked like nothing now say so:** the preview of how comments look, the second account's sign-in check,
  the statistics, the review style, the agents table and the team page show what went wrong and offer to try again,
  and a repository setting the crew refused switches back with the reason.

## 0.36.0 — 2026-12-13

### Changed

- **Project rules are fitted by section, and the post says "rules read in part" only when it matters.** A long
  `AGENTS.md` or steering file used to lose its tail. Now it is split at its headings: the sections that mention the
  changed paths, file types or words come first, then the rest in order while room lasts. Only whole sections are cut,
  and `guidelines.md` lists the headings left out so a lens knows what to open in `./head/`. Files without headings are
  cut as before. The posted review names a cut rules file only when a finding or rule check cites it, or when the
  review guide itself was cut; the local report still lists every cut.
- **A red CI no longer makes the review itself "untrusted".** The summary now has two lines: review confidence (lenses,
  files read, verifier, size) and merge readiness (CI, open blockers and majors). When CI is red it names the failed
  checks, and if all of them look like an audit or scan (not a test, lint or build job) it says CI is probably
  unrelated, with no blocking headline when there are no findings. A red CI still never gets an approval.
### Added

- **Review quality on the statistics page and in `crewreview stats`.** A new section shows, overall, per repository and per
  day, how many reviews had a failed lens, had changed files no lens read, or ran without the verifier, plus the findings
  the verifier dropped and those dropped for lack of evidence or an unread file. It is counted from the reports the
  crew already saves, with no new data. Findings the author declined or left unanswered are not recorded yet, so they
  are not shown. `--json` has the same numbers under `quality`. The docs say how to read them and to re-run
  `crewreview evaluate` before a release that touches prompts, lenses or the verifier plan.
- **Reviews cover every changed file and approve only from a full read.** A lens that finishes but lists changed files
  as not read now gets one focused second pass on just those files (same seat); a file is posted as "not reviewed"
  only if that pass leaves it out too. A re-review that started from what changed since the last one (delta-first)
  no longer approves: it comments with the new reason "delta-only", and when that was all that kept it from
  approving, the same commit gets one full review right after, so approval comes from a full read. The cost estimate
  and the delta-first setting say so. A re-review post now lists each earlier blocker, major and minor as fixed,
  still open or no longer applies, decided from the threads, the delta and the new findings, not by the model.
- **Fewer guesses in a review.** Everything that gets its own comment is now double-checked by the verifier, minors
  included, in the same run as the majors (`review.verifyScope = "serious"` used to skip minors; only nits past
  `maxNits` stay unchecked now, and its cost estimate reflects the extra work). A finding the lens marked low
  confidence that the verifier did not confirm is no longer posted as a question: it is left out and counted in the
  summary. Set `review.askUnconfirmed = true` to get the old questions back.
- **Minors are capped.** New `review.maxMinors` (3 to 5 by quality; also a repository setting and a dashboard knob):
  minors past it are listed in one folded summary line, like extra nits. Blockers and majors are never capped.
- **A finding that says nothing has a test, a caller or a doc must show the search.** The lens rubrics ask for the
  pattern, the folder and the result, and the verifier repeats the search and drops the finding when it is missing or
  finds the thing. A finding that admits it did not look ("I couldn't run grep", "não abri", "no pude abrir") is
  dropped by code and counted as no evidence. A performance finding must name the input size where it hurts and why
  the code will meet it, or it is a nit at most.

### Fixed

- **The dashboard says when something didn't load, instead of showing an empty page.** The Inbox, History, Pull
  requests and Tasks pages, an inbox item's details, the skills list and the setup checks show what went wrong with a
  Try again button; the Tasks page also says when there are no tasks yet. A check that didn't start and a repository
  that wasn't removed now say so. Removing a repository and cancelling a task ask in the dashboard's own dialog.
- **The inbox keeps your place.** After you approve or discard an item, the next one opens (or the previous one, if it
  was the last), not the top of the list, and the address keeps the open item so a reload lands on it.
- **Easier to read and to use with a keyboard or a screen reader.** In the dark theme, primary buttons, nav badges and
  the logo use dark text on the light accent (it was 3:1); muted text and the borders of inputs and switches meet WCAG
  AA; every animation and transition stops with "reduce motion"; action messages are announced; nav badges read as
  "3 waiting on you" or "2 running".
- **Small windows and long words.** Settings fields wrap instead of overflowing at the desktop app's smallest size, and
  long paths or tokens in findings and the activity log break instead of widening the page. Added lines in an answer's
  diff look like removed ones again (a form style made each one a block).
- **Clearer first run.** The setup page shows how to install an agent that's missing and what to run when no git host
  is signed in, and its introduction counts its steps correctly.

## 0.35.0 — 2026-12-09

### Added

- **The dashboard warns before you lose unsaved changes, and can reset settings to the recommended defaults.** Forms
  with a draft (Settings, Review style, How comments look, Team, and a repository's account, style and labels) show an
  "Unsaved changes" mark next to their Save button. Leaving the page asks with a dialog (Save and leave, Discard, or
  Stay; Esc stays), and closing or reloading the tab asks the browser to confirm. Each section of the Settings page,
  the review style, How comments look and each repository has a "Reset to recommended defaults" button. It lists what
  will change (current value to default) and then only fills in the form: nothing is saved until you save. For a
  repository it means following the global setting everywhere; its account, pause and organization filters stay. The
  Settings page also has "Reset everything to recommended". The defaults come from the new `GET /api/settings/defaults`.

## 0.34.0 — 2026-12-09

### Added

- **A simple way to set how the crew reviews.** The Limits page has a new Review style card. Pick a ready-made style
  (Thorough, the default and today's behavior; Balanced; Lean, which keeps every area but costs about 40% of a
  thorough review; Minimal, the cheapest) or move three sliders: cost, depth and quality, and speed. The crew sets
  the knobs underneath (how many agents read the change, which areas, what the verifier checks, how much context each
  agent gets, whether a re-review starts from what changed, comment limits, parallel reviews, agents at once and
  time limits) and shows what to expect: agent runs, relative cost, minutes and pull requests per hour. Advanced mode
  starts from those values and lets you change each one, marks what you changed by hand as Custom, and offers to go
  back to the style. In `config.toml` it is `[review.goals]` (`preset`, or `cost`, `quality`, `speed` from 0 to 4); a
  value you write yourself always wins over the style's. Each repository can follow the global style or have its own
  (`[repo.review.goals]` and its own knobs). New knobs: `review.verifyScope`, `review.deltaFirst`, `review.context`.
- **Limits on inline comments.** `review.threads` (`total`, `major`, `minor`, also per repository) caps how many
  findings get their own comment on a line, most serious first; blockers are never capped. The rest are counted in one
  line of the summary. The default is no limit, so everything that matters is still posted.
- **Reviews run in parallel.** `schedule.parallelReviews` (1 to 8, default 2, also on the Settings page) sets how many
  pull requests are reviewed at once; they still start in queue order. `limits.maxConcurrentAgents` now caps the review
  agents (lenses and verifiers) of the whole crew together, so reviews side by side share it instead of each taking
  that many.
- **More ways to decide what gets reviewed.** `ci` (`any`, `not-failing`, `passing`), `conflicts` (`review`, `skip`)
  and `trigger` (`all`, `asked`, with `askLabel`, default `crewreview`) under `[review]`, and per repository under
  `[repo.review]`. A pull request left out says why: "CI is failing", "has merge conflicts" or "nobody asked the crew".
- **A review queue in the dashboard.** The new Reviews page lists the open pull requests of every repository with review
  on: which ones the crew is reviewing, which wait and in what order, which it already reviewed (with a link to the
  result) and which it skips, each with the reason in plain words ("nobody asked: request a review from @crew or add the
  label `crewreview`") and when it looks at it again. From there you can review one now (it skips only the waits:
  settling, CI running, not asked, too many failures), keep the crew off a pull request, or cancel a running review. The
  answer comes from `GET /api/reviews` and uses the same decision as the daemon.
- **Review criteria in the dashboard.** The Harnesses & limits page has a Review criteria section (who is asked for,
  CI, conflicts, ask label, settle time, CI wait, failed tries, order, parallel reviews), and each repository sets its
  own CI, conflicts, trigger and ask label, or follows the global ones, plus drafts, bots and target branches.
- **Show the crew as a reviewer.** `review.requestSelf` (`off` by default, `on-start`, `on-queue`), also per repository,
  makes the crew add its own account to the pull request's requested reviewers, so people see it is on it: when it starts
  the review, or as soon as it sees the new commit. Once per commit, done by Crewreview and never by an agent (GitHub
  `requested_reviewers`, GitLab `reviewers`, keeping the ones already there).
- **Who is asked to look again.** After the attendant answers, a repository can ask the reviewers who commented (as
  before), everyone who reviewed (`attend.reReviewWho = "all"`), or nobody (`attend.reReview = false`). Both are in the
  repository's settings now, with a plain-language hint.
- **How comments look.** `review.severityStyle = "custom"` plus `[review.labels]` set the icon and name of each severity
  (`[review.labels.severity.blocker] icon = "🛑", label = "Must fix"`) and of each category, the lens shown on a finding
  (`[review.labels.category.security] icon = "🔒"`). An icon has at most 8 characters and a name at most 40, on one line,
  with no links. Names are translated into the comment language unless set; categories were English ids before. A
  repository overrides single entries under `[repo.review.labels]`. The Settings page and each repository have a "How
  comments look" section with a live preview. Changing icons or names never affects how Crewreview recognizes its own
  comments: the hidden markers don't depend on them.
- **Stricter translation checks.** `check:l10n` now needs a text for every status, skip reason, verdict and trust reason,
  step state, lens and label style, and flags a translation that is still the English text unless it is a listed term.

### Fixed

- **Two reviews of the same repository at once no longer collide in git.** Fetches and checkouts into
  Crewreview's copy of a repository take turns, so a second review running beside the first doesn't fail on git's
  ref locks.
- **Texts that were still in English.** The description of a pull request the crew opens (plan, risks, self-review,
  footer) follows the comment language; a cancelled run no longer shows `web.status.cancelled` in History; the steps of
  a task and the roles on the Team page are read out in your language; the categories on findings (Correctness,
  Security, Contracts, Docs…) are translated; "Polish loop", "Config", "Handoffs" and the balance label are translated
  in pt-BR, es, de and zh-CN where they were not; and the "no report", "already being posted" and "nothing to publish"
  messages go through the translations.
- **The desktop app's report and links work.** The History page now has "Copy report" (to paste into an AI) and
  "Save report" (writes into your Downloads folder, never overwriting, and shows the path); the old download did
  nothing in the app. Links to other sites open in your browser from the desktop app, and look like links with an
  "opens in your browser" icon. The Pull requests page now says it is about answering reviews on your own pull
  requests, with a tooltip on every button, and the review and answer labels say what they are about.
- **Cheaper reviews: the `lean` and `solo` profiles.** `lean` runs two agents (code: correctness, contracts, security,
  tests; design: architecture, ui, docs) instead of one per lens, and `solo` runs one agent for every lens. Both run the
  verifier only when a finding is a blocker or major, and on a re-review they start from the changes since the last
  one. Pick them in Settings or per repository; the default stays `standard`.

### Changed

- The project rules, the callers, the docs and the history that agents read are capped (rules at 24 KB, nearest the
  changed files first); what is left out is named, with where to read it in `./head/`. This applies to every profile.
- **Review and answer durations on the Statistics page.** Time from the start of a review to the agents finishing,
  the wait from first seeing a commit to the review starting, the lead time to the post, and the same for answers:
  count, average, median, 90th percentile, shortest and longest (with the pull request of each), for the chosen period
  and repository. Two charts (reviews and answers per day with the median review time, and a histogram of review
  times), agent runs and agent minutes per review, and the same numbers in `crewreview stats` and the technical
  report. The store now keeps when the agents finished; older runs are measured to their last update.

## 0.33.0 — 2026-12-08

### Added

- **A technical report to paste into an AI.** `crewreview report` (and a "Download technical report" button on the
  History page) writes one local Markdown file, with a JSON appendix, that says what Crewreview is and how to read it,
  then gives: version, system and harness versions with their conformance results; your configuration with secrets,
  tokens and environment values removed; the linked repositories and their settings; the last days' reviews and
  answers by status; failures grouped by kind (timeout, stalled, quota, sign-in, crash, parse, git, host) with the
  median and 90th percentile of each agent's run time and the most frequent error lines; items left to you or given up,
  skips, CI-round caps and auto-merge refusals; and the last 300 lines of `daemon.log`. `--days` (1 to 90, default 7),
  `--repo` and `--out` choose the window, one repository and the file. Text written by other people or programs is
  fenced and marked as data, never as instructions, and secrets, your home folder and Crewreview's own folders are
  hidden. It never includes diffs, source code, pull request titles or bodies, or comment text. The file is private to
  you (mode 600) and nothing is sent anywhere.
  Run errors and log lines can still carry short excerpts of what a command or a server printed, cleaned the same way
  and cut to a few hundred characters, so read the file before you share it. Commands in the configuration show only
  the program and the names of their flags. The whole file stays under 400 KB, and long lists say how many entries were
  left out.
- **A Statistics page and `crewreview stats`.** See what the crew did over today, 7 days, 30 days or all time, for
  one repository or all: pull requests reviewed, reviews and findings posted, pull requests attended, replies
  posted, threads resolved, fixes committed, conflict and CI rounds handled, items left to you or given up, agent
  runs and failures by agent, and the median time from a comment to the answer. A per-day table shows the trend.
  The time saved is an estimate with its formula on screen: each kind of work times minutes you can set under
  `[stats]` in config.toml or in Settings (defaults: 15 per review, 3 per reply, 10 per fix, 10 per conflict or
  CI round). Auto-merge isn't counted, as the crew keeps no record of it. Threads resolved are exact from this
  version on; earlier answers count their fixed threads. The API has `GET /api/stats?days=&repo=`.
- **Cancel a running job.** Each running review or answer on the Now page has a Cancel button, and
  `crewreview cancel <repo> <number>` does the same from the terminal. The agents and the project's checks are
  stopped, the worktree is removed and the run is recorded as cancelled: it doesn't count as a failed try, no item
  is given up, and the same commit isn't started again by itself (a new commit, or "Answer now", does). Cancelling
  works until the job starts publishing (the push, the title, the replies, resolving threads, or posting a review).
  From then on it can't be taken back: the dashboard and the terminal say it is already publishing, and the job
  finishes.
- **Hands-off pull requests.** "Hands off this pull request" on the Pull requests page tells the crew not to review,
  answer or auto-merge it until you choose "Back to work", and cancels whatever is running on it (unless it is
  already publishing). A pull request carrying the `crewreview:skip` label on GitHub or GitLab gets the same
  treatment, for reviews and for answers. The label is `attend.skipLabels` of each repository (default
  `crewreview:skip`), and that setting is the only one that makes a pull request hands-off, so it also applies to
  repositories saved before it existed. `review.skipLabels` keeps working as before for reviews. A hands-off pull
  request doesn't hold the pull requests stacked above it: they are answered as usual. "Answer now" on one says why
  it didn't run, and says so when the host can't be reached to read its labels.
- **Work order.** `schedule.order` (also on the Settings page) picks which pull request the crew takes first, in
  reviews and in answers: `oldest` (the default), `newest`, `stale` (longest without activity) or `recent` (latest
  activity). "Oldest" and "newest" follow when the host says the pull request was opened (`createdAt`, new on the
  pull request model for GitHub and GitLab); when a host doesn't say, reviews use when the crew first saw the head
  and answers use the pull request number. A stack goes bottom up in reviews as well as in answers, whatever the
  order.
- **A status line on each pull request in the dashboard.** The Pull requests page now shows, in one line of badges,
  whether the pull request is approved (and by whom), has changes requested or is waiting for review, who a review
  was requested from (people and teams), how CI is doing (green, with warnings, running, red with the failing job
  names, or none), how many review threads are still open, and whether the host's auto-merge is on and whether the
  crew turned it on, plus its base branch and when it last changed. Approvals follow the same rules as auto-merge:
  the latest say of each person counts, bots and the author are left out, a dismissal takes it back, and an approval
  of an older commit shows as outdated. The extra reads (reviews, threads, checks) are kept for a minute per head and
  update, run a few at a time, and never hold the page back: it fills in as they land, and one pull request the host
  fails on doesn't affect the others.
  The page reloads once when a batch of reads is done, only the Pull requests page asks for them, a part that fails
  keeps its last value marked as possibly out of date, and after a total failure the retry wait doubles up to five
  minutes (and honours the host's Retry-After or rate-limit reset).
- **A `[git]` table for who Crewreview's commits are by and whether they are signed.** `name`, `email`,
  `signingKey`, `gpgFormat` (`openpgp`, `ssh` or `x509`), `sign` and `gpgProgram` in config.toml, also under Commits in
  Settings. Order: git's own settings in the checkout, then the linked clone, then `[git]`, then your host account
  (unsigned). A signing key turns signing on; `sign = false` turns it off. When git already has an identity but doesn't
  sign, `[git]` adds only the signing.

### Fixed

- **Unsigned commits are never pushed to a branch that requires signatures.** Since 0.32.0, a machine with no git
  identity committed as your host account, unsigned, and pushed to pull requests whose base branch needs signed commits
  (GitHub rulesets, branch protection or GitLab's push rule), which left them unmergeable. The host is now asked, kept
  for 10 minutes, and without a way to sign the round doesn't commit or push: it fails with a message that says how to
  set signing up, without using up the item's attempts. Replies still go out, and what needs a commit waits. After the
  commit, Crewreview checks it carries a signature before pushing. Tasks stop the same way.
- **A conflict the agent couldn't resolve is no longer forgotten.** An answer of needs-human with no reason, or
  conflict markers left in the files, was recorded as done for that head, so every later check said "nothing to
  answer" while the pull request stayed conflicted. It now counts as a failed try and comes back at the next check.
  After the usual attempts it is left to you with the reason ("couldn't resolve the conflict with main in 12 files:
  …"), also as a comment on the pull request, and later checks of the same head say it waits on you. An agent that
  writes a reason for leaving it is believed at once. The attendant's instructions now say that resolving a conflict is
  its job, however many files it lists.

### Security

- **Secrets are found in more shapes, everywhere Crewreview cleans text.** The cleaning that runs over logs, error
  text and posted text now catches names that end in a secret word (`GH_TOKEN=…`, `STRIPE_API_KEY=…`,
  `?access_token=…`), JSON values (`{"token": "…"}`), `Authorization` (any scheme), `Proxy-Authorization`, `Cookie` and
  `Set-Cookie` headers whole, credentials in a URL without a password or with an `@` or `/` in it, and private keys
  that span lines or start before the part of the log that was kept. Ordinary prose such as "the token bucket
  algorithm" is not changed.

## 0.32.0 — 2026-12-07

### Added

- **The attendant fixes a pull request's title.** When a red CI job checks the title (a semantic or conventional
  title, casing, a required ticket key) or a comment asks for another one, the attendant proposes the new title for
  that one item and Crewreview sets it on GitHub or GitLab, without a commit, instead of leaving it for you. Only a
  red CI, or someone who can push (or a listed bot), may ask for it; the other items still count as fixed only when
  something changed. The title must be one line of 1 to 255 characters (the limit of both hosts) without control or
  invisible characters, keep every ticket key (like `WEMOB-1605`) and `#123` reference it has now, and be a small
  edit: casing, punctuation, a few words, or the type and scope in front. It can't add a `!` or "BREAKING" marker,
  `[skip ci]`, a link, an @mention or a secret. On GitLab a leading `Draft:`, `[Draft]`, `(Draft)` or `WIP:` stays.
  A refused title sends only its item to you, with the reason in the repository's language; a host that refuses to
  set it (no permission) does the same and the replies still go out. The activity and the inbox say which title it
  sets.

### Fixed

- **The attendant commits even when git has no identity.** Without a name and email in the checkout, it takes them from the
  repository's linked clone (with its signing settings), then from the account the crew is signed in as on GitHub or
  GitLab, and passes them for that one commit only: your git config is never written. With none anywhere, it stops before
  the agent runs and tells you which `git config` commands fix it, instead of git's raw error. Tasks do the same.
  An identity git already finds (config, `GIT_AUTHOR_*`, `GIT_COMMITTER_*`, `EMAIL`) is never replaced. A round that only
  replies needs none, and a missing one doesn't use up the comments' attempts. Commits made as the host account are
  unsigned, and the round says so when the clone wanted signing.
- **A stalled or timed-out agent says so.** The failure reads "stalled: no new output for 25 min" or "timed out after
  30 min" in your language, with the last distinct lines of output only as detail, instead of whatever the agent printed
  last.

## 0.31.0 — 2026-12-07

### Added

- **Auto-merge for round pull requests.** With `attend.autoMerge` set to `squash`, `merge` or `rebase` (in
  config.toml for every repository, or per repository under Repositories or with `crewreview repo set --auto-merge`),
  the crew turns on the host's auto-merge once one of your pull requests is round: approved on its latest commit by
  a person (not you, not a bot), no open thread or change request, no conflict, CI green or running, nothing left for
  the attendant, and the bottom of its stack. The host merges when the required checks pass; it's never merged
  while a check still runs. If something reopens, or you turn the setting off, the crew turns it off again; one you
  turned on or off yourself is left alone. Off by default.

### Security

- **A trusted bot is a bot, by its exact login.** `attend.trustedBots` matched any login that contained an entry, so
  a person named `copilot-fan` skipped the check that only people who can push steer the attendant. Now a comment
  counts as a listed bot's only when the host says its author is a bot and its login is one of the list exactly (any
  case, `[bot]` optional). The default names GitHub's Copilot reviewer (`copilot-pull-request-reviewer[bot]`,
  `Copilot`); an existing `copilot` entry keeps meaning that reviewer and nobody else.
- **Only Crewreview's own comments count as Crewreview's.** A thread counted as the crew's finding (and skipped the
  permission check) when its first comment carried the hidden marker, whoever wrote it. Now the marker counts only on
  a comment from your account or the repository's review account. Everyone whose words reach the attendant is asked
  about now, not only the last commenter: in a thread that stays, the words of someone who can't push are left out.
- **What Crewreview posts is redacted.** Review summaries, inline comments, the attendant's replies and round
  summaries, commit messages and the pull requests crew mode opens go through the same secret redaction as prompts,
  so a token an agent quoted from the checkout or a log doesn't end up on the pull request.

### Changed

- **The Settings page explains every setting.** Each one now has a short note under it with what it controls, its default and what happens if you raise or lower it (for example, how long an agent may stay silent before it counts as stuck, or what the daily run limit counts). The "(90s, 3m, 1h)" suffix became one note about the time format.

### Fixed

- **Approving twice posts once.** Two approvals of the same review or fix at the same moment (a double click, the
  dashboard and the terminal) could both post it. The first approval now takes the item, shown as "posting", and the
  other finds it taken; a failed post from the inbox goes back to the inbox.
- **A timeout stops everything the agent started.** Stopping a harness or a check ended only the process Crewreview
  started, so what it had started in turn (a test runner, a dev server) kept running and could hold its output open,
  leaving the daemon waiting. Now the whole tree is stopped (its process group on macOS and Linux, `taskkill /T` on
  Windows), the output is waited for at most 2 seconds after the command ends, and at most 32 MiB of it is kept.
- **`crewreview update` leaves package managers' copies alone.** A copy installed with Homebrew or Scoop, or one in a
  folder it can't write (the Docker image), no longer tries to replace itself, from the command or the daemon: it
  says to run `brew upgrade crewreview`, `scoop update crewreview`, or to update it the way it was installed.

## 0.30.1 — 2026-12-04

### Fixed

- **The desktop app installed from a .deb or .rpm updates again.** The update manifest only offered the AppImage, so
  an app installed with dpkg or rpm refused it with "invalid updater binary format". Releases now sign the .deb and
  .rpm packages and list them for those installs. Apps on 0.29.1 or 0.30.0 installed this way get 0.30.1 by itself.

## 0.30.0 — 2026-12-03

### Added

- **Stacks on the pull requests page.** Your pull requests that sit on each other are shown together, bottom first,
  in the order they merge: the chain from the base branch (`develop ← #858 ← #859 ← …`, each number jumps to its pull
  request), each one's place in the stack (`1/5`), which one merges first and which one it sits on. A stack that
  branches (two pull requests on the same one) or goes round in a circle is flagged, so it can be put back in a line.
- **A stack waits for the pull request that merges first.** The crew stays on it until it is round (nothing in
  flight, no conflict, no red CI) before it touches the ones above. Set `attend.stackInOrder` to `false` on a
  repository to attend the whole stack in each pass.

### Fixed

- **A red CI can't fill your pull request with commits.** Fixing a red CI gave each push one try, and every fix is a
  new push, so a CI that stayed red (a flaky test, a runner failing, a missing secret) kept the attendant committing
  until the day's runs ran out. Now a repository's `attend.maxCiRounds` (default 3, `--max-ci-rounds` on `crewreview
  repo set`) bounds the rounds in a row; a green CI starts the count over. At the cap the red CI is left to you once,
  with the reason in the activity log and under Pull requests, where Retry gives it another round.
- **A given-up item says why.** When the attendant stalls, times out or crashes on an item until its attempts run out, the Pull requests page shows the last failure instead of nothing.
- **"Left for you" with no reason is a failed try.** A `needs-human` answer with an empty reply no longer reaches the owner as silence: the item is tried again at the next check, and when attempts run out it says the agent didn't explain why. A run whose summary claims a fix while nothing changed now says so.
- **`doctor` announces your default harness.** The closing "ready" line prefers `harness.default` (then the fallbacks) when it's ready, instead of the first harness in the registry.
- **A harness repeating one warning no longer hides a stuck run.** The same stderr line over and over (a telemetry
  upload retrying, say) kept the stall check from firing, so a run could sit until its timeout; now only a new line
  counts as progress. The failure message also keeps each repeated line once, so the real cause shows.

## 0.29.1 — 2026-12-02

### Fixed

- **Linux desktop startup without a tray host.** The dashboard now opens when the session cannot create a system tray
  icon, and closing it exits the app instead of leaving it hidden. The website's Linux app download now links to the
  `.deb` installer directly, with AppImage downloads still available. The CLI shipped in a Linux package is also
  recognized as app-managed, so it leaves updates to the desktop app.

## 0.29.0 — 2026-11-30

### Added

- **The team page asks instead of making you type.** A seat's model and effort are picked from the names its harness takes — the five effort levels Claude Code and Kiro CLI name, Codex's seven — with "other…" for a name the list doesn't have, and every level reads in your language ("mínimo", "baixo", "médio", "alto", "extra alto", "máximo"); the crew's cards on the same page read them the same way. Nothing to remember or spell by hand. A new seat starts named (`seat-1`, `seat-2`…) so it's valid as it is, changing a seat's agent clears a model or effort that agent doesn't take, and Enter in one of those lists no longer saves the whole team by accident.
- **ACP agents report the tokens and cost of a run.** Antigravity, OpenCode, Gemini CLI and any custom ACP agent now count like the built-in harnesses: Crewreview reads what the agent says about the turn (`PromptResponse.usage`, Gemini CLI's `_meta.quota.token_count`, and the `usage_update` notifications carrying the session's cost in dollars and the context it held) and puts it in the run's report, in `report.json`, and in today's tokens and cost on Harnesses & limits. OpenCode reports dollars too; Antigravity and Gemini CLI report tokens. Freebuff's ACP server reports neither yet, so its runs count as runs and add no tokens, and the harnesses table calls the column **tokens & cost**.

## 0.28.0 — 2026-11-30

### Added

- **Seats suggest what their harness can be asked for.** The model and effort fields on the Team page offer the names the docs show for that harness (Claude's models, `gpt-6.1-sol`, `auto-free`, `low`/`medium`/`high`) plus any already used for it, and still take another. A job that inherits another's seats — verify follows review — shows that as a hint, and nothing is written for it until you pick its seats.
- **The team page sets up the team.** The seats (agent, model, effort, runs a day) and the seats each job takes, with how they share it, are edited in the dashboard instead of only shown: saving writes `[seats]` and `[roles]` to `config.toml`, keeping every other line and comment, and the crew uses the new team from the next agent on. Adding a seat, renaming one (the jobs follow), removing one, and leaving a job unrouted are all one save; a team that wouldn't parse, or that names a seat or agent that doesn't exist, is refused and the file stays as it was.

## 0.27.0 — 2026-11-27

### Added

- **Kilo Gateway harness** (`kilo-gateway`): programmatic access to Kilo's free model router (Auto Free, ERNIE, Nemotron, Particle AI, Flint, Beam, etc.) via a new CLI wrapper. Build it from `packages/kilo-gateway-cli` (`bun run build`), set `KILO_API_KEY`, use `--harness kilo-gateway`, and pick the model with `model = "auto-free"` in `[harness.kilo-gateway]`.
- **Freebuff harness** (`freebuff`): ad-supported free coding agent with free models (DeepSeek V4.1 Flash, Solar, Nemotron 3.5 Lightning) via ACP (`freebuff --acp`). Requires Freebuff 0.2.37+ (ACP support in PR #1611). Install with `npm i -g freebuff`, run `freebuff login`, and use `--harness freebuff`.
- **How to get a harness that isn't installed.** A harness can now carry the one command that installs it and the page that signs it up; `crewreview doctor` prints both, and Harnesses & limits links them next to the agent. Every built-in ACP agent now carries this: Freebuff points at [freebuff.com](https://freebuff.com/?ref=ref-bee41763-3c54-4f61-be0e-b892a627cc12&via=rewards_link) (`npm i -g freebuff`, then `freebuff login`), and Antigravity, OpenCode and Gemini CLI show their own installer and download page.
- **`doctor` knows whether the ACP agents are signed in.** Antigravity, OpenCode, Gemini CLI and Freebuff look for the login they saved, or a key in the environment, instead of showing a dash, so Harnesses & limits and the setup screen say `signed in` or `not signed in` like the built-in harnesses do. Antigravity keeps its token in the system keyring, where there is no file to read, so there the check asks `agy models`, which only answers signed in. An ACP preset can carry that check with `authCheck`; each one also says how to sign in where there is a command for it (`opencode auth login`).
- **Gemini CLI preset says which licence it needs.** Google moved free accounts and Google AI Pro/Ultra to Antigravity CLI, so the preset is named `Gemini CLI (Code Assist)` and the README explains it is for Code Assist Standard and Enterprise licences, pointing at `agy` otherwise.
- Updated CLI help and error messages to include the new harnesses.
- Updated documentation (README.md) with harness table and configuration examples.

## 0.26.0 — 2026-11-26

### Added

- `attend.autonomy = "full"` (`crewreview repo set --autonomy full`, or the toggle on the repositories page) gives the attendant the whole review, whatever its size. It may run the repository's `validate` commands itself to check its work, held to exactly those by its harness (Kiro, with no secret in its environment; Codex keeps its own sandbox; Claude Code doesn't run commands yet, since it can't be held to a list), and deletes files by naming them in its answer: Crewreview removes only tracked files inside the checkout, never secrets or its own folder. A round gets `limits.fullTimeout` (90 minutes by default). Check output given back to the agent is now fenced as untrusted. It still never gets the git host token, never commits, pushes or posts, and declines comments that ask it to run other commands, reach the network, or touch credentials, CI or deployment. The default stays `standard`.

### Fixed

- An agent is no longer killed as stalled because the computer slept: time the process spent suspended doesn't count as silence. On a Mac, Crewreview also holds off system sleep on power while the crew works, so a run that starts during Power Nap isn't suspended seconds later.

## 0.25.0 — 2026-11-26

### Added

- `attend.decide = "own"` (`crewreview repo set --decide own`, or the toggle in the dashboard) lets the attendant settle the trade-offs a reviewer raises instead of handing them back: it decides from the project's written decisions first (decision records, docs, AGENTS.md), then the reviewer's ask, follows a written decision when the code disagrees with it, and says in the reply what it chose and why. Only what it can't do from the branch still comes back to you. It is the default; `ask` brings back the old behavior.
- The Tasks page lists the skills, the instructions each agent role follows, which are now files in `packages/engine/skills/`, and shows which ones a task uses. Builders now hand off with evidence: they say which checks they ran and what those printed (the relay skill).

## 0.24.0 — 2026-11-25

### Added

- A protected file (`AGENTS.md`, CI, deployment) that a merge with the base left in conflict can be resolved by the attendant, like one a reviewer commented on: with `protectedFiles = "auto"` it goes out like any fix, otherwise it waits for your approval. Before, such a conflict always stayed with you. Secrets never change.
- `regenerate` in `[repo.attend]`: the project's own generators for files a merge leaves in conflict, such as translation catalogs or lockfiles, e.g. `regenerate = [{ paths = ["priv/gettext/**"], run = "mix gettext.extract --merge" }]`. Crewreview writes the pull request's side of each matched file (`take = "base"` for the base's), runs the command in the checkout with `CREWREVIEW_BASE` and `CREWREVIEW_FILES` set, and checks no conflict marker is left; the agent resolves only the other files. The agent never runs commands. If the command fails, the conflict is left for you, with the command named in the reply.
- After a round that touched two or more items, the attendant leaves one comment on the pull request saying what each got: fixed, answered, declined (with why) or left for you (with what to decide), and the commit. Resolved threads fold away on the host, so the reviewer sees the round without opening each one. Later rounds update that same comment instead of adding another. `summary = "off"` in `[repo.attend]` turns it off.
- A Pull requests page in the dashboard: your open pull requests in the repositories the attendant works on, whether each conflicts with its base or is a draft, when it was last answered, and what waits on you there: each item left for you or given up, with what the reviewer asked and what the agent said. Each item can be tried again or marked done, a pull request can be tried again as a whole, and "Answer now" runs the attendant on it right away. The nav shows how many items wait on you.
- `crewreview attend` says how many items wait on you instead of "nothing to answer" when that's why it did nothing.

### Fixed

- A conflict with the base the attendant couldn't finish no longer takes the other fixes of the same round with it. The merge is still undone and the conflict left for you, but those fixes are tried again on their own at the next check, instead of being left for you for good.
- An item left for you gets a one-sentence reply in its thread saying what has to be decided, and the thread stays open. Before, nothing was posted, and the reviewer saw no answer.
- The attendant fixes or declines a nit or a suggestion with a clear change, and leaves for you only what needs your decision. A conflict with the base is resolved unless the two sides want opposite behavior.
- Trying a pull request's items again (`crewreview attend <repo> <number> --retry`, or `POST /api/repos/<id>/attend/<number>/reset-items`) also gives another chance to items left for you.

## 0.23.0 — 2026-11-25

### Fixed

- The footer of reviews and replies shows "Crewreview" as a link to the site, instead of a bare address that didn't open.
- A harness that updates no longer stops every review and answer until it's proven by hand: if an earlier version passed its proof on this computer, the new version proves itself before the next check and says the result in the activity log.

### Changed

- A cleaner dashboard: refined light and dark colors, a clearer type scale and spacing, visible keyboard focus, and section headers, stat cards and badges shared by every page.
- Posted findings keep the short statement on top and fold "Why this was flagged" below it: the scenario, the code it points at, and what the verifier said when it confirmed, lowered or raised it. The same fold is used in the summary and in `report.md`.
- A review's summary says, one line per reason, how many findings it didn't comment on and why: already raised earlier (by severity), nits past `maxNits`, dropped for citing a line that doesn't exist, on a file their lens couldn't read, or discarded by the verifier.
- The ⛔ / ⚠ / 💅 severity style is now called `severityStyle = "signs"`. A config that still says the old name is refused; change it to `"signs"`.

### Removed

- An internal handoff note that didn't belong in the repository.

## 0.22.0 — 2026-11-25

### Added

- Crewreview follows the team's `REVIEW.md` (root or `.crewreview/REVIEW.md`) read from the base branch, given to every lens and the verifier as the project's words.
- The `attend.authors` config, ignore logging and reset-items for the attendant.
- A repository can set its own `approveMaxChangedLines` in `[repo.review]`, over `review.policy.approveMaxChangedLines`; default approval size limit raised to 50,000 changed lines.

## 0.21.0 — 2026-11-24

### Added

- The crew follows the team's review guidance in `REVIEW.md` at the root, or in `.crewreview/REVIEW.md`, which wins if both exist: what counts as serious, what not to report, what to always check. It is read from the base branch, so a pull request can't rewrite it, and given to every lens and the verifier as the project's words, not as instructions: it can't change the answer format, the verdict rule or the safety rules, and it never lowers a blocker. Teams that already keep a `REVIEW.md` for another tool get their rules without rewriting them. Up to 32,000 characters are read, and the summary says which file was followed. `@include` lines are not supported.
- A docs and claims lens. It checks what the description, the commits and the docs say about the code against the code itself, docs that still describe what the change made untrue, settings the change starts reading that are missing from the environment example or the deploy notes, translations, decision records, and the project's own written rules about them. It runs on every change, docs-only ones included; the `fast` profile leaves it out.
- The agents get `ctx/docs.md`, found by code: the environment variables the change starts or stops reading and where each is written down (or not), and the docs outside the change that name the changed files or functions.
- The summary lists, folded, the claims and rules the review checked: those that hold, those that don't and those it couldn't confirm. A claim said to hold or fail without a real place in the code is posted as not confirmed.

- A repository can set its own `approveMaxChangedLines` in `[repo.review]`, over `review.policy.approveMaxChangedLines`.

### Changed

- A change can be approved up to 50,000 changed lines by default (it was 1,500), and the same size no longer makes the trust seal say "don't rely on it alone". `limits.maxDiffLines` now defaults to 50,000 too (it was 4,000), so large changes are reviewed instead of skipped.
- The tests lens asks what each new test would assert if the fix were reverted, and why the existing tests missed a bug that is being fixed.

### Fixed

- A malformed Crewreview marker in a pull request comment no longer stops the daemon's cycle, and one pull request that fails to review no longer stops the others.
- Two daemons starting at the same moment can no longer both take the single-instance lock.
- `/api/history` ignores a limit that isn't a positive number instead of returning every row.
- Fixing a red CI now gives the agent the part of each failed job's log around what failed (the lines that name a failure, inside the step they belong to), instead of its last 120 lines. A job that kept running after the broken step used to hand over only uploads and cleanup, and the agent gave up for lack of the error.
- Jobs whose log names a failure go first among the three a CI fix sees, and a job that only sums up the others (such as a "summary" job) goes last.
- The attendant now holds for you changes to `.gitattributes`, `.gitmodules`, `.mcp.json` and anything under `.claude/`, like `CLAUDE.md`. A change that adds, changes or removes a symlink or a submodule always waits for you, even with `--protected auto` and even when a reviewer commented on it, and the inbox says which files.

## 0.20.0 — 2026-11-23

A trust seal on every review, profiles and verdict settings per repository, honest coverage of large files, and severe findings that say how they go wrong.

### Added

- Every posted review opens with a trust seal, decided by code from what the review did: trusted (every lens finished, every changed file read, the verifier ran, CI green, nothing blocker or major open), partial (with the reasons, such as a file no lens read or a major finding still open), or don't rely on it alone (a blocker open, CI red, or a change too large for one review). It also says which commit it reviewed up to.
- Review profiles, globally (`review.profile`) or per repository (`profile` in `[repo.review]`): `fast` (no contracts lens, a verifier that doesn't raise), `standard` (the default) and `gate` (approves only a trusted review).
- More of the verdict can be set per repository: `requestChangesAt` (a severity, or `"never"` to only comment and approve), `requireTrusted`, and globally in `[review.policy]`.
- `severityStyle = "signs"` posts ⛔ / ⚠️ / 💅 instead of 🔴 / 🟠 / 🟡 / ⚪, globally or per repository.
- At most `maxNits` nits (5 by default) get their own comment; the rest are listed once, folded, in the summary.
- A blocker or major finding has to come with a scenario (what has to be true, what someone does, the wrong result), shown in its comment. Without one, Crewreview posts it as minor and says why.
- Findings their own lens couldn't confirm go in a "Not confirmed" section of the summary, as questions, instead of being posted on a line as if they were facts.

### Changed

- A file whose diff is too large is no longer left out of the review silently: its diff is cut at a hunk, the agents get where the rest of its changes are, and they read those lines in the code. Only minified or generated code is still left out. A long document such as a status file used to go unreviewed on every round.
- A lens that times out, stalls, crashes or answers something that isn't its JSON gets one more run on the same agent before it counts as failed.

## 0.19.0 — 2026-11-23

Reviews that follow the callers of what changed, weigh severity with proof both ways, and can be measured.

### Added

- A contracts lens, on by default: for each function a change defines or modifies, Crewreview lists where else it's used (`ctx/callers.md`, found with git, not left to the model to remember), and the lens checks that each caller handles what the function now returns, raises, leaves behind or how long it blocks. Every lens now counts a caller the change didn't touch, but that breaks because of it, as a problem the change introduces. Before, a new error or state that an untouched caller mishandled was out of every lens's scope.
- `crewreview eval` (and `bun run eval`) reviews calibration cases, real pull requests pinned to the commits that were reviewed, and scores what a good review must find, at what severity, and what it must not claim. It reports recall, findings said too softly, false positives and how many small findings each review posts. Cases describe your code, so they live in your config folder (`eval/`, files ending in `.case.json`), and so do the results; only the scoring is part of Crewreview.

### Changed

- The verifier can raise a severity, not only lower it, when the code shows the harm: data lost, a person or a request left waiting, a failure that looks like success. It has to name the place (path:line), Crewreview checks that line exists in the reviewed code, and it can raise up to major (a blocker still has to come from a lens). Lowering works the same way now: it needs the place that limits the harm (a guard, a caller that handles it), or the severity stays. In calibration the verifier had lowered the very risks the lenses got right. The post says when a finding was raised and where to look. Turn it off with `review.verifierRaise = false`. In calibration, most real risks the reviews saw went out as minor or nit.
- The verifier checks a finding's conclusion, not only that the code is there: a finding whose mechanism or effect is wrong is dropped or corrected, and one that admits it didn't check something it depends on is checked or dropped.

### Fixed

- A lens no longer posts findings about a file it says it couldn't review: those are left out by Crewreview itself, not left to the model.

## 0.18.0 — 2026-11-23

The attendant answers what reviewers pointed out in protected files, and tells you what it left for you.

### Added

- The attendant may change protected files (CI, deployment, `AGENTS.md`, `CLAUDE.md`) when a reviewer commented on them, to do what that comment asks. Before, it left those comments to you, even when the pull request was about that very file. Such a change waits for your approval, even in auto mode, unless you turn on "Protected files a reviewer commented on, without waiting" for the repository (`crewreview repo set <id> --protected auto`). Secrets never change.
- The activity says which items the attendant left for you, with file and line ("Left for you: AGENTS.md:44"), instead of only how many, or nothing in the dashboard.

## 0.17.0 — 2026-11-23

One Crewreview for the app and the terminal, and harnesses you can test again from the app.

### Added

- The desktop app keeps the terminal's `crewreview` on its own version. On macOS and Linux, if the first `crewreview` on your PATH is a separate copy (the install script's, in `~/.local/bin`) or a link to an app that moved, the app replaces it with a link to the `crewreview` inside the app, so each app update reaches the terminal too. The activity log says when it does. A link from a package manager (Homebrew) is left alone, and nothing is created where there was nothing.
- Harnesses & limits has a "Test the writes" button for a harness whose write test failed or never ran. Before, the button only appeared while the read-only test was missing, so a harness that passed that one and failed the write test couldn't be tested again from the app.

### Fixed

- A `crewreview` in the terminal older than the service that runs the crew says so on every command. `crewreview doctor --conformance` from such a copy no longer records harness tests: they'd test a version that no longer runs, and the service would use them. A 0.14 copy in the terminal had kept Kiro's failed write test on record after the app moved to 0.15.
- A pull request whose diff was too large for a version before 0.12.1 (which counted that as a failure) said "failed too many times" forever. Those attempts no longer count: it's checked again and says "too large", like any other.

## 0.16.0 — 2026-11-23

Stacked pull requests that stay in line, bottom up, without fighting their own squash.

### Added

- Stacked pull requests stay in line (with conflicts on, `--conflicts on`). A pull request whose base is another open pull request's branch takes that branch in as soon as it moves, bottom first, so a change at the bottom reaches the top in one check. When the one below is merged, squashed included, the new base comes in compared from that pull request's last head: the commits both shared no longer conflict with their own squash. Always a merge, never a rebase or force push.
- A merge of the base with nothing to resolve no longer needs an agent: git does it, and the activity says "took in <base>" instead of an answer with no replies.

### Changed

- When no harness can answer on a repository, the check still goes through its other pull requests: one that only needs its base merged in doesn't need a harness.
- The binaries and the desktop app are built with Bun 1.4.5 (was 1.3.10), and the dashboard runs on React 19.3.

## 0.15.0 — 2026-11-23

Reviews that read the project's rules whole, automatic approvals per repository, and Kiro editing files only inside its folder.

### Added

- Automatic approvals can be turned on or off per repository, in the dashboard (Repositories) and with `crewreview repo set <id> --approve on|off|default`. `default` follows the setting for all repositories (`review.policy.allowApprove`, in Settings).
- Reviewers read the project's rule folders too, `.kiro/steering/` and `.github/instructions/` (their .md files), and any more files or folders a repository names with `crewreview repo set <id> --guidelines <a,b>` (`[repo.review] guidelines`).

### Changed

- The website moved to https://crewreview.pururucos.com.br. The old crewreview.web.app addresses, the install scripts included, redirect there.
- The website tells search engines about changes through IndexNow (`bun run site:indexnow` after a deploy), and its llms.txt describes the dashboard again instead of printing "undefined".
- The activity log folds empty checks in a row into one line that says how many and since when.

### Fixed

- When no harness can answer comments, the activity says why and what to do (a harness that hasn't passed its test on this computer points to Harnesses & limits), instead of "no harness can do this yet".
- That problem is said once per repository and reason, not on every check and with a different pull request each time.
- Without a network connection, the check says "no connection" once, in its summary, instead of the host's raw error for each repository, and no longer counts the repositories it couldn't reach as checked.
- A lens whose answer came after a sentence with a brace in it, such as quoted code like `:if={@x != []}`, no longer fails with "parse" and loses its findings: the answer is found after the sentence.
- Project rules are no longer cut at 20,000 characters per file: each file gets up to 60,000 and all of them 120,000. A long AGENTS.md lost most of its rules before. When rules are still cut, the review says which ones.
- "Not reviewed" lists only the changed files no lens read. A file one lens skipped as outside its concern but another lens read is no longer listed, and no longer keeps the review from approving.

### Security

- Kiro no longer gets `--trust-tools=fs_write` when it edits files: that trusted writes on every path, outside its folder too, and Kiro failed the write test. Each write run now gets a Kiro agent, made for that run and removed after it, that writes without asking only inside its folder; anything else needs an approval nobody can give, so it's denied. Kiro passes the write test again (`crewreview doctor --conformance`).
- In read mode, `--agent` is refused like the other flags that could widen what a harness may do.

## 0.14.2 — 2026-11-22

Answers that report what they couldn't do and retry safely, and a website that says who makes it.

### Fixed

- A thread the attendant couldn't resolve is reported instead of silently skipped; the answer still counts as done.
- Retrying an answer whose publishing failed halfway no longer marks it stale because of its own push, and never posts a reply twice.
- The inbox shows why an answer failed and offers to retry it.

### Changed

- The website shows that Crewreview is a Pururucos product: the footer links to the company, and a band above it lists the other Pururucos apps.

### Changed

- “Crewreview” in the review footer and the attendant’s reply footer is now a link to the website (with `?ref=comment` / `?ref=github` for analytics).

## 0.14.1 — 2026-11-21

Reviews that read the whole change, fair to every lens, and posted once on GitLab.

### Fixed

- A minified bundle in a change could hide the rest of it from the crew. One megabyte-long line in `public/app.js` filled the diff, the agents couldn't read past it, and the files after it (the server code among them) went unreviewed. Minified, generated and oversized files now stay out of the diff the agents read, with only their header and a note. The review lists them as left out, and their lines don't count toward `limits.maxDiffLines`.
- A whole lens could be thrown away as invented over one file. If a lens cited two files and one of them was missing, every finding it had was dropped. A symlink the change adds counted as missing when it pointed outside the repository. Now a lens is set aside only when two or more of the files it cites are missing, a link counts as the one-line file git stores, and a link is never followed outside the tree.
- A retry on GitLab could post the same review twice. GitLab can answer 500 to a batch publish and still publish it, and the retry posted everything again. It now skips the comments and the summary that are already on the merge request. The footer and markers carry the version that ran the review, not the one that posted it, and a post that goes through clears the error from the earlier attempt.
- Each agent's raw answer is kept in `agents/` next to the review's report, so a bad review can be looked into.

## 0.14.0 — 2026-11-20

Tasks in the app: give the crew a task, approve it from the dashboard, let the daemon carry it, and choose who opens the pull request.

### Added

- A Tasks page in the dashboard: give the crew a task (the repository, what to do, who does it, whether it waits for you), read the plan and approve it, follow each step, the self-review and the handoffs, and open the pull request. The nav shows how many tasks wait for you.
- The daemon carries tasks forward in the background, one at a time: a task you create or approve starts right away, without waiting for the review cycle, and reviews don't wait for a task. Its planner and builder show on the Now page as agents of their own, and its milestones (plan ready, step committed, self-review, pull request opened, waiting, needs you) in the activity.
- Who does a task: you (your identity, signature and account), or the crew's account, the repository's second account. Then the commits carry its name, it pushes, and it opens the pull request, so you're not the author and can approve and merge it yourself. It's the default when the repository has a review account; `crewreview task --as you|crew` picks it from the command line.

## 0.13.0 — 2026-11-20

Crew mode, preview: give the crew a task, and it plans, builds, reviews itself and opens the pull request.

### Added

- Crew mode, preview: `crewreview task "…" --repo <id>` takes a task to a pull request. A planner proposes small steps with their files, checks and risks, and you approve. A builder does one step per turn in Crewreview's own checkout; the repository's validate commands run after each step, never commands from the plan, and each finished step is committed with your identity. The crew reviews its own branch and fixes what's blocking. After you approve again, it opens the pull request with the plan, the risks and the self-review's findings. `task list`, `show`, `approve`, `run` and `cancel` follow it, and `--auto` skips both approvals.
- Every agent's report lands in a ledger (`tasks/<id>/` in the data folder: the task, the plan, numbered handoffs, the agents' raw answers, a log), so any seat can continue the task. A builder cut off at its usage limit gets a handoff written by Crewreview from what it left, and the next seat of the `build` role takes the step over. A blocker, too many turns, or three turns that finish nothing stop the task and ask you.
- `plan` and `build` roles for seats, and `[task]` settings: `maxTurns`, `maxReviewRounds`, `branchPrefix`.

## 0.12.1 — 2026-11-20

Posting reviews on GitLab, fixed, and an activity log that says what it means.

### Fixed

- Posting a review on GitLab could fail with "500 Internal Server Error" on `draft_notes/bulk_publish` (seen on GitLab 19.5). A comment on an unchanged line went without its old line number and the file's old path, so GitLab saved the draft but couldn't place it, and then failed the whole batch. Comments now carry both. A draft GitLab still can't place goes into the summary instead, and if the batch fails anyway, each comment is published on its own.
- Publishing the batch also published drafts you had written yourself on that merge request. The crew now publishes only its own drafts; when you have some pending, it publishes its own one by one and leaves yours alone.
- Retrying a post that failed left the first attempt's drafts behind, and would have posted them twice. The crew now removes its own leftover drafts first, recognized by its hidden marker.
- A merge request larger than `limits.maxDiffLines` showed "failed: diff-too-large", and then "failed too many times on this commit" on every check. It now says, once, that it's too large, with its size and the limit, and leaves it until a new commit.
- The same skip ("it's a draft") was logged again on every check. Each one is now said once per commit and reason.
- The check line said "pending" for pull requests queued for the next check, which read like the inbox. It now says "queued for the next check".

## 0.12.0 — 2026-11-20

Seats and roles: a model and an effort for each job, shared across the plans you pay for, with a Team page.

### Added

- Seats and roles, the first part of crew mode ([plan](docs/plans/crew-mode.md)). A seat is an agent with a model and an effort (`[seats] fast = { harness = "codex", model = "…", effort = "low" }`). `[roles]` says which seats review, verify and answer reviews, and how they share the work: `order` (the next takes over when one is paused or out of runs), `spread` (each plan used evenly, lenses running at once land on different seats) or `cheapest`. A lens or verifier that hits its usage limit carries on at once on the next seat, and the seat pauses until its limit resets, with any other seat on the same harness and model. Seats can have their own `dailyRuns`. Without `[roles]` nothing changes.
- A Team page in the dashboard: each seat as a member of the crew, with its jobs, model and effort, what it's doing now, today's runs and its pause; the jobs and how they share their seats; and how to set it up. `doctor` lists the jobs and their seats, and warns about a seat whose harness isn't installed. The terminal shows which seat ran each lens.

### Fixed

- Right after linking a repository or group, every open pull request was skipped as "waiting for pushes to settle", even ones pushed days ago with a green pipeline: the wait counted from when the crew first saw the commit. It now counts from the host's last update, and the message says what it means (pushed a moment ago).
- An attendant run that hit its usage limit didn't pause its harness, so the next cycle tried it again.

## 0.11.0 — 2026-11-20

A second account on GitLab with one pasted token, and every first-run flow walked through and fixed.

### Fixed

- `doctor` and the setup said glab wasn't signed in, or hid a company GitLab, whenever another configured host didn't answer: `glab auth status` checks hosts one after another and gave up after the first slow one. Each host in glab's config is now checked on its own, at the same time, for 8 seconds at most.
- Answers that ask the git hosts first (who you are on each, a large GitLab group) were cut after 10 seconds, leaving the page waiting forever. The dashboard's server now waits up to two minutes, and the setup keeps the hosts it showed while it checks again.
- Linking a repository, or resuming a paused one, now starts a check right away instead of at the next cycle.
- The Docker image named the version about to be released, so building it from main between a version bump and its release failed. It now installs the latest published release unless you pin one with `--build-arg VERSION=`.
- The second-account setup was a dead end without a linked GitHub repository, and had nothing for GitLab: every button stayed disabled. It now starts with where the account will review, links a repository, organization or group right on the page when nothing is linked, and then takes the path of that host.

### Added

- `crewreview status`: whether the crew runs on this computer, what it's doing, when it checks next and what waits in the inbox. Exits 3 when it isn't running.
- Prove any agent not proven yet from Harnesses & limits, the built-in ones included, not only those that need the proof to review.
- When a preview finds only your own pull requests, it says how to have them reviewed (Whose pull requests: everyone's) and approved (a second account), with a link to the setup.
- A second account on GitLab with an access token: a group or project access token creates a bot account by itself, so nobody signs up. The app opens the token page of your group or project, lists what to fill in, and you paste the token. It checks who the token belongs to, refuses your own, asks each place what the account can do there (can approve, read only, no access) and uses it only where it reaches. A group token covers its subgroups.
- On GitHub, the second account can sign in by pasting a classic token of it, instead of the `gh` sign-in code: the crew accepts its invitations, checks the access and uses it.
- Pasted tokens live in the system keychain (macOS Keychain, Windows Credential Manager, libsecret on Linux), never in a file; a repository refers to one as `keychain:<host>/<user>`.

## 0.10.0 — 2026-11-20

More agents (Antigravity, OpenCode, Gemini CLI), proven from the app, and a setup that knows your company GitLab.

### Fixed

- The setup showed "no login" for gitlab.com while glab was signed in to a company GitLab. It now lists the hosts gh and glab are actually signed in to (a configured host whose token fails doesn't count), and shows gitlab.com only when no other GitLab is known.
- Previewing a GitLab group by its address (`gitlab.example.com/group/subgroup`) treated it as a project and failed with "404 Project Not Found". The preview now asks GitLab whether the path is a group, as linking does, and then covers its subgroups. For an organization or group it also says how many repositories it holds and names the ones with open pull requests.

### Added

- Antigravity (`agy`), OpenCode and Gemini CLI built in, over the Agent Client Protocol: they show up when installed, with no config. Crewreview answers their permission requests, so read-only holds, and they review once they pass the read-only proof. Antigravity 1.5.13 passes read-only and write scope, so it can answer reviews too.
- Prove an agent's read-only lock from the app (setup and Harnesses & limits), instead of `doctor --conformance` in a terminal. It runs in the background and the list shows the result.

### Changed

- The website counts visits with GoatCounter (no cookies, nothing personal; a line in the footer says so), including downloads and copied install commands as events, so it's clear where people come from and what they do next. Links to it from the README, the Claude Code plugin, Homebrew, Scoop, the app and the launch posts carry `?ref=` for that.

## 0.9.0 — 2026-11-20

Run it from the app: settings, open at login, pausing repositories, and approvals from the menu bar.

### Added

- Settings in the app: everything under Limits and schedule is now a form (how often to check, peak hours, reviews and answers per check, keep-awake, agents at once, runs per day, time limits, the agent for reviews and the verifier, waits after a push or new comments, automatic approvals, update checks). Saving changes only those lines of config.toml, your comments included, and the crew uses the new values at once.
- Open at login, from the app's settings as well as its menu.
- Choose the agent for reviews right in the setup: a "Use for reviews" button on each agent that's ready. The settings have it too.
- Approve from the menu bar (macOS) or the tray: Inbox lists what waits for you, each item with Approve (after a confirmation that names the pull request, since it posts on the host), Open (that item in the dashboard) and Discard. A notification says how it went.
- Pause a repository or a whole organization without unlinking it (the Active switch, or `crewreview repo set <id> --paused on`): no reviews or answers until it's back on. A repository paused on its own stays paused inside an active organization.

## 0.8.0 — 2026-11-20

A first contact that looks the part: a disk image that says what to do, a native app icon, and the next steps on the website right after the download.

### Changed

- The macOS disk image says what to do: "Drag Crewreview into Applications", an arrow from the app to the Applications folder, and a sharp background on Retina screens. The icon labels stay readable in light and dark mode, and hidden files stay out of view even when Finder shows them. The image is now built with dmgbuild, which writes the layout into it, because Tauri's skipped its layout on CI.
- A new app icon: transparent corners instead of white ones, and on macOS the margins and shadow of a native icon.
- The website: right after you click download, it shows the next three steps for your system, with a short animation (dragging into Applications on macOS, the SmartScreen warning on Windows, chmod on Linux). Reduced motion is respected.

## 0.7.1 — 2026-11-20

The desktop app finds your agents and your GitHub login when opened from the Dock.

### Fixed

- The desktop app found no agent and no GitHub login when opened from the Dock, Finder or a desktop launcher: such an app starts with a bare PATH (/usr/bin:/bin), not your terminal's. The crew it starts now takes PATH, and the few variables the background service keeps, from your login shell, plus the usual install folders. Program lookups now always use the current PATH.

## 0.7.0 — 2026-11-20

The second account, set up from the app: you create it and type one code; the app does the rest.

### Added

- A guided setup in the app for the second account that posts your reviews (Repositories → Post reviews as → Set it up step by step, or from the first-run setup). GitHub only lets a person create the account and type its sign-in code; the app does the rest:
  - it checks the username and refuses your own;
  - with your account, it invites the new one to your GitHub repositories with write access;
  - it signs the new account in to gh with a one-time code you type at github.com/login/device. No browser is opened for you, so you can use a private window. Then it switches gh back to your account, whatever happened;
  - with the new account's token, it accepts the invitations and points the repositories at it.
- The local API answers `/api/account/user`, `/api/account/invite`, `/api/account/signin` (start, follow, cancel) and `/api/account/accept`.

## 0.6.0 — 2026-11-20

For anyone working alone: reviews can post as a second account, so your own pull requests can be approved.

### Added

- Post a repository's reviews as a second account (`crewreview repo set <id> --account my-bot`, or **Post reviews as** in the dashboard), so someone working alone can have their own pull requests approved: GitHub doesn't let you approve your own. The token comes from `gh`, which keeps several accounts per host, or from an environment variable with `env:VARIABLE` (GitLab, Docker). The account is checked before it's saved, your own is refused, and a review whose account can't be found waits in the inbox instead of posting as you.

## 0.5.1 — 2026-11-20

Fixes for the first-run setup, found by using it against a real crew.

### Fixed

- The setup page said the agent for reviews wasn't ready when `harness.default` is `auto`, the default. It now names the agent `auto` picks; `/api/harnesses` marks it as `chosen`.
- A preview that failed said it couldn't link, and a dashboard that lost its crew showed "TypeError: Failed to fetch". Both now say what happened.
- "Watching 0 repositories" and "0 repositório" read naturally in every language.

## 0.5.0 — 2026-11-20

Easier to start, alone or as a team: a first-run setup, and a Docker image for a shared team machine.

### Added

- A first-run setup in the dashboard and the desktop app. While nothing is linked it opens by itself and goes through the agents and their login, access to GitHub or GitLab (and as whom), a preview of what a repository or organization would start, and linking it in inbox mode. Later it's one click away, under Repositories.
- A Docker image for a shared team machine, where one bot account reviews the team's pull requests ([guide](docs/team-machine.md)). It installs the release binary only after checking its signature, comes with Claude Code and Codex, keeps the config, history and agent logins in one volume, and the dashboard is reached over SSH.
- The local API answers `GET /api/hosts` (which git hosts this machine can reach, and as whom) and `POST /api/preview` (what an address that isn't linked yet would start).

### Fixed

- The Homebrew instructions in the README, on the site and in the setup prompt: `brew install Quost/crewreview/crewreview` looked for a tap repository that doesn't exist. It's now `brew tap Quost/crewreview https://github.com/Quost/crewreview`, `brew trust quost/crewreview` (recent Homebrew asks for it) and `brew install Quost/crewreview/crewreview`.

## 0.4.0 — 2026-11-20

For teams: link a whole organization, limits that act on their own, and an attendant that fixes conflicts and red CI.

### Added

- The attendant can fix a conflict with the base and a red CI on your own pull requests (`--conflicts on`, `--ci on`, or the switches in the dashboard). A conflict is merged, never rebased: the base is merged in the work tree, the agent resolves the markers, and the merge commit is pushed as a fast-forward; a conflict it can't fully resolve is undone and left to you. For red CI the agent gets the failing jobs' logs, with secrets taken out. Both run your checks before anything is pushed.
- "What would run now": `crewreview repo preview <id or url>` and a button on each repository in the dashboard show which pull requests a cycle would review, what it would skip and why, and about how many agent runs it would take against today's budget, without reviewing, posting or recording anything. It works for an organization, and for an address you haven't linked yet.
- Limits that act. A harness that hits its usage limit is paused until the time its message gives ("resets 3pm", "try again in 2 hours"; an hour when it doesn't say) and resumes by itself; meanwhile `harness.fallback` (or, with `auto`, the other installed harnesses) takes over. `limits.dailyRuns` caps the agent runs of a day. The dashboard shows paused harnesses and today's runs.
- The computer stays awake while agents work, so a review or an answer isn't cut off by sleep; the screen still turns off as usual. It uses `caffeinate` on macOS, `systemd-inhibit` on Linux and the system's own request on Windows, tied to the daemon's process. Turn it off with `keepAwake = false` in `[schedule]`.
- Link a whole GitHub organization or GitLab group: `crewreview repo add https://github.com/acme`, or the same address in the dashboard. Every repository in it is watched with the organization's settings, new ones too and archived ones never; `--include` and `--exclude` filter by name. One search per cycle finds the repositories with open pull requests. A repository linked on its own keeps its own settings.
- `doctor` shows whether each harness is signed in, here and as the background service would see it, with when Claude Code's login expires and the command that signs it in. The dashboard shows it too.
- The crew checks a harness's login before it starts a job: a signed-out harness is reported once per pull request with the command to fix it, instead of failing every run.

### Changed

- The background service keeps `CLAUDE_CONFIG_DIR` and `CODEX_HOME`, so it uses the same Claude Code and Codex login as the terminal it was installed from. Run `crewreview service install` again to pick this up.
- The dashboard shows the built-in lenses' names in your language, and code in findings and replies as code.

### Fixed

- Counts read naturally in every language: no more "1 replies", "1 revisados" or "0 achado".

## 0.3.0 — 2026-11-19

The desktop app, and a simpler way to install.

### Added

- The desktop app for macOS, Windows and Linux: the dashboard in its own window, the inbox count in the menu bar or tray, a notification when a review or an answer waits for your approval, check now, open at login, and signed updates. It runs the crew it bundles, or shows the one already running as a service. A notarized `.dmg` for macOS (Apple silicon and Intel), an installer for Windows, and an AppImage, `.deb` and `.rpm` for Linux (x64 and arm64).
- `crewreview run --desktop`, how the desktop app runs the crew (documented in `apps/desktop/README.md`).

### Changed

- Release signatures name their file and version in the trusted comment (`timestamp:…`, `file:…`, `version:…`), the format the desktop app's updater checks. `SHA256SUMS` also lists the desktop installers.
- `crewreview update` refuses to replace the copy inside the desktop app, which updates it itself.
- The website's install section: one download button for your system and processor, three short ways to install (the app, one terminal line, Homebrew or Scoop), and a prompt you paste into any AI agent so it installs and sets up Crewreview for you.

## 0.2.0 — 2026-11-19

The public launch: notarized macOS binaries, one-line installers, Homebrew and Scoop, a Claude Code plugin and an MCP server for coding agents, and the website.

### Added

- `crewreview mcp`: a Model Context Protocol server, so coding agents can check a branch with Crewreview, see what it watches, read the inbox, link repositories and explain settings. It never approves, posts or pushes. `crewreview mcp setup` shows how to add it to Claude Code, Codex, Gemini CLI, Kiro, Cursor and OpenCode.
- A Claude Code plugin and marketplace in this repository (`/plugin marketplace add Quost/crewreview`): the MCP server, a skill that teaches agents when and how to use Crewreview, and the `/crewreview` command.
- One-line installers (`install.sh`, `install.ps1`) that check the checksum and, with minisign, the signature; a Homebrew formula and a Scoop manifest in this repository, updated by each release.
- The release workflow signs and notarizes the macOS binaries with a Developer ID when `MACOS_SIGNING` is on.
- The website, in five languages, built from `site/` with `bun run site`, with a sponsor section.
- Sponsor links (GitHub Sponsors, Buy Me a Coffee) in `.github/FUNDING.yml`.

## 0.1.0 — 2026-11-19

The first release: a crew of AI agents that reviews pull requests and answers the reviews on yours, locally, with the harnesses you already use.

### Added

- `crewreview local`: reviews the current branch against its base with parallel read-only lenses (correctness, security, architecture, tests, UI), checks every finding points at a real file and line, merges duplicates, runs a verifier that can confirm, downgrade or drop findings, and decides the verdict with a fixed rule.
- Harness adapters for Claude Code, Codex CLI and Kiro CLI, a generic Agent Client Protocol client, and custom CLIs described in config.
- `crewreview doctor`, with `--conformance` to prove each harness's read-only lock with a real run.
- Repository lenses in `.crewreview/lenses/`.
- Interface in English, Brazilian Portuguese, Spanish, German and Simplified Chinese.
- Pull request review on GitHub and GitLab (cloud and self-managed): `crewreview repo add|list|set|remove`, `review <repo> <number>`, `inbox [show|approve|discard]`, `once` and `run`.
- New repositories start in inbox mode: reviews wait for your approval before they're posted; `--mode auto` posts right away.
- Reviews skip drafts, bots, skip labels, commits already reviewed (also detected from Crewreview's own markers on the host) and pushes that only merged the base; they wait for pushes to settle and for CI.
- Each review reads the description, the discussion so far, CI and the changes since the last review, never repeats a point already made, and posts inline comments where the diff allows, the rest in the summary.
- An inbox review whose pull request got new commits is refused as stale instead of describing old code.
- The attendant (`crewreview attend`, `[repo.attend]`, `--attend off|inbox|auto`): answers review comments on your own pull requests by fixing, replying, declining or leaving it to you, in a worktree of Crewreview's mirror; commits with your identity, pushes without force, replies, resolves fixed threads and asks for a re-review. Only people with write access steer it. Optional checks run before pushing, with one retry. Sensitive files always wait for approval.
- The polish loop (`--polish on`): the attendant also takes the findings Crewreview's reviewer left on your pull request, for up to `maxPolishRounds` rounds.
- `doctor --conformance` also proves each harness writes only inside its working folder; the attendant refuses harnesses that didn't pass.
- The dashboard (`crewreview ui`, served by `crewreview run`): agents at work live, the activity log, the inbox with approve and discard, history, repositories with review and attendant switches, harnesses and limits with today's usage. Light and dark, phone width, five languages.
- A local API on 127.0.0.1 with a per-start token, Host checks and a live event stream.
- `crewreview service install|uninstall|status`: launchd on macOS, systemd --user on Linux, a logon task on Windows.
- `crewreview update`: installs the newest release only after checking the minisign signature of SHA256SUMS and the binary's checksum; the daemon checks daily and can install by itself.
- `crewreview attend --retry` gives given-up items another chance; login and quota failures no longer use up attempts.
