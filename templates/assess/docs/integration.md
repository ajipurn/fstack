# Spec: integration

The rules of integration: how each participant's key action marks and competency ratings
are computed from the results of several assessment instruments (an exercise, an
interview, a questionnaire), and how they reach the narratives in place of a ratings
workbook. It builds on the narratives' library, rating levels and participants
([narratives.md](narratives.md)). The code is in `backend/app/services/integration/`, and
its docstrings cite these sections (§n). Change a rule here and in the code together.

---

## 1. Terms and tables

- **Instrument**: an assessment method, such as a simulation or an interview: a code, a
  name, a scope, a kind and whether it is required (§2).
- **Result**: what one instrument gave one participant for one key action (or, for an
  instrument of competency scope, one competency): a **value** (a level or a score), a
  **colour**, or the **reason** there is none (`not_rated`, `not_assessed` or `flagged`),
  with an optional note.
- **Points**: a result on one scale from −1 to 1 (§6.2). The **colour value** `c` is what
  green is worth (red is −c, yellow 0).
- **Weight set**: each instrument's share of a key action's score, per mille, summing to
  1000 (§3). An instrument at 0 doesn't assess the key actions that use the set.
- **Score**: a key action's weighted mean of points, from −1 to 1. Its **colour** is yellow
  inside the **neutral band**, else green above 0 and red below; its **mark** is the
  narratives' `+` (green), `/` (yellow) or `-` (red).
- **Rating lookup**: the rating a competency gets for how many of its key actions are red,
  yellow and green (§4).
- **Status**: `final`; `provisional` (an optional instrument's result is missing, and the
  others carried its weight); or `pending` (a required result is missing, or something else
  keeps it from a rating). A competency can also be `no_lookup`.
- **Rating source**: where the narratives' ratings and marks come from, `import` (ratings
  workbooks) or `integration` (§8).

Tables (`app/db/tables_integration.py`, revision 1002): the configuration is
`master_instruments`, `master_integration_settings` (a level's rule, colour value, neutral
band and revision), `master_integration_weights` and `master_rating_lookup`; the results
are `trans_instrument_imports` and `trans_instrument_results`; what was computed is
`trans_integration_participants`, `trans_integration_key_actions` and
`trans_integration_competencies`. Revision 1002 also adds `trans_rating_imports.kind`
(`ratings` or `integration`, §7.4). The rating source is the core's `sys_settings` key
`rating_source`.

