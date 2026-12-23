# Evals: backend

An eval is a set of cases for one prompt and the checks an answer has to pass. A run answers
every case with up to four candidates (a prompt version on a model each) and grades the
answers. These are its own rules; the project's are in `../../../../AGENTS.md`, and the
pages' notes in `frontend/src/features/evals/AGENTS.md`.

## Where it lives

- `service.py`: evals, their cases, and the CSV import. `trials.py`: runs, from start to
  Resume, and the job that carries one (`Trial`). `handlers.py`: that job, `eval.run`.
- `checks.py`: the checks code makes (`equals`, `contains`, `matches`, `fields`).
  `judge.py`: the ones a model makes (`judge`), with the prompt `backend/prompts/eval-judge.md`
  and its schema in `outputs.py`.
- `routes.py`: everything under `/api/evals`. `uploads.py`: the CSV file. `schemas.py`: the
  request bodies, `Check` among them. `prompts.py`: the evals on each prompt, for Prompts.
  `permissions.py`: `evals.view`, `evals.edit`, `evals.run`.
- `tables.py`: `master_eval_sets` and `master_eval_cases`, `trans_eval_runs` and its
  `trans_eval_candidates`, `trans_eval_run_cases` and `trans_eval_answers`, made by revision
  0022 (`backend/alembic/versions/evals/`).
- Tests in `backend/tests/evals/`. Nothing outside these files and
  `frontend/src/features/evals/` imports it.

## Rules

- A run works on copies: the cases, the checks and each candidate's prompt text as they were
  when it started. A draft changes under its id, so the job asks with `runs.run(...,
  version=)`, the text the run kept, and never reads the version again. The judge's prompt is
  the version that was active then (published ones don't change).
- Everything that would make a run's answers useless is refused before it starts (`start`): a
  variable that a case lacks, a check without the expected answer it compares with, two
  equal candidates, no judge.
- An answer is saved as soon as the model gave it, before it is graded, and that write is not
  fenced by the job's lease: a job that was just cancelled keeps what it paid for. One answer
  per candidate and case is the table's unique key, and one that has an `output` is never
  written over: `save` answers with the one there, and that is the one graded. The run's own
  row is written by the lease holder.
- Take the job's row before the run's in a transaction that writes both (`cancel`, `resume`,
  `delete`, `advance`, `_close`): in two orders they could wait for each other.
- `failed` on an answer is what counts: NULL is not graded, `[]` passed, else the numbers of
  the checks it failed. `status` `error` is a call that failed, the answer's or (with an
  `output`) the judge's, and says nothing of the candidate: it counts neither as passed nor
  as failed.
- JSON that still doesn't fit the prompt's schema after the correction is the candidate's
  wrong answer (`runs.InvalidAnswer`), not an error: it fails every check, and Resume doesn't
  ask again.
- Resume requeues the run's job, which asks for what has no answer or an error, and only
  grades an answer that lacks its verdicts. A run with errors ends `failed` with its job, so
  it can be resumed; a cancelled one can too, once the answers it was asking for are in
  (`stopping`). **Run again** on the job does the same as Resume.
- A verdict is yes or no with a reason. There are no scores, no thresholds and no winner:
  `better` and `worse` compare one case's answer with the first candidate's, and a person
  reads the rest.
- A pattern (`matches`) runs on the `regex` package, not `re`, for its `timeout`: some
  patterns never end on the wrong text. Compiling has no timeout, so `Check` refuses repeat
  counts that multiply past `MAX_REPEATS`.
- The judge isn't told which candidate answered, and reads the answer as material to grade:
  `judge.CLOSING` keeps a text from closing the tags the prompt wraps it in. It gives a verdict per criterion, by number, and `check_ids` refuses a list that lacks one.
- `AT_ONCE` answers are asked side by side. A candidate whose first `GIVE_UP_AFTER` answers
  all failed isn't asked the rest.
- `checks` with a new kind: its `Literal` in `schemas.py`, a branch in `checks.grade` (and
  `uses_expected`, if it compares), and `KINDS` in the dashboard's `checks.ts`.
