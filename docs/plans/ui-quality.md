# Dashboard quality: from proof of concept to product

The plan to make the dashboard (`apps/web`) feel finished: calm to look at, quick to work in, honest when something fails, and plain to read. It comes in phases; each one ships on its own and leaves the dashboard better than it found it.

## What exists today

- Twelve pages in a flat sidebar, routed by the address hash (`#/inbox?item=r12`). Each page fetches its own data with `api.get` and bumps a counter when the daemon sends a `changed` event over the WebSocket.
- One stylesheet (`styles.css`) with color tokens for light and dark, and a handful of shared pieces in `ui.tsx` (`Card`, `Pill`, `Badge`, `Toggle`, `Segmented`, `Dialog`).
- Every string goes through `@crewreview/i18n` in five languages; forms with a draft warn before you leave them.

What's missing:

- **No scales.** Spacing, font sizes and radii are written by hand on each rule: more than a dozen font sizes, three radii that nearly match, and paddings that differ by a pixel or two.
- **Two of everything.** `Pill` and `Badge`, `.stat` and `.stat-card`, `.notice` and inline `.bad-text` messages: each concept has more than one look.
- **Failures look like nothing.** Until recently several pages turned a failed request into an empty list, and some actions failed in silence.
- **The page decides, not the address.** Only the inbox keeps its selection in the URL; a reload loses your place everywhere else.
- **The whole app re-renders every second** to keep relative times fresh.
- **Words from the code.** Harness, lens, attendant, conformance, seat: the main screens use them before explaining them.

## Phases

### 0. Quick fixes

Bugs a review of the dashboard found, fixed without changing its structure: classes used but never styled (or styled but never used), a global `.add` rule that broke the diff view, a failed load shown as an empty list, native `confirm()` boxes, the inbox jumping to the top after each approval, contrast below AA in the dark theme, layouts that overflow at the desktop app's smallest window (420×560), and a setup page that said "missing" without saying how to get it.

### 1. Design system

- **Tokens for every scale:** spacing (4px base), type (at most seven sizes), radius (three), shadow, and z-index, next to the color tokens that exist today. No raw pixel values in page styles.
- **One icon set,** drawn for the product, with a size per type step. No emoji or text arrows as icons.
- **One component per concept:** a status chip, a button with its variants, a notice, a stat, a field row, a section header. The duplicates go.
- **Density:** a comfortable and a compact setting, from the same tokens.
- **Motion:** one duration and easing per kind of change, all of it off under `prefers-reduced-motion`.
- **Contrast:** WCAG AA in both themes, checked by a test that reads the tokens: 4.5:1 for text, 3:1 for control borders and focus rings.

### 2. Front-end foundation

- **A hash router with parameters:** every page and every selection has an address (`#/repos/acme-shop`, `#/inbox/r12`), and the back button works.
- **A cached data layer:** one store keyed by request, invalidated by the WebSocket `changed` events instead of a counter per page, so two pages asking for the same list ask once.
- **Hooks for the two shapes of work:** `useResource` (loading, data, error, retry) and `useAction` (busy, result, error, undo).
- **Toasts** for results of actions, so messages stop pushing the page down.
- **Empty, Error and Skeleton states** as components, used by every list.
- **A `components/` folder** for the shared pieces, one file each.
- **No app-wide re-render every second:** a relative time updates itself.

### 3. Information architecture

At most seven items in the navigation, in three groups:

- **Work**
  - **For you** (the home page): one queue of what waits on you: inbox items, your pull requests the crew is stuck on, tasks waiting for approval.
  - **Now**: what the crew is doing.
  - **Reviews**: the review queue.
  - **My pull requests**.
  - **Tasks**.
- **Insights**
  - **Activity**: history and statistics in one place.
- **Configure**
  - **Repositories**: a list, and a detail page per repository that shows only what differs from the global settings.
  - **Agents & team**.
  - **Settings**, with its own sub-navigation.

One save model everywhere: a form keeps a draft, shows what changed, and saves with one button (or saves each change at once, but never both on the same page).

### 4. Review workflow

The inbox is where the product earns its keep, so it gets the most care:

- **Edit before posting:** drop a finding, change its severity, or edit its text.
- **Code context** around each finding, with a link to the line on the host.
- **A preview of exactly what gets posted:** the summary, each inline comment, and the verdict.
- **Post with a short undo window** instead of a confirmation.
- **Keyboard first:** `j`/`k` to move, `a` to approve, `d` to discard, `e` to edit, and a `⌘K` palette for everything else.
- **Filters and bulk actions:** by repository, kind and severity; discard or approve several at once.
- **Deep links** to an item, a finding and an agent run.
- **Agent run drill-down:** what each agent read, ran and proposed, and why the verifier kept or dropped it.
- **Feedback per finding:** useful or noise, kept on this machine, to tune the lenses later.

### 5. Plain words and onboarding

- **One glossary** of the product's terms, written once and linked from wherever a term appears.
- **A one-line hint** under each setting, with "learn more" for the rest.
- **Setup without dead ends:** every "missing" or "not signed in" says what to run or where to go, and checks again by itself.
- **Copy buttons** for every command.
- **Progress:** what's done and what's left, on the setup page and on the home page until the first review is posted.

### 6. Guardrails

- **An end-to-end smoke test** in CI that opens every page of the demo dashboard (`scripts/demo-dashboard.ts`) and fails on a console error.
- **Accessibility checks** (axe) on the same pages, in both themes.

## How we know it worked

| Measure | Target |
|---|---|
| Items in the navigation | 7 or fewer |
| Keys to approve the selected inbox item | 1 or 2 |
| Time from install to the first review in the inbox | under 5 minutes |
| Pages that show a failed load as empty | 0 |
| Contrast | WCAG AA in both themes |
| Font sizes | 7 or fewer |
| Unexplained jargon on the main screens | none |

## The dashboard through `ux-heuristics`

The first pass of the deep design lens on the dashboard, page by page, with what was fixed and what is still open:
[docs/reviews/dashboard-2026-12.md](../reviews/dashboard-2026-12.md).
