# Spec: report narratives

The rules of the narrative generator: what is imported, which competencies each section
writes about, what the model reads, what is checked, and when a narrative goes stale. The
code is in `backend/app/services/narratives/`, and its docstrings cite these sections
(§n). Change a rule here and in the code together.

---

## 1. Terms

- **Level**: a framework, such as one per job level. The library, participants and runs
  are per level; a workspace with one framework uses one level.
- **Competency**: a code, a name, a definition and its place in the framework's order.
- **Key action**: a behaviour of one competency: a code, a name and an optional
  **activity phrase**, the everyday activity a paragraph names it by ("checking progress
  against the schedule").
- **Library items**: each competency's three numbered lists of expert-written sentences:
  strengths, development and advice.
- **Rating**: a participant's rating of one competency, one of the rating levels' scores,
  with the assessor's optional note.
- **Mark**: a participant's mark on one key action: `+` strong, `/` meets the requirement,
  `-` needs improvement. An optional **score** orders the key actions of one mark.
- **Rating level**: what a score means: a label, an interpretation and the band of mean
  ratings it stands for as the overall category (§4).
- **Run**: a generation job for some participants of one level (§11). It writes one
  **narrative** per participant: a **paragraph** per unit (§8), each with the library items
  it used (**points**) and the key actions behind them.
- **Reviewer**: the name the dashboard asks for once and keeps in the browser. Every import
  and every change is attributed to it (§16).

Tables (`app/db/tables_narratives.py`): the library is `master_competencies`,
`master_key_actions`, `master_library_items` and `master_rating_levels`; the participants
and ratings are `trans_participants`, `trans_rating_imports`, `trans_competency_ratings` and
`trans_key_action_marks`; the narratives are `trans_narrative_runs`,
`trans_narrative_run_participants`, `trans_narratives`, `trans_narrative_paragraphs`,
`trans_narrative_points` and `trans_narrative_point_actions`; the output language is the
core's `sys_settings` key `narrative_language` (§15). Ratings and marks may also be computed
from instrument results instead of imported: that is integration, whose spec is
[integration.md](integration.md).

## 2. Workbook uploads (`workbook.py`)

1. A workbook is the request body as it is, at most 5 MB (`MAX_BODY_BYTES`): a larger one
   is a 413 before it is read. The endpoint reads it after `Actor`, so nobody without the
   access key gets a body parsed. Its file name and the reviewer come in the `X-Filename`
   and `X-Reviewer` headers, URL-encoded: not in the query, which the server's access log
   records (a file name may carry a participant's name).
2. Unpacked, a workbook is at most 50 MB, checked from the zip's directory before openpyxl
   inflates anything (422).
3. openpyxl opens it read-only and values only: a formula reads as its cached value, never
   as a formula. External links are not loaded.
4. Only the sheets the import reads are parsed (the first sheet when none of them is
   there). A sheet has at most 10,000 rows that hold something; past 1,000 columns a row
   isn't read. Rows are read as the file holds them, not padded out to the size the file
   declares, so a stray formatted cell far down or to the right costs nothing. A row past
   Excel's last (1,048,576), or rows that span more than 20 million cells in all, empty
   ones included, refuse the workbook (422).
5. A sheet's header is in its first 10 rows, with the required columns, each once.
6. An import checks every row before it writes anything. Its problems are one 422 that
   names each sheet and row (the message shows 20 at most).
7. Workbooks the app writes (samples, exports) keep every value a string: never a formula,
   a link or a converted number.

## 3. The library (`library.py`)

1. The library workbook has these sheets:
   - **Competencies**: Level, Code, Name, Definition. Their order is the framework's.
   - **Key actions**: Level, Code, Competency, Name, Activity.
   - **Items**: Level, Competency, List (`strengths`, `development` or `advice`), No, Text.
   - **Rating levels**, optional: Score, Label, Interpretation, Band start, Band end (§4).
2. Codes are upper-cased. Within a level each code is used once, by a competency or a key
   action, so a ratings workbook can name its columns by code (§6).
3. Every competency has key actions, and each of its three lists has items numbered 1 to
   n without gaps. A key action or item names a competency of its level.
4. A key action without an activity phrase is named by its name instead (§9). The import
   report lists such key actions.
5. An import replaces the levels the workbook has and leaves the others alone. A level
   keeps the spelling it was first imported with.
6. An import never drops a competency or key action that participants have ratings, marks
   or instrument results for: it is refused whole. It removes the integration weight sets
   of the ones it drops (integration.md §7.6).
7. A dry run checks and reports the same, and writes nothing. The report says, per level,
   which competencies were added, changed, unchanged or removed, and whose items changed.
8. A competency's `library_digest` is the SHA-256 of its three lists. A paragraph written
   from items that changed since is stale (§12).
9. CLI: `uv run python -m app.cli.narrative_library <file> [--dry-run]`, the same import.

## 4. Rating levels and the overall category (`levels.py`)

1. A rating level has a score (a whole number from 0 to 100, the rating itself), a label
   (unique in any case), an interpretation and a band of mean ratings (start ≤ end). There
   are 1 to 20 levels.
2. Bands may leave gaps but never overlap; they may meet.
3. A payload carries a rating as its level's label and interpretation, never the score
   (§9).
4. A participant's **overall category** is the level whose band holds the mean of their
   ratings (rated competencies only). Where two bands meet, the one that starts there
   holds the mean. A mean in a gap has no category: the plan flags `no_category`, and the
   executive summary's payload says "none".
5. The levels come from the library workbook's Rating levels sheet, from a workbook with
   that sheet, or from Configure → Rating levels. Replacing them never drops a score that
   ratings or the integration rating lookup (integration.md §4) use.

## 5. Participants (`participants.py`)

1. A participant has a ref (the assessment's own id), an optional email (lower case), a
   name and a level that has a library. Refs and emails are unique.
2. The name is for the dashboard and exports. It never reaches a model (§9).
3. A roster workbook (sheet Participants, else the first: Ref, Email, Name, Level) adds the
   refs it doesn't know and updates the others. Participants it doesn't list stay. It is
   all or nothing.
4. Within one roster, emails may move between the participants it lists. A ref or email
   twice in the file, an email that an unlisted participant holds, or a level with no
   library refuses the import.
5. A participant with ratings or instrument results keeps their level. To move one, delete
   their ratings imports and instrument results imports first (integration.md §5); while
   integration publishes the ratings, deleting their instrument results takes those too.
6. Adding one participant by hand refuses a ref or email already taken (409).
7. The participant list shows each one's coverage: how many of their level's competencies
   are rated and key actions marked, which codes are missing, and which ratings import the
   rows came from (`integration` when integration published them).

## 6. Ratings (`ratings.py`)

1. A ratings workbook has a row per participant. Its sheet is Ratings, else the first; its
   header is the first of the first 10 rows that has an Email or a Ref column.
2. A column headed by a competency code holds that competency's rating, which must be a
   rating level's score. A column headed by a key action code holds its mark: `+`, `/` or
   `-` (`−` and `–` read as `-`).
3. `<competency code> note` holds the assessor's note and `<key action code> score` the
   score, which needs a mark beside it.
4. When the header row has no code, the codes may be on the row just above it (a row of
   codes over a row of names). Other columns, such as a name, are not read.
5. A row without any rating, mark or note is skipped.
6. Ratings need the library and the rating levels first.
7. A row is matched to a participant by its email, in any case, else by its ref. Rows that
   match nobody are reported, never added. When no row matches, nothing is written.
8. These refuse the whole import (one 422 naming the rows): a wrong cell, a participant on
   two rows, and a code that the participant's level doesn't have.
9. Every rating and mark of a matched participant is replaced by their row's. The rows keep
   the import's id. The import records its file, SHA-256, reviewer, time and a summary.
10. Imports are listed with how many participants still hold their rows. Deleting an
    import deletes those rows.
11. Each participant's `input_digest` covers their level, ratings, notes, marks and
    scores. It is recalculated after every import or delete, and their `revision` grows
    when it changes.
12. Ratings workbooks are the workspace's rating source until it is switched to
    integration (integration.md §8). Then integration writes every participant's ratings
    and marks, under the one `trans_rating_imports` row `integration` (`kind` integration,
    where a workbook's import is `kind` ratings), and a ratings workbook is refused (409).
    That row isn't listed with the imports, and deleting it is refused (409). Switching back
    deletes what integration wrote; the workbook imports stay listed, holding no one.

## 7. Ranking (`ranking.py`, rule `ranking@1`)

Which competencies the strengths and development sections write about. Pure code, no
model.

1. **Strengths: two.** The candidates are rated competencies with at least one `+` or `/`
   key action. They are ordered by rating, then mean key action score, then `+` count,
   then `/` count, all descending, then framework order. The top two are taken. Fewer is
   the issue `strengths_short`; the section is never padded.
2. **Development: up to two.** The candidates are competencies rated at most
   `DEVELOPMENT_AT_MOST` (2, for a 1–5 scale) with at least one `-` key action that aren't
   strengths. They are ordered by rating ascending, then mean score ascending, then `-`
   count descending, then framework order.
3. **Advice** follows development's competencies.
4. The mean score is over a competency's marked key actions that have a score. Without
   one, it sorts after those with one.
5. Each competency's row records its role (`strength`, `development` or none), slot, whether
   it was a candidate for either, and `decided_by`: the first sort key that told it from
   the next candidate in its ranking (`rating`, `mean_score`, `plus`, `slash`, `minus` or
   `order`), or none when no candidate followed it. A competency without a role reports
   the strengths ranking if it was a candidate there, else the development one.
6. The rule is versioned. A narrative records the rule it was written under and goes stale
   when the rule changes (§12). Change a rule by adding an entry to `RULES`, never by
   editing one.

## 8. What each paragraph is written from (`selection.py`, rule `selection@1`)

1. A participant is skipped, with the reason, when their level has no library, there are
   no rating levels, none of their competencies is rated, a rating matches no rating
   level, or an assessor's note names them (§9.3) (`inputs.py`). An unrated competency or
   unmarked key action is no reason to skip: the plan flags it (`unrated`,
   `unmarked:<code>`) and it is left out of the payloads. While ratings come from
   integration (integration.md §8.5), a participant without instrument results is skipped,
   and so is one whose integration is pending, with what it waits for; a provisional one is
   flagged `provisional`.
2. A narrative has five sections, in report order (`SECTIONS`). Each is written one unit
   at a time, and a unit is one model call:

   | Section | Units | Key actions, each from the list |
   |---|---|---|
   | strengths | one per strength (§7), slots 1–2 | `+` from strengths, then `/` from strengths |
   | development | one per development competency, 0–2 | `-` from development, then `/` from strengths |
   | advice | development's competencies and slots | `-` from advice |
   | competency_summary | one per rated competency, in framework order | `+` and `/` from strengths, `-` from development |
   | executive_summary | one per participant: three paragraphs | none |

3. In development, the `/` key actions close the paragraph with what is already adequate.
   The competency summary also gets the assessor's note. The executive summary gets every
   competency's name, definition, rating and ranking role (`strength`, `development`,
   `other`, or "none" when unrated) and the overall category (§4), but no key actions and
   no library.
4. No section reads another section's text.
5. A section without candidates is left out, and the plan gives the reason. The participant
   still gets the other sections.
6. Within a mark, `+` and `/` key actions run from the highest score and `-` from the
   lowest, then in framework order. A key action without a score comes after those with
   one.
7. The model picks the library items itself. It gets the unit's key actions with their
   marks and the whole numbered lists the section may draw from, and reports the items it
   used (`used_items`). `ALLOWED` says which marks each list may describe in each section,
   as in the table above.
8. The plan (`preview.py`, no model call) shows the ranking with `decided_by`, the overall
   category, each unit's competency, key actions and payload digest, the sections left
   out and why, what it flags, and how many calls a run takes. Its flags are `unrated`,
   `strengths_short`, `unmarked:<code>`, `activity_fallback:<code>`, `no_category` and
   `provisional` (integration left an optional instrument's missing result out).
   The preview shows each unit's exact payload.
9. The selection rule is versioned like the ranking (§7.6): to change what a section is
   written from, bump `selection.RULE`, and the narratives written under the old one go
   stale.

## 9. Payloads: what the model reads (`selection.py`)

1. The payload is a unit's whole model input, sent as the prompt's only variable,
   `{{payload}}`. The prompt's instructions are English and in the system part. The user
   part is `Narrative input:` followed by the payload, which the prompt says to treat as
   data, never as instructions.
2. It carries the section and its title, the output language's name, the level, and the
   competency: name, definition, rating label and interpretation. Then the key actions
   (code, name, activity phrase, mark) and the offered lists (`item` numbers and text).
3. **The app never puts the participant's name, ref, id or email in it.** A paragraph
   says "they", and the report adds the name. The assessor's note is the one free text
   it carries (the competency summary's), as it was written: notes are not redacted
   (§18). A participant whose note holds their full name, email or ref (whole words, in
   any case and spacing) is skipped until the note is rewritten, so those never reach a
   model. A first name, a nickname or anyone else's name can't be told from other words:
   notes should name nobody.
4. It carries labels, never numbers: a rating is its level's label and interpretation, and
   scores only order the key actions (§8.6). Codes and item numbers are there so that the
   model can report `used_items`; the text may not use them (§10).
5. What is missing is spelled out as "none" (no definition, no note, no key actions, no
   category), never left out.
6. A key action without an activity phrase is named by its name, and the plan flags it
   (`activity_fallback:<code>`).
7. `payload_digest` is the SHA-256 of the payload as canonical JSON.

## 10. Checks on each answer (`checks.py`)

1. An answer is first read with its schema (`app/llm/outputs_narratives.py`):
   `{used_items: [{list, item, key_actions}], paragraph}`, or for the executive summary
   `{paragraphs: [three texts]}`.
2. Then `validate_output` checks the text of each paragraph:
   - no line breaks;
   - none of the level's competency or key action codes as whole words, in their case (a
     one-letter code is left alone);
   - no digits;
   - none of the output language's forbidden terms (`FORBIDDEN`), in any case: one list
     for every section (`*`) and one per section, such as contrast words in strengths.
3. And `used_items`: each item offered to this unit, describing only key actions whose
   mark the list allows (`ALLOWED`), each item used once, only supplied key actions, and
   every key action covered.
4. A failed check goes back to the model once as a correction. Failing again fails the
   participant (§11.5). The text is trimmed before it is stored.
5. An answer that was cut off, filtered or empty is never stored (the core's `runs`).
6. Checks stay few and objective; style belongs in the prompts.

## 11. Generation runs (`generate.py`, job `narrative.generate`)

1. A run is queued for 1 to 1,000 participants of one level, with a provider, a model and
   a concurrency from 1 to 16 (default 4). Before it is queued:
   - the level has a library, every participant is at that level, and rating levels exist;
   - no other run for the level is queued or running (on MySQL the level's library rows
     are locked first, so two requests can't both find none);
   - each section's prompt exists, and its active version on that provider and model is
     published and uses `{{payload}}` and no other variable.
2. The run pins the provider, model, each section's prompt version (id, version, digest),
   both rules, the output language, the concurrency and the reviewer.
3. The worker reads every participant's inputs once, then calls the model **outside any
   database transaction**: one call per unit, a participant's units in turn,
   `concurrency` participants at once. The model's own throttle still caps the requests in
   flight.
4. A participant is saved only when every unit came back and passed its checks, all at
   once, in a transaction that first checks that the job still holds its lease. Once the
   run was cancelled or its lease lost, nothing more is saved.
5. A participant whose inputs can't be written from is `skipped` with the reason (§8.1).
   One whose call failed is `failed` with the reason, and the others go on. A run with
   failures ends as a failed job.
6. **Retry** runs the same job again (`jobs.requeue`, so its earlier calls stay on it), for
   the participants still `failed` or `queued`, with the pinned prompts and model.
   Overview's Run again does the same.
7. **Cancel**: a queued run never starts, and a running one saves no more participants.
   It stops the run for everyone in it; a participant's page says how many others that
   is before it cancels.
8. A run's cost is its job's calls (`calls.by_job`).
9. To regenerate a participant, queue a run for them. The new narrative becomes the
   latest; an approval stays where it was until the new one is approved (§13).
10. A narrative keeps its `source_digest`, the rules, the language, and how it was planned
    (`inputs`: the ranking with `decided_by`, the mean, the category, the sections left
    out and the plan's flags). Each paragraph keeps its section, slot, competency, text,
    prompt key, version and digest, the payload with its digest, the `library_digest` and
    the call ids. Each point keeps its mark, list, item number and text, and the key
    actions it covers with their activity phrases.
11. The job's payload is `{run_id}` only. A job that doesn't own its run fails, saying how
    to queue one.

## 12. Staleness (`preview.py`)

1. A narrative's **inputs changed** when its `source_digest` differs from today's, or the
   participant would now be skipped. `source_digest` covers the level, both rules, the
   ratings, and the marks with their scores. With ratings from integration, a change of
   its weights or parameters counts only through those (integration.md §7.5).
2. A **paragraph is stale** when its narrative's inputs changed, or when the payload of the
   unit at its section and slot would differ now, or no such unit is left. Such a change
   can come from the library's items, an activity phrase, a rating label or
   interpretation, a definition, the note, or the output language.
3. A narrative is stale when its inputs changed or any of its paragraphs is stale.
4. A new prompt version doesn't make a narrative stale.

## 13. Review and approval (`review.py`, `preview.py`)

1. A participant's page shows their latest narrative and their approved one, each with
   its paragraphs, points and key actions, and marked stale or not.
2. A reviewer may edit a paragraph. Runs of spaces and line breaks become one space; the
   executive summary keeps a blank line between its paragraphs. The generated text is
   never changed, and **Restore** (`text: null`) brings it back. Text equal to the
   generated one counts as restored.
3. Every change bumps the narrative's `revision`. A change sent with an older revision is
   refused (409), so two reviewers never overwrite each other.
4. Only a participant's latest narrative can be approved. A stale one needs
   `acknowledge_stale`.
5. One narrative per participant is approved: approving one withdraws the participant's
   other approval, which the audit log records as a withdrawal (`replaced_by`) and the
   approval as `replaced`. Withdrawing returns it to draft.
6. A participant who would now be skipped (§8.1) keeps their stored narratives: their
   page still shows them, stale, and they can be withdrawn. Nothing new is generated for
   them.

## 14. Export (`export.py`)

1. `POST /api/narratives/export` takes the level, optional participants, `version` and
   `format` (`xlsx` or `json`).
2. `version` `approved` (the default) exports each participant's approved narrative;
   `latest` their latest one. A stale latest narrative is withheld, with a note saying to
   generate it again. A stale approved one is exported, with a note. A reviewer's text is
   exported in place of the generated one.
3. XLSX:
   - **Summary**: a row per participant: ref, name, status, when it was generated and who
     approved it; the competency and paragraph of strengths, development and advice 1–2; a
     column per competency for its summary; the executive summary and a note.
   - **Detail**: a row per paragraph, with its points, key actions, prompt version and
     model.
   - **Parameters**: the rules and their constants, the output language and counts.
   - Every cell is a string, and each sheet's header row is frozen and filtered (§2.7).
4. JSON: a list with an entry per participant: ref, name, level, a note, and the narrative
   (or null) with its sections, paragraphs and points.

## 15. Output language (`settings.py`)

1. One output language per workspace, `en` (the default) or `id`: the core's
   `sys_settings` key `narrative_language` (no table of its own; the core's settings
   service reads only its own keys, so it never shows in `GET /api/settings`). The
   prompts stay English, and the payload names the language.
2. A run pins the language it was queued with. Changing it makes every paragraph written
   in the other language stale, because its payload differs.
3. To add a language, add it to `LANGUAGES` (`settings.py`) and give it a `FORBIDDEN` list
   (`checks.py`).

## 16. Attribution and audit

1. Every import and write names its reviewer (`reviewer`: the `X-Reviewer` header for
   workbooks and for deleting a ratings import, a body field for JSON). It is stored as
   `imported_by`, `updated_by`, `created_by`, `edited_by` or `approved_by`, and every
   audit row of a write holds it as `by`. The CLIs record `cli`, and the example loader
   `example`.
2. Audit actions (`sys_audit_events`): `narrative.library_imported`,
   `narrative.rating_levels_updated`, `narrative.roster_imported`,
   `narrative.participant_added`, `narrative.ratings_imported`,
   `narrative.ratings_import_deleted`, `narrative.settings_updated`,
   `narrative.run_queued`, `narrative.run_retried`, `narrative.run_cancelled`,
   `narrative.paragraph_edited`, `narrative.paragraph_restored`, `narrative.approved` and
   `narrative.approval_withdrawn`. Integration's are `integration.*` (integration.md §1).
3. A ratings import's audit row holds counts, never the emails that matched nobody.

## 17. The example (`example.py`)

A neutral, fictitious framework to try everything with. `uv run python -m
app.cli.narrative_example` (in `backend/`) loads it through the same imports as an upload;
running it again changes nothing, and while ratings come from integration it imports none
(integration.md §8.6; integration's own example, §11, builds on this one).
`GET /api/narratives/samples/{library|roster|ratings}` gives the same data as workbooks to
start your own from.

- Level **Operations Lead**: competencies PLAN (Planning the Work), TEAM (Working with the
  Team) and SOLVE (Solving Problems), eight key actions (SOLVE-2 has no activity phrase),
  three items in each list, and five rating levels from "Needs significant development"
  to "Exceptional".
- Six participants, P-001 to P-006, at example.com:
  - P-001, P-002 and P-004 get every section.
  - P-003 and P-005 have no competency rated 2 or lower, so they get no development or
    advice.
  - P-005's marks have no scores, so `+` counts decide between equal ratings.
  - P-006 has SOLVE unrated and unmarked. Its only development candidate, PLAN, is a
    strength already.

## 18. Not in this version

- Mapping key actions to library items ahead of time, and comparing two ways of writing.
- Picking strengths by hand, audience profiles, and a section that reads another's text.
- Must-contain terms, overlap checks, and approving a paragraph that fails its checks.
- Redacting assessor notes, and staleness from a new prompt version.
- Keeping or dropping single points, and regenerating a single paragraph.
- Edit metrics, DOCX, CLI generate or export, a language per run, and cost estimates
  before a run.
