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
