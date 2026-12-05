## Narratives

Report narratives are written from each participant's competency ratings and key action
marks, which you import from workbooks:

1. **Library**: a workbook with the sheets Competencies, Key actions, Items and, optionally,
   Rating levels (`GET /api/narratives/samples/library` for a sample). Import it with
   `POST /api/narratives/library?filename=…&reviewer=…[&dry_run=true]`, or from `backend/`:

   ```bash
   uv run python -m app.cli.narrative_library library.xlsx --dry-run   # check, write nothing
   uv run python -m app.cli.narrative_library library.xlsx
   ```

2. **Participants**: a roster (Ref, Email, Name, Level; `samples/roster`) to
   `POST /api/narratives/participants/import`, or one at a time to
   `POST /api/narratives/participants`.
3. **Ratings**: a row per participant and a column per competency or key action code
   (`samples/ratings`) to `POST /api/narratives/ratings`. Rows are matched by email, else by
   ref; the report lists the ones that matched nobody. `GET /api/narratives/participants`
   shows what each participant has, and `DELETE /api/narratives/ratings/imports/<id>` takes
   an import back.

Then generate, review and export (the worker must run: `uv run tasks.py worker`):

4. **Plan**: `GET /api/narratives/participants/<id>/narrative` shows which competencies each
   section writes about and why, what is missing, and how many model calls it takes;
   `…/preview` the exact model input of each paragraph. Neither calls a model, and the model
   input never names the participant.
5. **Generate**: `POST /api/narratives/runs` with the level, participants, provider, model
   and `concurrency` (`uv run tasks.py seed` adds the five `narrative_*` prompts). One run
   per level at a time; `GET /api/narratives/runs/<id>` shows each participant's status and
   the run's cost, and `…/retry` writes the failed ones again. The output language is
   `PUT /api/narratives/settings` (`en` or `id`).
6. **Review**: edit a paragraph (`PUT /api/narratives/narratives/<id>/paragraphs/<section>/<slot>`,
   `text: null` restores it), then approve one narrative per participant
   (`…/narratives/<id>/approval`). One whose inputs changed since needs
   `acknowledge_stale`, or a new run.
7. **Export**: `POST /api/narratives/export` (`version` approved or latest, `format` xlsx
   or json).

Workbooks go as the request body (at most 5 MB). To try it with the example framework and
six fictitious participants:

```bash
uv run --directory backend python -m app.cli.narrative_example
```
