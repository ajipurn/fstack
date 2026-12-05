## Narratives

Report narratives are paragraphs a model writes for each participant (strengths,
development areas, advice, a summary per competency and an executive summary) from their
competency ratings and key action marks, which you import from workbooks or compute from
instrument results ([Integration](#integration)). The app never
sends a model the participant's name, email or ref. The assessor's notes go to the model
as written, so they should name nobody: a participant whose note holds their name, email
or ref is skipped until it is rewritten. The rules are in
[docs/narratives.md](docs/narratives.md).

Try it with the example, a neutral "Operations Lead" framework and six fictitious
participants. After the steps in [Run it](#run-it) (`seed` adds the five `narrative_*`
prompts, and the worker writes the narratives) and a provider in Configure → Providers:

```bash
uv run --directory backend python -m app.cli.narrative_example   # library, rating levels, participants, ratings
```

Then open **Participants**, pick some and generate their narratives. Loading the example
again changes nothing. To replace it, import your own workbooks; the example's are samples
to start from (`GET /api/narratives/samples/library`, `…/roster`, `…/ratings`).

Each step is a dashboard page and an API route (prefix `/api/narratives`). Workbooks go as
the request body (at most 5 MB), with the `X-Filename` and `X-Reviewer` headers
(URL-encoded); the reviewer is the name the dashboard asks for once and records on every
import and change.

1. **Library** (Configure → Narrative library): a workbook with the sheets Competencies,
   Key actions, Items and, optionally, Rating levels. `POST /library` (`?dry_run=true` to
   check it and write nothing), or from `backend/`:

   ```bash
   uv run python -m app.cli.narrative_library library.xlsx --dry-run   # check, write nothing
   uv run python -m app.cli.narrative_library library.xlsx
   ```

2. **Rating levels** (Configure → Rating levels): what each rating means and the band of
   mean ratings that makes the overall category. From the library workbook, a workbook
   with that sheet (`POST /rating-levels`), or edited (`PUT /rating-levels`).
3. **Participants**: a roster (Ref, Email, Name, Level) to `POST /participants/import`, or
   one at a time with `POST /participants`.
4. **Ratings**: a row per participant and a column per competency or key action code to
   `POST /ratings` (or computed by integration, below). Rows match by email, else by ref, and the report lists the ones that
   matched nobody. `GET /participants` shows what each participant has, and
   `DELETE /ratings/imports/<id>` (with `X-Reviewer`) takes an import back.
5. **Plan**: `GET /participants/<id>/narrative` shows which competencies each section
   writes about and why, what is missing, and how many model calls it takes;
   `…/preview` shows the exact model input of each paragraph. Neither calls a model.
6. **Generate**: `POST /runs` with the level, participants, provider, model and
   `concurrency`. One run per level at a time; `GET /runs/<id>` shows each participant's
   status and the run's cost, and `…/retry` writes the failed ones again. The output
   language (English or Indonesian) is `PUT /settings`.
7. **Review**: edit a paragraph (`PUT /narratives/<id>/paragraphs/<section>/<slot>`;
   `text: null` restores the generated one), then approve one narrative per participant
   (`PUT /narratives/<id>/approval`). One whose inputs changed since needs
   `acknowledge_stale`, or a new run.
8. **Export**: `POST /export` with `version` approved or latest and `format` xlsx or json.

## Integration

Integration computes each participant's key action marks and competency ratings from the
results of several assessment instruments (an exercise scored per key action, an interview
rated 1 to 5, a questionnaire's colour per competency), weighted per level. When the rating
source is integration, those are the ratings the narratives are written from, and ratings
workbooks aren't imported. The rules are in [docs/integration.md](docs/integration.md).

Try it on the narratives example:

```bash
uv run --directory backend python -m app.cli.integration_example   # instruments, weights, lookup, results; ratings from integration
```

It loads the narratives example first when it isn't there, and prints each participant's
status: three final, one provisional (a questionnaire result is missing, so the others carry
its weight) and two pending (an interview question wasn't rated; a simulation result is
flagged). Loading it again changes nothing.

Each step is a dashboard page and an API route (prefix `/api/integration`), attributed to
the reviewer like the narratives' (workbooks with `X-Filename` and `X-Reviewer`, JSON bodies
with `reviewer`):

1. **Instruments** (Configure → Instruments): a code, a name, a scope (per key action, or one
   result per competency), a kind (a colour; a level, with where red ends and green starts;
   or a score from -1 to 1) and whether it is required. `PUT /instruments` saves the list.
2. **Weights** (Configure → Weights): per level, the colour value, the neutral band and the
   weight sets: the default set and custom sets for a competency or a key action, each
   adding up to 100% (0% leaves an instrument out). `PUT /levels/<level>` with the revision
   you loaded.
3. **Rating lookup** (Configure → Rating lookup): the rating for each mix of red, yellow and
   green key actions. `POST /lookup/fill` fills it from a rule, `PUT /lookup` saves your
   edits.
4. **Results**: a workbook with a sheet per instrument, titled with its code: a row per
   participant, a column per key action code (competency code, for an instrument per
   competency), `<code> note` beside any, and `not rated`, `not assessed` or `flagged` where
   there is no result. `GET /results/template` gives one to fill in; `POST /results` imports
   it (rows match by email, else ref), replacing each participant's results of the
   instruments it has, and `DELETE /results/imports/<id>` takes an import back.
5. **Rating source** (Configure → Instruments): `PUT /source` with `integration` publishes the
   computed ratings to the narratives and refuses ratings workbooks; `import` goes back.
6. **Check**: `GET /participants` gives each participant's status (final, provisional or
   pending, with what it waits for) and `GET /participants/<id>` the breakdown per key
   action and instrument. The narratives skip pending participants and flag provisional
   ones.
7. **Export**: `POST /export` with an optional level and participants (xlsx).
