## Assessment narratives

This project comes from fstack's **assess** template: the default template plus report
narratives written from imported competency ratings. Its parts are modules (above), named
`narratives`.

- **Library**, per level (a framework, one per job level say): competencies
  (`master_competencies`), their key actions with the activity phrase a paragraph names each
  by (`master_key_actions`), and the numbered items of each competency's strengths,
  development and advice lists (`master_library_items`). `library_digest` covers a
  competency's three lists. Codes are unique within a level; a ratings workbook names its
  columns by them.
- **Rating levels** (`master_rating_levels`): each score's label and interpretation, and the
  band of mean ratings it covers (the overall category).
- **Participants** (`trans_participants`): ref, email (lower case), name and level. The name
  is for the dashboard and exports only: never put it, or the ref, in a model's input.
- **Ratings** (`trans_rating_imports`, `trans_competency_ratings`, `trans_key_action_marks`):
  a rating per competency (a rating level's score) with the assessor's note, a mark (`+`,
  `/`, `-`) and an optional score per key action. An import replaces every row of each
  participant it matches (email in any case, else ref) and those rows keep its id: deleting
  the import deletes them. `input_digest` covers a participant's level, ratings and marks;
  `revision` grows when it changes.
- **Narratives** (`trans_narrative_runs`, `…_run_participants`, `trans_narratives`,
  `trans_narrative_paragraphs`, `…_points`, `…_point_actions`): a run pins its provider,
  model, published prompt versions, rules and output language; a narrative keeps each
  paragraph with the payload as sent and its digest, and each paragraph the library items
  (points) and key actions it was written from. `sys_narrative_settings` (revision 1002)
  holds the output language (`en` or `id`): the module's own, not the core's sys_settings.

Generation (`services/narratives/`):

- **Ranking** (`ranking.py`, pure, versioned in `RULES`): strengths are the top two rated
  competencies with a `+` or `/` key action (by rating, mean score, `+` count, `/` count,
  framework order; fewer is `strengths_short`, never padded); development the up to two
  rated at most `DEVELOPMENT_AT_MOST` with a `-` key action that aren't strengths. Each row
  records its role, slot and `decided_by`. Change a rule by adding a new entry: narratives
  written under the old one go stale.
- **Sections** (`selection.py`, `SECTIONS`): strengths, development (closed by its `/` key
  actions from the strengths list), advice (follows development), competency_summary (every
  rated competency), executive_summary (three paragraphs, with the overall category from the
  rating levels' bands). One model call per paragraph; no section reads another's text; a
  section without candidates is left out with the reason. The model picks the numbered
  library items itself and reports them in `used_items`.
- **Payloads** carry labels, never numbers, never the participant's name, ref or id, and an
  explicit `"none"` for what is missing. A key action without an activity phrase is named by
  its name, and the plan flags it.
- **Checks** (`checks.py`, through `validate_output`, one correction then the participant
  fails): items offered, fitting their marks (`ALLOWED`), used once, every key action
  covered; one paragraph, no framework codes, no digits, no forbidden terms (`FORBIDDEN`, a
  list per output language: add one with a new language).
- **The job** `narrative.generate` (`generate.py`, `workers/handlers_narratives.py`): one run
  per level queued or running; prompts must be published and use `{{payload}}` only; calls
  outside transactions, `concurrency` participants at once (default 4, at most 16); a
  participant is saved when all its paragraphs passed, in a transaction that checks the
  lease first. Retry (`jobs.requeue`) runs only the failed participants in the same job.
- **Staleness** (`preview.py`): `source_digest` (level, rules, ratings, marks, scores) per
  narrative, `payload_digest` per paragraph (library, activity phrases, labels, note,
  language). Approving a stale one needs `acknowledge_stale`; approving withdraws the
  participant's other approval; edits keep the generated text (Restore).
- Prompts are `prompts/narrative_<section>.md` (English instructions, `Narrative input:` and
  `{{payload}}` in the user part); their schemas are `app/llm/outputs_narratives.py`.

Rules:

- Imports go through `services/narratives/`, from the API or a CLI alike. A workbook is the
  request body as it is, read after `Actor` (`api/routes/narratives.py`, `MAX_BODY_BYTES`
  5 MB); the JSON bodies there are read the same way. `services/narratives/workbook.py` holds
  the limits: 50 MB unpacked, 10,000 rows a sheet, read-only and values only, a header in
  the first 10 rows with each column once. An import checks everything before it writes,
  and refuses with one 422 naming the rows at fault.
- Who did it is the reviewer's name the dashboard keeps (`reviewer`), stored as
  `imported_by`, `updated_by`, `created_by`, `edited_by` or `approved_by`; audit actions are
  `narrative.*`.
- A library import never drops a competency or key action participants have ratings for,
  and rating levels never lose a score ratings use.
- Tests build their workbooks with openpyxl (`tests/narrative_workbooks.py`; the fixtures
  are `tests/narrative_fixtures.py`, taken with `pytest_plugins`): no binary files.
- Revisions: the template's ids are 1001–1999 (1001 creates the tables above, 1002 the
  settings). When fstack
  adds a default revision it ships an empty join revision with it, so you get one head;
  yours stay Alembic's hex ids.

Code map: `app/db/tables_narratives.py`, `app/services/narratives/` (imports: `workbook`,
`library`, `levels`, `participants`, `ratings`, `example`; generation: `settings`, `ranking`,
`selection`, `inputs`, `checks`, `preview`, `generate`, `review`, `export`),
`app/api/routes/narratives.py`, `app/schemas/narratives.py`,
`app/workers/handlers_narratives.py`, `app/llm/outputs_narratives.py`,
`prompts/narrative_*.md`, `app/cli/narrative_library.py` and `narrative_example.py`. Tests:
`tests/test_narratives_{import,rules,generate,schema}.py`.
