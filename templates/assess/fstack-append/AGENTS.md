## Assessment narratives

This project comes from fstack's **assess** template: the default template plus report
narratives written from imported competency ratings. They are a module (above) named
`narratives`. **`docs/narratives.md` is the spec**, numbered by section; the service
docstrings cite it (`Spec: docs/narratives.md §7`). Change a rule there and in the code
together.

Domain:

- **Library**, per level (a framework, one per job level say): competencies
  (`master_competencies`), their key actions with the activity phrase a paragraph names each
  by (`master_key_actions`), and the numbered items of each competency's strengths,
  development and advice lists (`master_library_items`). Codes are unique within a level; a
  ratings workbook names its columns by them.
- **Rating levels** (`master_rating_levels`): each score's label and interpretation, and the
  band of mean ratings it covers (the overall category).
- **Participants** (`trans_participants`): ref, email (lower case), name and level.
- **Ratings** (`trans_rating_imports`, `trans_competency_ratings`, `trans_key_action_marks`):
  a rating per competency (a rating level's score) with the assessor's note, and a mark
  (`+`, `/`, `-`) with an optional score per key action. An import replaces every row of
  each participant it matches (email in any case, else ref), and those rows keep its id:
  deleting the import deletes them. `input_digest` covers a participant's inputs;
  `revision` grows when it changes.
- **Narratives** (`trans_narrative_runs`, `…_run_participants`, `trans_narratives`,
  `trans_narrative_paragraphs`, `…_points`, `…_point_actions`): a run pins its provider,
  model, published prompt versions, rules and output language. A narrative keeps each
  paragraph with the payload as sent and its digest, and the library items (points) and
  key actions it was written from.
- **Output language** (`en` or `id`): the core's `sys_settings` key `narrative_language`
  (`services/narratives/settings.py`), no table of its own.

Pipeline (`services/narratives/`): import (`library`, `levels`, `participants`, `ratings`,
through `workbook`) → read a participant's inputs (`inputs`) → rank the competencies
(`ranking`, pure, versioned in `RULES`) → plan the units and build each one's payload
(`selection`, pure: `SECTIONS`, `ALLOWED`) → queue a run and write it in the worker
(`generate`, job `narrative.generate`) → check each answer (`checks`, through the core's
`validate_output`) → review, approve and see what went stale (`review`, `preview`) →
export (`export`).

Rules:

- **The app never puts the participant's name, ref, id or email in a payload.** The name
  is for the dashboard and exports. The assessor's note goes to the competency summary as
  written (it isn't redacted), so `inputs.naming` skips a participant whose note holds
  their full name, email or ref; a first name or anyone else's name gets through, so
  notes should name nobody. Payloads carry labels, never scores, and an explicit `"none"`
  for what is missing.
- **One model call per paragraph, outside any transaction.** A participant is saved, all
  its paragraphs at once, only when every one passed its checks, in a transaction that
  checks the job's lease first. No section reads another section's text.
- **Rules are versioned.** To change the ranking, add an entry to `ranking.RULES` and point
  `RULE` at it; to change what a section is written from, bump `selection.RULE`. Narratives
  written under the old rule then show as stale. Never change what a rule name means.
- Prompts are `prompts/narrative_<section>.md`: English instructions in the system part,
  `Narrative input:` and `{{payload}}` (the only variable) in the user part. The output
  language is a setting; a new language needs its `FORBIDDEN` list in `checks.py`.
- Imports go through `services/narratives/`, from the API or a CLI alike. A workbook is the
  request body as it is, read after `Actor` (`api/routes/narratives.py`, `MAX_BODY_BYTES`
  5 MB), with its file name and the reviewer in the `X-Filename` and `X-Reviewer`
  headers, URL-encoded (never the query: the access log keeps it); the JSON bodies there
  are read the same way. Those routes are `async` to read the body, so their database
  work goes through `run_in_threadpool`. `workbook.py` holds the limits and parses only
  the sheets an import reads. An import checks everything before it writes, and refuses
  with one 422 naming the rows.
- Who did it is the reviewer's name the dashboard keeps (`reviewer`), stored as
  `imported_by`, `updated_by`, `created_by`, `edited_by` or `approved_by`. Audit actions are
  `narrative.*`.
- Tables: plain `master_`/`trans_`/`sys_` names in `app/db/tables_narratives.py`, no
  `assess_` or module infix, and no foreign key into the core's tables (jobs, providers
  and prompts are plain ids).
- Tests build their workbooks with openpyxl (`tests/narrative_workbooks.py`; the fixtures
  are `tests/narrative_fixtures.py`, taken with `pytest_plugins`): no binary files.

Code map:

- Backend: `app/db/tables_narratives.py`; `app/services/narratives/` (imports: `workbook`,
  `library`, `levels`, `participants`, `ratings`, `example`; generation: `settings`,
  `ranking`, `selection`, `inputs`, `checks`, `preview`, `generate`, `review`, `export`);
  `app/api/routes/narratives.py` with `app/schemas/narratives.py`;
  `app/workers/handlers_narratives.py`; `app/llm/outputs_narratives.py`;
  `prompts/narrative_*.md`; `app/cli/narrative_library.py` and `narrative_example.py`;
  the template's revisions, `alembic/versions/*_1???_*.py`.
- Frontend: `frontend/src/features/narratives/` (`module.ts` adds its pages, tabs and
  Configure entries).
- Tests: `backend/tests/test_narratives_*.py` and the frontend's `*.test.ts(x)` beside
  the code.

The example (`services/narratives/example.py`: the "Operations Lead" framework and six
fictitious participants) loads with `uv run python -m app.cli.narrative_example` in
`backend/`, and is what `GET /api/narratives/samples/<kind>` serves. Replace it with your
own framework: nothing else reads it.

Revisions: the template's ids are 1001–1999, and yours stay Alembic's hex ids. When fstack
adds a default revision, it ships an empty join revision with it (default's new head
first), so the template has one head again; if you have revisions of your own, run
`uv run python -m app.cli.merge_heads` in `backend/` after that update.

Spec: `docs/narratives.md`.

## Integration

The template's second module, `integration`, computes each participant's key action marks
and competency ratings from the results of several assessment instruments, and gives them to
the narratives in place of a ratings workbook when the workspace's rating source is
`integration`. **`docs/integration.md` is its spec**, numbered by section like the
narratives'; the service docstrings cite it.

Domain:

- **Instruments** (`master_instruments`): a code, a name, a scope (`key_action`, or
  `competency`: one result that every key action of the competency gets), a kind (`colour`;
  `level`, with its range and where its colours change; or `score`, from −1 to 1) and
  whether it is required.
- **A level's parameters and weights** (`master_integration_settings`,
  `master_integration_weights`): the rule, the colour value and the neutral band, and
  weight sets per mille that sum to 1000: the level's default set and custom sets for a
  competency or a key action (a key action uses its own, else its competency's, else the
  default). An instrument at 0 doesn't assess the key action. A save names the revision it
  was loaded at; an older one is a 409.
