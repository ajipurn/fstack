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
- The narrative tables (`trans_narrative_runs`, `…_run_participants`, `trans_narratives`,
  `trans_narrative_paragraphs`, `…_points`, `…_point_actions`) hold what generation writes.

Rules:

- Imports go through `services/narratives/`, from the API or a CLI alike. A workbook is the
  request body as it is, read after `Actor` (`api/routes/narratives.py`, `MAX_BODY_BYTES`
  5 MB); the JSON bodies there are read the same way. `services/narratives/workbook.py` holds
  the limits: 50 MB unpacked, 10,000 rows a sheet, read-only and values only, a header in
  the first 10 rows with each column once. An import checks everything before it writes,
  and refuses with one 422 naming the rows at fault.
- Who did it is the reviewer's name the dashboard keeps (`reviewer`), stored as
  `imported_by`, `updated_by` or `created_by`; audit actions are `narrative.*`.
- A library import never drops a competency or key action participants have ratings for,
  and rating levels never lose a score ratings use.
- Tests build their workbooks with openpyxl (`tests/narrative_workbooks.py`; the fixtures
  are `tests/narrative_fixtures.py`, taken with `pytest_plugins`): no binary files.
- Revisions: the template's ids are 1001–1999 (1001 creates the tables above). When fstack
  adds a default revision it ships an empty join revision with it, so you get one head;
  yours stay Alembic's hex ids.

Code map: `app/db/tables_narratives.py`, `app/services/narratives/` (`workbook`, `library`,
`levels`, `participants`, `ratings`, `example`), `app/api/routes/narratives.py`,
`app/schemas/narratives.py`, `app/cli/narrative_library.py` and `narrative_example.py`.