Every change names its reviewer, as the narratives' do (narratives.md §16), and is audited:
`integration.instruments_saved`, `integration.weights_saved` (what changed, from and to),
`integration.lookup_saved`, `integration.results_imported` (counts, never the emails that
matched nobody), `integration.results_import_deleted` and `integration.source_switched`.
Saving the same instruments, weights, lookup or rating source again records nothing (and a
level's revision stays).

## 2. Instruments (`instruments.py`)

1. An instrument has:
   - a **code**, upper-cased, of letters, digits, dots, dashes or underscores, at most 40
     (like the library's codes), and a **name** and an optional description;
   - a **scope**: `key_action` (a result per key action) or `competency` (a result per
     competency, which every key action of the competency gets);
   - a **kind**: `colour` (green, yellow or red), `level` (a whole number in its range) or
     `score` (a number from −1 to 1);
   - whether it is **required** (§6.3).
2. A level instrument has a range (lowest, highest) and the levels where its colours change:
   at most `red_to` is red, at least `green_from` is green, and yellow is between. They run
   lowest ≤ red_to < green_from ≤ highest. Only a level instrument has them.
3. The list is saved whole and in order (Configure → Instruments, `PUT /instruments`, at
   most 50): an instrument left out is removed.
4. A list is refused whole (one 422) when it drops an instrument that has results (delete
   their imports first) or a weight above 0 in any set (set it to 0% first), changes the
   scope or kind of one with results, or narrows a level instrument's range so that some of
   its results fall outside it. Results that are reasons hold no range.
5. Dropping an instrument drops its 0 weights. Any change recomputes every participant with
   results (§7), so moving where a level's colours change shows at once.
6. The list says how many participants and results each instrument holds.

## 3. Weights (`weights.py`)

1. Each level has its parameters: the rule (`integration@1` to start, §6.7), the colour
   value (above 0, at most 1; 0.75 until saved) and the neutral band (from 0 up to the
   colour value; 0.20 until saved).
2. A weight set gives instruments a weight per mille, each from 0 to 1000, summing to 1000
   (the dashboard shows percent). An instrument the set leaves out, or gives 0, doesn't
   assess the key actions that use it: its result isn't asked for.
3. A level has a **default set**, and may have **custom sets** for a competency or a key
   action. A key action uses its own set, else its competency's, else the default set; its
   results record which (`weights_from`). Without a default set, a key action that has
   neither set of its own is pending.
4. A level's parameters and every set are saved together (Configure → Weights,
   `PUT /levels/<level>`): a custom set left out is removed. A save names the revision it
   was loaded at; when someone saved in between, it is refused (409, naming them). A level
   never saved is revision 0.
5. These refuse the save (one 422): a set that doesn't add up to 100%, a weight outside 0 to
   100%, an instrument that doesn't exist, a competency or key action the level doesn't
   have, and a neutral band that isn't below the colour value. A level without a library is
   a 404.
6. A save recomputes every participant of the level (§7).
7. A library import that removes a competency or key action removes its custom set too
   (§7.6).

## 4. The rating lookup (`lookup.py`)

1. A row is a number of key actions (1 to 20), how many of them are red, yellow and green
   (adding up to that number), and the rating: one of the rating levels' scores
   (narratives.md §4).
2. The lookup is the workspace's, not a level's: competencies with as many key actions
   share its rows.
3. A competency whose combination the lookup lacks has no rating: it is `no_lookup`, and
   its participant pending (§6.5).
4. It is saved whole (Configure → Rating lookup, `PUT /lookup`): a row left out is removed.
   A count outside 1 to 20, colours that don't add up, a combination twice or a rating that
   isn't a rating level refuses the save (one 422).
5. **Fill** (`POST /lookup/fill`) adds every combination of the given counts (by default
   the library's: how many key actions its competencies have) with the rule's rating. The
   share `s = (green − red) / count` runs from −1 to 1 and is placed on the rating levels in
   score order: the level at index ⌊(s + 1) / 2 × (n − 1) + ½⌋ of n. Rows it has stay
   unless `overwrite` is set. It needs the rating levels.

   With five levels 1 to 5 and three key actions: three green is 5, two green and a yellow
   4, one green and two yellow 4, three yellow 3, one red and two yellow 2, three red 1.
6. The rating levels can't drop a score the lookup uses (narratives.md §4.5).
7. A change recomputes every participant with results (§7).

## 5. The instrument results import (`results.py`)

1. The workbook has a sheet per instrument, titled with its code in any case and spacing.
   Other sheets are not read; without one named after an instrument it is refused. The
   instruments and the library come first.
2. A sheet's header row is the first of its first 10 rows with an Email or a Ref column
   (each once). A column headed by a key action code (a competency code, for an instrument
   of competency scope), in any case, holds that result, and `<code> note` a note beside
   it. When the header row has no code, the codes may be on the row just above it (a row
   of codes over a row of names). Other columns, such as a name, are not read. A sheet
   without a code column, a code twice, or a note column without its code is refused.
3. A cell holds:
   - a colour instrument's colour: `green`, `yellow` or `red` in any case; `+`, `/` and `-`
     (`−`, `–`) read as those;
   - a level instrument's level: a whole number in its range;
   - a score instrument's score: a number from −1 to 1;
   - or, for any instrument, the reason there is no value: `not rated`, `not assessed` or
     `flagged`, in any case (underscores read as spaces).

   An empty cell is no result; 0 is a result.
4. A note, at most 1,000 characters, needs a result beside it (a reason will do).
5. A row without any result is skipped. A row with results names its participant by Email
   (in any case), else Ref. Rows that match nobody are reported (the first 200, and how many
   there are), never added; when no row matches, nothing is written.
6. These refuse the whole import (one 422 naming the sheets and rows): a wrong cell, a note
   without a result or too long, a row with results but no Email or Ref, a participant on
   two rows of a sheet, and a code their level doesn't have.
7. **Each participant matched on a sheet has every result of that instrument replaced by
   their row's.** Their results of other instruments, and other participants' results,
   stay. The rows keep the import's id.
8. An import records its file, SHA-256, reviewer, time and a summary: per sheet, its header
   row, code and note columns, rows, empty rows, matched participants, results and reasons.
   Imports are listed with how many participants and results still hold their rows.
   Deleting an import (`X-Reviewer` says who) deletes those rows.
9. Integration is recomputed for every participant whose results changed (§7). The report
   gives each matched participant's status.
10. `GET /results/template` gives a workbook to fill in: a sheet per instrument with Ref,
    Email, Name and a column per code it names (every level's), and a row per participant.
11. From code, `results.write` stores results as one import the same way: an automated
    assessor names its run as the source file.
12. The uploads follow narratives.md §2: the body as it is, at most 5 MB, the file's name
    and the reviewer in the `X-Filename` and `X-Reviewer` headers, read with openpyxl's
    values only.

## 6. Rule `integration@1` (`rules.py`)

Pure code: no database, no clock, no model. Per key action:

1. Its instruments are those above 0 in its set (§3.3). Without a set it is pending ("The
   level has no default weights.").
2. Each instrument's result becomes points: a colour is −c, 0 or +c; a level takes the
   colour its instrument's bands give it (§2.2), then the same; a score is its own points.
   An instrument of competency scope gives every key action of the competency the
   competency's result.
3. A result is missing when there is no row, or the row holds a reason. A required
   instrument's missing result keeps the key action pending: it waits for it. An optional
   one is left out, and its weight goes to the others in proportion (each weight over the
   sum of those present). With nothing left, the key action is pending.
4. The score is the weighted mean of the points, rounded to 12 decimals. It is yellow when
   |score| ≤ the neutral band (edges included), else green above 0 and red below. The key
   action is provisional when an optional instrument was left out, else final.

   With the default set 40% SIM, 35% INT, 25% PQ and c = 0.75: SIM 0.6, INT 4 (green) and
   PQ yellow give 0.4 × 0.6 + 0.35 × 0.75 + 0.25 × 0 = 0.5025, green. Without PQ, SIM and
   INT share its weight: (0.4 × 0.6 + 0.35 × 0.75) / 0.75 = 0.67, green, provisional.

Per competency and participant:

5. A competency is pending while any of its key actions is ("Waiting for PLAN-2."). Else
   its red, yellow and green key actions, with how many it has, are looked up (§4): a
   combination the lookup lacks is `no_lookup`, without a rating. It is provisional when any
   of its key actions is, else final.
6. A participant is pending when any competency is pending or `no_lookup`, else provisional
   when any is, else final. Their reasons say what they wait for, instrument by instrument
   ("Waiting for INT on PLAN-2 (not assessed); SIM on TEAM-1."), and any other problem,
   such as a combination the lookup lacks.
7. **Rules are versioned.** Never change what a rule name means: add a rule to `RULES` and
   point the level at it (`master_integration_settings.rule`). What is computed records its
   rule.

## 7. Computing and publishing (`compute.py`)

1. Integration is recomputed in the transaction of whatever changed its inputs: an import
   or a deleted import (its participants), the instruments (everyone), a level's weights
   (the level's participants), the lookup (everyone), and a library import (the level's
   participants). What is stored is never behind its inputs; nothing runs in the
   background.
2. A participant without any result, or whose level has no library, has nothing computed.
3. Each participant's outcome is kept with:
   - its status, rule and reasons;
   - `params_digest`: the SHA-256 of the level's parameters as the rule reads them (rule,
     colour value, neutral band, the instruments without their names, the framework, each
     key action's set and the lookup's rows for the level's counts);
   - `inputs_digest`: the parameters' digest and the participant's result rows. A
     participant whose inputs digest is unchanged isn't written again.

   Per key action: its status, score, colour, where its weights came from, each
   instrument's contribution (value, colour, points, share of the score, or why it has
   none, and the note) and what it waits for or left out. Per competency: its status,
   colours, rating and reason.
4. **Publishing.** In the `integration` rating source (§8), a participant whose outcome
   changed has their ratings and marks replaced by it: a coloured key action gets its mark
   with its score as the mark's score, and a rated competency its rating (no note). A
   pending key action has no mark, and a competency without a rating no rating row. The
   rows belong to the one `trans_rating_imports` row `integration` (`kind` integration,
   file "Integration"), which records who published last and when.
5. The narratives' input digests are then recomputed (narratives.md §6.11). A narrative
   goes stale (narratives.md §12) when a rating, mark or score it read changed; a weight or
   parameter that changes none of them leaves it as it is. The parameters' digest is kept
   on integration's own rows only.
6. A library import never drops a competency or key action that participants have
   instrument results for (narratives.md §3.6), and removes the custom sets of those it
   drops.
7. A participant with instrument results keeps their level (narratives.md §5.5).

## 8. The rating source and the narratives' gate (`source.py`, narratives' `inputs.py`)

1. One rating source per workspace (Configure → Instruments, `PUT /source`): `import`, the
   default, or `integration`.
2. `import`: ratings come from ratings workbooks, as without integration. Integration is
   still computed, to look at, but not published.
3. `integration`: integration publishes the ratings and marks (§7.4). A ratings workbook is
   refused (409); integration's `trans_rating_imports` row isn't listed among the ratings
   imports, and deleting it is refused (409).
4. Switching to `integration` replaces every participant's ratings and marks with what
   integration computed: none for a participant without results. The ratings imports stay
   listed, holding no one. Switching back deletes what integration published, and its row:
   ratings workbooks are imported again from there. `GET /source` says how many
   participants hold imported ratings, how many hold published ones and how many are
   computed per status, so the dashboard can say what a switch changes before it does.
5. **The narratives' gate.** While ratings come from integration, the narratives skip a
   participant without instrument results ("They have no instrument results yet.") and one
   whose integration is pending, with what it waits for ("Waiting for instrument results:
   Waiting for INT on PLAN-2 (not assessed)."). A provisional participant is planned, and
   the plan flags it `provisional` (narratives.md §8.8); the narrative keeps the flag.
6. `app.cli.narrative_example` skips its ratings workbook in the `integration` source,
   saying so.

## 9. Dashboard views (`overview.py`)

1. `GET /participants` (optionally `?level=`): every participant with their status (null
   without results), reasons, when it was computed, how many key actions are in each
   status, and the instruments they have results of. The narratives' participants board
   shows it beside each participant when there are instruments, with the results imports,
   the template and the export.
2. `GET /participants/<id>`: one participant's breakdown: the rating source, status, rule,
   digests and reasons, the level's colour value and neutral band, and the instruments.
   Per competency its status, colours, rating with its label and reason; per key action
   its status, score, colour, where its weights came from, each instrument's contribution,
   and what it waits for or left out. A participant's page shows it under Ratings.
3. Configure has the instruments (with the rating source), the weights a level at a time,
   and the rating lookup.

## 10. Export (`export.py`)

1. `POST /export` takes an optional level and participants, and gives an `.xlsx` of the
   participants with results:
   - **Key actions**: a row per participant and key action: ref, name, level, competency,
     key action, status, score (four places), colour, mark, where its weights came from,
     each instrument's result, points and share, and what it waits for.
   - **Competencies**: a row per participant and competency: status, red, yellow, green,
     rating, its label and the reason.
   - **Parameters**: a row per level: rule, colour value, neutral band, revision and the
     default set.
2. Every cell is a string (narratives.md §2.7): never a formula, a link or a converted
   number.

## 11. The example (`example.py`)

`uv run python -m app.cli.integration_example` (in `backend/`) loads it on the narratives
example's level, **Operations Lead**, through the same services as the dashboard (the
results as a workbook, through the import), loading the narratives example first when its
level or participants are missing. It then switches the rating source to `integration` and
prints each participant's status. Running it again changes nothing.

- Instruments: **SIM** Simulation (score, key action, required), **INT** Interview (level 1
  to 5: red at most 2, green from 4; key action, required) and **PQ** Personality
  questionnaire (colour, competency, optional).
- Colour value 0.75 and neutral band 0.20. Default set: SIM 40%, INT 35%, PQ 25%; TEAM's
  set SIM 30%, INT 30%, PQ 40%; SOLVE-2's set INT 60%, PQ 40%, SIM 0% (the simulation
  doesn't assess it, and the workbook has no SIM column for it).
- The rating lookup filled from the rule for 1 to 8 key actions (164 rows).
- Six participants' results:

  | Participant | Status | PLAN | TEAM | SOLVE | Why |
  |---|---|---|---|---|---|
  | P-001 | final | 5 | 4 | 1 | |
  | P-002 | final | 2 | 5 | 4 | |
  | P-003 | final | 4 | 2 | 5 | |
  | P-004 | provisional | 5 | 1 | 3 | no PQ result for SOLVE: SIM and INT carry its weight |
  | P-005 | pending | 4 | – | 5 | INT `not rated` on TEAM-2 |
  | P-006 | pending | 2 | 4 | – | SIM `flagged` on SOLVE-1, with a note |

  P-006's PLAN-3 scores −0.1875: yellow, inside the neutral band. The narratives skip
  P-005 and P-006 with what they wait for, and flag P-004 `provisional`.

## 12. Not in this version

- An assessor model per instrument that writes its results (`results.write` is where one
  would add them).
- Combining several traits of a questionnaire into one competency result.
- Nested sub-blends, or a project's own fallbacks: add a rule to `RULES`.
- An assessor overriding a key action's computed mark.
- A history of weights beyond the audit log.
- Recomputing in the background, and a preview of what a change would do to each
  participant before it is saved.