- **Rating lookup** (`master_rating_lookup`): the rating (a rating level's score) for each
  number of key actions and how many are red, yellow and green. Fill adds combinations from
  the rule in `rules.suggested`.
- **Instrument results** (`trans_instrument_imports`, `trans_instrument_results`): per
  participant, instrument and key action (or competency) a value, a colour or the reason
  there is none (`not_rated`, `not_assessed`, `flagged`), with a note. A workbook has a
  sheet per instrument; an import replaces each matched participant's results of that
  instrument, and deleting it deletes the rows it still holds.
- **What was computed** (`trans_integration_participants`, `…_key_actions`,
  `…_competencies`): statuses (`final`, `provisional`, `pending`; a competency may be
  `no_lookup`), scores, colours, ratings, each instrument's contribution, and the
  parameters' and inputs' digests.
- **Rating source** (the core's `sys_settings` key `rating_source`): `import` (the default:
  ratings workbooks) or `integration`. In `integration`, the outcomes are published to the
  narratives' `trans_competency_ratings` and `trans_key_action_marks` under the
  `trans_rating_imports` row `integration` (`kind` integration), and ratings workbooks are
  refused (409).

Rules:

- **Rules are versioned**, as in the narratives: `rules.py` is pure. To change how a score or
  a rating is computed, add a rule to `RULES` and point the level at it
  (`master_integration_settings.rule`); never change what `integration@1` means.
- A required instrument's missing result (no row, or a reason) keeps the key action
  pending; an optional one's is left out, its weight spread over the others, and makes it
  provisional. The narratives skip a pending participant, saying what it waits for, and flag
  a provisional one (`provisional`).
- **Recompute in the transaction that changed the inputs** (`compute.refresh`): an import or
  a deleted one, the instruments, a level's weights, the lookup, a library import. Nothing
  runs in the background, so what is stored is never behind its inputs. Publishing
  (`compute.publish`) recomputes the narratives' input digests, so a narrative goes stale
  only when a rating, mark or score it read changed; the parameters' digest stays on
  integration's rows.
- Integration builds on the narratives' library, rating levels, participants and
  `workbook.py`. The narratives call into integration only through `integration.config` and
  `integration.compute`, imported inside the function that needs them (at module level it
  would be a cycle); a few of their guards read integration's tables directly.
- Uploads, the reviewer and attribution work as in the narratives (`api/routes/integration.py`
  reuses their header and body helpers); audit actions are `integration.*`. An automated
  assessor adds its results with `results.write`, one import per run.

Code map:

- Backend: `app/db/tables_integration.py`; `app/services/integration/` (`rules`, pure;
  `config` reads the configuration and the rating source; `instruments`, `weights`,
  `lookup` and `results` write; `compute` recomputes and publishes; `source` switches the
  rating source; `overview` and `export` read; `example`); `app/api/routes/integration.py`
  with `app/schemas/integration.py`; `app/cli/integration_example.py`; revision 1002,
  `alembic/versions/20261205_1002_integration.py` (its tables and
  `trans_rating_imports.kind`).
- Frontend: `frontend/src/features/integration/` (Configure → Instruments, Weights and
  Rating lookup; the results imports, statuses and each participant's breakdown sit on the
  narratives' participants board and participant page).
- Tests: `backend/tests/test_integration_*.py`, with their workbooks and setup in
  `tests/integration_workbooks.py`.

The example (`services/integration/example.py`: three instruments on the narratives
example's level, its weights and lookup, and results that show each status) loads with
`uv run python -m app.cli.integration_example` in `backend/`, loading the narratives example
first when it is missing; it switches the rating source to `integration`.

Spec: `docs/integration.md`.
