# Evals

An eval says whether a prompt answers well, and whether a new version or another model
answers better. It has cases, each a text for every variable of one prompt and, if you like,
the answer you expect, and checks that an answer has to pass:

| Check | An answer passes when |
|---|---|
| Equals (`equals`) | it is the expected answer; JSON may be laid out differently |
| Contains a text (`contains`) | it has the text, or each case's expected answer, in upper or lower case |
| Matches a pattern (`matches`) | the regular expression finds something in it |
| Has the expected JSON fields (`fields`) | its JSON has every field of the expected JSON, with the same value |
| A model judges it (`judge`) | the judge says that it meets what you wrote |

An answer passes when it passes every check. Rules cost nothing and never change their mind,
so use them wherever they can tell, and the judge for the rest: tone, language, whether a
summary leaves something out. The judge is a prompt too, `eval-judge`, which you can edit in
Prompts. Read its reasons on a few cases before you trust it.

**Evals** lists them. An eval's page has its checks, its cases and its runs. Add cases one at
a time, or import a CSV file (UTF-8, up to 500 cases an eval): a column per variable, and
`expected answer` and `case name` if you want them. **Empty file** gives you the first row.

**Run eval** picks up to four candidates, each a version of the prompt (the draft too) on a
model, and says how many model calls that makes. The first candidate is what the others are
compared with: put the version in use there. A run is a job, so start
`uv run tasks.py worker`. It works on the prompt and the cases as they were when it started.

A run's page has a row per candidate (how many cases passed, how many got better or worse
than with the first, errors, median latency, cost) and a row per case. Cases that got worse
come first. Open one to read each answer with every check's verdict and the reason. The page
names no winner: a candidate that passes more cases can still be worse on the one that
matters to you.

An answer that couldn't be asked for or judged is an error: it counts neither way. **Resume**
asks only for the answers a run lacks, after errors, a restart or **Cancel**. **Delete**
removes a run; its calls stay in Usage. Runs keep their cases when you edit or delete the
eval's.

From code, `GET /api/evals` lists the evals. `POST /api/evals/{id}/runs` starts a run:

```json
{ "candidates": [{ "provider_id": "…", "model": "…", "prompt_version_id": "…" }],
  "judge": { "provider_id": "…", "model": "…" } }
```

Without `prompt_version_id` a candidate is the active version, and `judge` is for evals with a
judge check. `GET /api/evals/runs/{id}` reads a run with every case's result, and
`GET /api/evals/runs/{id}/cases/{case_id}` one case with the answers in full. `POST …/cancel`,
`POST …/resume` and `DELETE` do what the page's buttons do.

Roles: `evals.view` looks at evals and their results, `evals.edit` changes evals and cases,
and `evals.run` runs them and cancels, resumes and deletes runs. Making an eval also takes
`prompts.view`, to pick its prompt, and running one `providers.view`, to pick models. With
Members and roles, Admin, Editor and Viewer don't hold them until you tick them in Configure
→ Roles.

Evals is a feature: its code is in `backend/app/features/evals/` and
`frontend/src/features/evals/`, its tables come from revision 0022
(`backend/alembic/versions/evals/`), and its tests are in `backend/tests/evals/`. It needs
`regex`, for patterns that can be stopped.
