# Flows: dashboard

The Flows pages' notes. The dashboard's rules are in `../../../AGENTS.md`, and the API's in
`backend/app/features/flows/AGENTS.md`.

- `module.ts` adds the pages at `/flows` (the catalog, a flow and a run), its tab right
  after the Playground, and what opens them (`flows.view`). The tab's `useFlowsBranch` folds
  its sidebar row open to each flow, with its runs as badge. Flows are code: there is no New
  flow.
- Starting a run, and cancelling, resuming and deleting one, need `flows.run`. The pages
  hide what a role can't do (`useCan(...)`): without it a flow's page shows its prompts and
  runs, and no form.
- Its keys and endpoints are its own (`hooks.ts`): `/flows`, `/flows/runs` (every flow's,
  or one's with `?flow=`), `/flows/{name}/runs` and `/flows/runs/{id}`. The pages poll a run,
  and a page of runs, while one is queued or running.
- A flow's form is built from its input's JSON schema (`form.ts`): a Textarea for a string,
  a NumberField for a number or integer (its `minimum`, `maximum` and `multipleOf`; a number
  takes two decimals without one), a Switch for a boolean, and JSON typed into a Textarea for
  any other type. It opens at the schema's defaults; a blank field is left out (the flow
  takes its default) and a blank required one keeps Run off. The API's 422 says what doesn't
  fit, on the form, until the input changes.
- The model is a provider's (a Select of the enabled ones) and one of its models
  (`CatalogModelPicker`), its first listed model until another is picked.
- Runs are a server-paged table (`FlowRuns.tsx`): every flow's on Flows, with a Flow
  column, and one flow's on its page.
- A run's page is its input, its steps (the checkpoints, each opening what it returned in a
  drawer), its output and its model calls, beside its usage. Resume runs a failed or
  stopped run again, and the steps that finished give what they returned; Delete returns to
  the flow's page.
