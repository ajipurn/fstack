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

Workbooks go as the request body (at most 5 MB). To try it with the example framework and
six fictitious participants:

```bash
uv run --directory backend python -m app.cli.narrative_example
```
