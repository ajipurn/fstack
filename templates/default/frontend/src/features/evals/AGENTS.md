# Evals: dashboard

The Evals pages' notes. The dashboard's rules are in `../../../AGENTS.md`, and the API's in
`backend/app/features/evals/AGENTS.md`.

- `module.ts` adds the pages at `/evals` (the list, an eval and a run), its tab right after
  the Playground, and what opens them (`evals.view`). The tab's `useEvalsBranch` folds its
  sidebar row open to each eval.
- Changing an eval or its cases needs `evals.edit`; starting a run, and cancelling, resuming
  and deleting one, `evals.run`. The pages hide what a role can't do (`useCan(...)`): without
  `evals.edit` a case opens to be read. Picking a prompt needs `prompts.view` and picking a
  model `providers.view`: without them the form and Run eval say so.
- Its keys and endpoints are its own (`hooks.ts`). A run's page and a page of runs poll while
  a run is queued or running, and the run's also while it is `stopping`. An open case is read
  again when its row in the run changes.
- `checks.ts` has what each kind of check is called and asks for (`KINDS`), and the names of
  things: a case's, a version's, and `candidateNames`, the shortest that tell a run's
  candidates apart.
- `EvalDialog` makes and edits an eval; the prompt can't change afterwards. `CaseDialogs` has
  the form of a case (a field per variable of the active version and the draft) and the CSV
  import, whose error the API writes.
- `RunDialog` starts with the active version against the draft, when there is one, and says
  how many model calls the run makes. The first candidate is the one compared with. What the
  API refuses shows in the dialog until the candidates change.
- `EvalRunPage` is the comparison. It names no winner: it counts what passed, got better and
  got worse, and puts the cases that got worse first once the run rests. While it moves, the
  cases keep their order, so rows don't jump. A case opens in a drawer with every answer and
  each check's reason; the arrows go through the cases the table shows.
- An error isn't a failed answer: `AnswerChip` keeps them apart, as the counts do.
- `testApi.tsx` has what the page tests share: a page on a fake API, and `settle()`, which
  waits until the page has asked for everything.
