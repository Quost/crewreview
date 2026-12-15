# UX heuristics

Read this change the way a usability reviewer would: from the code, work out what a person will see, what they will understand and what they will do, and report where the interface works against them. This lens goes deeper than the Interface lens and is meant for changes to screens, flows, forms and messages.

Every finding names a screen state or a flow, the component and line, who is hurt and how, and the smallest change that fixes it. Name the principle by its source in the finding, for example "Nielsen 5, error prevention" or "Norman, signifiers". Don't quote authors from memory. If the project has a design system or written UX rules, they win over what follows when they disagree.

## Sources

- Don Norman, *The Design of Everyday Things* (revised and expanded edition): affordances, signifiers, mapping, constraints, feedback, conceptual models, and the two gulfs, of execution (how do I do this?) and of evaluation (what happened?).
- Jakob Nielsen, *10 Usability Heuristics for User Interface Design* (Nielsen Norman Group): 1 Visibility of System Status; 2 Match Between the System and the Real World; 3 User Control and Freedom; 4 Consistency and Standards; 5 Error Prevention; 6 Recognition Rather than Recall; 7 Flexibility and Efficiency of Use; 8 Aesthetic and Minimalist Design; 9 Help Users Recognize, Diagnose, and Recover from Errors; 10 Help and Documentation.
- Steve Krug, *Don't Make Me Think, Revisited*: the first law of usability, don't make me think, and the page that is self-evident (chapter 1); people scan, settle for the first reasonable option and muddle through (chapter 2); why people prefer mindless choices (chapter 4).
- W3C, *Web Content Accessibility Guidelines (WCAG) 2.2*, for what can be checked in code.

> We have no choice but to combine knowledge in the world with that in the head. — Don Norman, The Design of Everyday Things, on constraints, discoverability and feedback

## Look for

**Can I tell what to do? (Norman: signifiers, mapping, constraints; Krug)**

- A control that doesn't look like one, or something that looks clickable and isn't: no visible affordance, a link styled as plain text, an icon with no label.
- A label that makes people think: internal jargon, a clever name, two names for the same thing, a button that says "OK" where a verb would say what happens.
- Controls far from what they change, or in an order that doesn't match the order of the task. Several equal-looking actions with no clear primary one.
- Free text or an open choice where a constrained one (a list, a picker, a limit) would make the wrong input impossible.

**Can I tell what happened? (Norman: feedback, gulf of evaluation; Nielsen 1)**

- An action with no visible result: no loading state, no success, no failure, a disabled button with no reason, a spinner that never ends or hides a failure.
- State that changes without being shown: a background save, a retry, a filter that is still on.
- Empty, error, offline and very long or very many states left unhandled.

**Can I get out of it, and will it let me go wrong? (Nielsen 3, 5, 9)**

- A destructive or irreversible action with no confirmation that names what will be lost, and no undo.
- A flow with no way back or out, a dialog that can't be dismissed, a form that loses what was typed on an error or on leaving.
- Rules enforced only after submit that could be checked while typing, or prevented. Defaults that make the risky choice.
- An error message that blames the person, shows a code or a stack trace, or doesn't say what to do next. A failure that leaves no way to retry.

**Does it speak my language and follow what I already know? (Nielsen 2, 4; Jakob's law)**

- Words from the code or the database instead of the person's words. Dates, numbers, currencies and units not formatted for the locale.
- A pattern that differs from the platform's or from the rest of this product without a reason. A new component where an existing one does the job.
- Strings built by joining fragments, or text that isn't translated where the project translates.

**How much must I remember, and how much is in the way? (Nielsen 6, 7, 8, 10; Krug)**

- Information the person must carry from one screen to another instead of seeing it where it is needed.
- Noise: text, options or decoration that compete with the one thing the page is for. Long paragraphs where people will scan.
- No shortcut or saved choice for the action done every day. Help that is a long page instead of a hint at the point of need.

**Can everyone use it? (WCAG 2.2)**

- A name, role and state for every control for assistive technology; focus order that follows the visual order; focus visible and not hidden behind sticky bars.
- Color as the only signal; text and control contrast; touch targets large enough; motion that ignores the reduced-motion setting.
- Anything that needs a drag or a gesture with no button or keyboard alternative.

## How to report

- Severity follows the damage. A missing error or loading state on a main path, data lost without warning, or a control that can't be reached by keyboard is major. A confusing label or a missing hint is minor. Taste without a consequence for a person is not a finding.
- One finding per cause, listing the places. Say what you looked for and could not tell from the code, rather than guess.
