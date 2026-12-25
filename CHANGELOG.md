# Changelog

fstack follows [SemVer](https://semver.org). While it is 0.x, a minor release adds features
or template changes a project has to act on (a migration, a new dependency, a
`.fstack.json` change), and a patch release fixes things. **Template** lists what
`fstack update` brings into projects made from that template.

## 0.18.0 — 2026-12-25

### Template (default)

- **Overview's Background jobs open faster in a workspace with many jobs.** Core revision 0023
  indexes `trans_jobs.created_at`, which the list sorts by: without it MySQL read every job,
  with its payload and result, each time an open Overview asked for the newest 25. With 100,000
  jobs on MySQL's default 128 MB buffer pool, that request went from 713 ms to 24 ms. After
  `fstack update`, run `uv run tasks.py migrate`.
- **Refreshing model prices sends the database one `INSERT`**, where it sent one per model,
  about 560. On a database across a network each of those waited for its own round trip, and
  a price edited on the Models page meanwhile waited for them all. pymysql batches an
  `executemany` only when `VALUES` holds nothing but placeholders, and this one had a fixed
  value: if a batch of yours has one, pass that value in every row.
- **The API keeps answering when a hundred requests arrive at once.** A request took its
  database connection before it had a thread to run on. With enough of them, every thread
  waited for a connection and every connection for a thread: nothing was answered for 30
  seconds, then came 500s. A request now takes its connection with its first SQL statement. A
  `def` route of yours with both `db: DB` and a return type still holds one while FastAPI
  checks the answer: open `with transaction(url, write=False) as db:` inside it instead, as
  `backend/app/api/routes/models.py` does. If code of yours builds a `Connection(...)`, use
  `transaction()` there.
- **A page that waits for a run no longer downloads all of it again every 1.5 seconds.** While
  an agent, a flow, an eval or a job has nothing new, the API answers with a 304 and no body, and
  the dashboard keeps what it has. When something did change, the whole answer comes, as before.
  Any client can have this: each JSON answer to a GET now carries an `ETag`, to send back as
  `If-None-Match`. A client that doesn't gets the answers it always got.
- **Overview's list of jobs comes without each job's `payload` and `result`**, which it never
  showed. `GET /api/jobs` still has them, and `?brief=true` leaves them out, as `useJobs` now
  does: a page of yours that read them from it asks for `GET /api/jobs/{id}`.
- **A long agent session's page stays usable while the agent works.** Its timeline redrew every
  span the session ever had on each frame, though only the clock moves. At 50 turns the page
  went from about 9 to 48 frames a second, and typing in the chat box no longer lags as much. A
  session of 200 turns is still slow. Nothing looks different.
- **Long agent sessions on Claude cost far less.** Every model turn sent the whole conversation
  again, and Claude read it again at full price: it caches a prompt only when asked, and
  nothing asked. Agents and the Playground now ask, on Anthropic, Foundry and Bedrock, for a
  conversation that goes on. A prompt that is sent once is sent as before, and so is
  everything to another server that speaks Anthropic's API.
- **The worker runs 16 jobs at once, not 2.** A job mostly waits for a model, so two long agent
  turns held up everybody else's. A project's `backend/.env` still says
  `APP_WORKER_CONCURRENCY=2`: delete that line to get the new default. Keep a lower number if
  your own jobs work the CPU or hold much memory. Idle slots now take turns looking for a job,
  so more of them don't ask the database more often.
- **A finished job no longer loses its outcome to a deadlock on MySQL.** Looking for jobs
  whose worker had gone locked the rows of all running ones.
- **An eval run ends almost four times sooner.** It asks for 16 answers at once, not 4. A
  provider that takes fewer still slows it down by its rate limit, as before.

## 0.17.1 — 2026-12-25

### Template (default)

- **The dashboard recovers from an outage by itself.** Three pages stayed broken until a manual
  reload once the API or the web server had been away for a few seconds. An agent's session
  page, its chat too, now follows its run again. A dashboard opened meanwhile says that it waits
  for the API, where it showed the sign-in page to someone who was signed in. A page whose files
  didn't load, also because a new version replaced them, says so inside the shell and opens
  once the server answers. `router.tsx` now holds the pages one level deeper, under the route
  that shows this: a test of yours that reads `router.routes[0].children` finds them in
  `router.routes[0].children[0].children`.

## 0.17.0 — 2026-12-24

### Template (default)

- **A feature has settings of its own.** `backend/app/features/<f>/settings.py` holds a
  `Settings(FeatureSettings)` whose fields are `APP_` variables, from the environment or
  `backend/.env`, as the core's are. The feature reads them with
  `get_settings().feature(Settings)`. Move yours there from `backend/app/core/config.py`, under
  the same names, and `fstack update` has nothing of yours to merge in it. If a feature of yours
  has a `settings.py` for something else, rename it: the API stops as it starts and names it.
- **A project chooses its home page and hides core pages** without editing `router.tsx` or
  `AppShell.tsx`. In a feature's `module.ts`, `home: "/widgets"` is where `/` goes instead of
  Overview, and `hide: ["overview", "playground"]` takes core pages out of the navigation. A
  project that sets neither opens on Overview as before.

## 0.16.2 — 2026-12-24

### fstack

- **`fstack update` leaves out what you deleted.** The first update of a project made with
  0.12.0 or older brought Agents and Audio back after you had deleted them, and only in part:
  their new files, without the ones you had deleted. Such a project now stays without them. A
  newer project that deleted a feature's folders gets only the feature's new revisions. In
  both, `--with agents` brings Agents back whole, with its requirements. Any other file that is
  new in the template stays out of a folder you deleted (`! skipped`).
- **A conflict shows the template's lines as you last got them**, between yours and the new
  ones, so you can tell a line you deleted from one the template added.
- **`fstack update` says when it breaks the history of your migrations**: a revision of yours
  needs one the template removed, as 0.13.0 removed 0001–0012, or has the same id as a new
  one. Before, you found out from Alembic: it stopped with a `KeyError`, or read only one of
  the two. The exit code is 1, with `--dry-run` too.

## 0.16.1 — 2026-12-23

### Template (default)

- **Agents run on MySQL 8.** Every run failed there with a syntax error, since Agents came in:
  a query named a column with a word that MySQL reserves (`system`). The tests ran on SQLite,
  which allows it; some of them now run on MySQL too.
- **Cancelling or deleting a flow's or an agent's run as it finishes no longer fails on
  MySQL.** The two could wait for each other's rows until MySQL ended one of them with a
  deadlock error.
- **A flow run's page says the run is gone when it was deleted elsewhere**, instead of showing
  it as running and asking for it again every 1.5 seconds.

## 0.16.0 — 2026-12-23

### fstack

- **`fstack new` makes a backend, a frontend, or both.** On a terminal it asks which, before
  the features: Fullstack (as until now), Backend (the API alone) or Frontend (the dashboard
  alone, for an fstack API that runs elsewhere). `--only backend` and `--only frontend` pick
  one without asking. Without a terminal, or with `--with` alone, a project is fullstack, so
  scripts keep working. A backend and a frontend made with the same name
  (`--dir` keeps them apart) have the same ports unless you choose them, and the API accepts
  the dashboard's address.
- **`fstack update --with frontend`, or `--with backend`, adds the part a project was made
  without**, with the features it has. A backend comes with its `backend/.env`, fresh secrets
  in it, and fstack prints how to start it. `.fstack.json` lists a project's `parts`.
- **A project that deleted `frontend/` or `backend/` stays without it.** The first update of a
  project made before this release writes down the parts whose folders it has. Its README,
  AGENTS.md and CI then lose what they said about the other one, which may conflict with your
  own edits there.
- **A manifest can describe parts**: `[parts.<name>]` tables, and `fstack:with`,
  `fstack:only` and `fstack:end` lines in the files that parts share (CONTRIBUTING).

### Template (default)

- **A new feature, Evals** (`fstack new --with evals`, or `fstack update --with evals`):
  collect cases for a prompt, say what makes an answer pass, and compare up to four
  candidates on them, each a version of the prompt (the draft too) on a model. Rules grade
  the answers (equals, contains, matches a pattern, has the expected JSON fields), and a judge
  model grades what rules can't, with its reason. Cases come from a form or a CSV file. A
  run's page puts the cases that got worse first. Resume asks only for the answers a run
  lacks, so nothing is paid for twice. It brings revision 0022, the `eval-judge` prompt and
  the `regex` package: after adding it, run `uv run tasks.py setup`, `migrate` and `seed`.
- **`runs.run(..., version=)`** runs a prompt text that the caller kept, and a run whose JSON
  never fits its schema raises `runs.InvalidAnswer`, an `Unprocessable` with the last answer
  and its cost.
- **The dashboard's image takes the API's address from `API_URL`** (`http://api:8000` unless
  you set it), and works outside a Docker network of its own: nginx uses the container's name
  servers, not always Docker's. An API on HTTPS is called by its own name, and has to prove it
  with a certificate that a public authority signed. nginx's entrypoint now writes the
  config as the container starts, so `/etc/nginx/conf.d` has to be writable: with a read-only
  root, mount a tmpfs there. If you changed `frontend/Dockerfile` or `frontend/nginx.conf`,
  check that the first still copies the second to `/etc/nginx/templates/default.conf.template`.
- **`API_URL=https://… uv run tasks.py dev`** (or `web`) runs the dashboard against another
  API, which has to list the dashboard's address in `APP_ALLOWED_ORIGINS`. An `API_URL` that
  your shell already exports now counts too: `dev` prints the address it uses.
- **Run again on a failed flow run's job resumes the run**, as Resume does. Until now the job
  ended without doing anything, and the run could no longer be resumed.
- **`tasks.py` lists the tasks of the folders it finds**, `backend/` and `frontend/`.
- **The backend's tests no longer read `frontend/`**: `frontend/src/test/nginx.test.ts` checks
  the address nginx sends. The frontend's tests run without `backend/` too.

## 0.15.0 — 2026-12-22

### Template (default)

- **pui's source is in the project now.** pui became a shadcn registry, so the components the
  dashboard uses are copied into `frontend/src/components/pui/` and imported as
  `@/components/pui/button/button` (blocks as `@/components/pui/blocks/<name>/<name>`), with
  `components.json` and the `@/` alias the shadcn CLI needs. The `pui` package is gone from
  `package.json`, and the npm packages its components use are listed there. Agents' and
  Audio's own components come with those features. `bun install`, `check.yml` and
  `docker build frontend` no longer reach for a git repository. After `fstack update`, run
  `bun install` in `frontend/`. If pages of your own import `pui/<name>`, add the components
  the project lacks (README, pui components), then rewrite the imports in `frontend/`:

  ```sh
  perl -pi -e 's{"pui/([a-z-]+)"}{"\"\@/components/pui/" . (-d "src/components/pui/blocks/$1" ? "blocks/" : "") . "$1/$1\""}ge' $(grep -rl '"pui/' src)
  ```
- **Buttons look as pui draws them**: semibold labels, and an edge around the secondary ones.
  The package's stylesheet had these rules in the wrong order.
- **The dashboard opens with its navigation on top.** `nav_position` defaults to `"top"`
  (`services/settings.py`), and Configure → Appearance lists Top navigation first. A workspace
  that saved a layout keeps it; one that never did now gets the header, and Configure →
  Appearance → Sidebar brings the sidebar back.
- **Usage and a prompt's page open faster on a large ledger.** Core revision 0020 gives
  `trans_llm_calls` an index that holds every column Usage's figures read, in place of
  `ix_llm_calls_created_at`, and one on `prompt_version_id`; Usage reads the period once for
  its totals and breakdowns, not once for each. With 200,000 calls on MySQL's default
  128 MB buffer pool, 30 days of Usage went from 6.1 s to 0.4 s and a prompt's page from
  3.3 s to 12 ms. After `fstack update`, run `uv run tasks.py migrate`.
- **The first load is a third of what it was.** nginx compresses the dashboard's files and the
  API's JSON (`frontend/nginx.conf`; the Playground's stream goes as it is), the build leaves
  out the parts of `src/ui` a page doesn't use, fonts are files instead of text inside the
  CSS, and the session is asked for before React starts. A cold load sends 451 KB instead of
  1.4 MB: on slow 4G the Overview is ready in 3.4 s instead of 8.4 s.
- **A module imported only for what it does has to be listed in `sideEffects`**
  (`frontend/package.json`), or the build leaves it out. If your project has an
  `import "./x"` of its own, add that file; stylesheets are covered.
- **Flows runs on llmfy 0.14** (`>=0.14,<0.15`). Your flows run as before: `run.engine`
  already gave each plain node a thread of its own, which llmfy now does too. If your own
  code uses llmfy outside `run.engine`, read its 0.13 and 0.14 release notes: a plain node
  gets a copy of the state, and its `timeout` now applies. After `fstack update`, run
  `uv sync` in `backend/`.
- **Flows are drawn.** A flow's page shows its steps as a diagram (side by side, joined, by
  condition with what the condition returns, looping back), and a run's page the same with
  how each step stands: done, running, failed, stopped. A finished step opens what it
  returned. It is for reading: flows stay in code, and the diagram is read from their
  `build` (`GET /api/flows/{name}/graph`), so nothing of yours has to change. A run keeps the
  graph it ran, and runs from before this show none. A flow whose condition fails now says
  which node's it was. `START` and `END` now come from
  `app.features.flows.flow`, as `digest.py` has them: a `build` that still imports them from
  llmfy works, but makes the API load llmfy and every provider SDK the first time that flow
  is opened. Revision 0021 (branch `flows`) adds two columns to `trans_flow_runs`: after
  `fstack update`, run `uv run tasks.py migrate`.
- **`GET /api/models` answers faster**: pydantic writes its JSON, not FastAPI's encoder.
- **The backend tests pass on Starlette 1.11**, which a new project installs. It answers 404
  to a path with a trailing `%0A`, which older ones route, and a sign-in test expected that.

## 0.14.0 — 2026-12-16

### fstack

- **fstack runs only the programs it finds in absolute `PATH` folders.** git, uv, bun and
  pnpm are looked up in `PATH`'s absolute folders alone and run by their full path, and
  on Windows fstack sets `NoDefaultCurrentDirectoryInExePath` for what it starts, so a
  `git.exe` or `uv.cmd` in the folder you run `fstack doctor`, `new`, `update` or
  `upgrade` from no longer runs in their place.
- **An install from a URL always updates from its cached clone**, never from a folder in
  the project whose path reads like the install URL.
- **`fstack update` unpacks only folders and regular files from a project's scaffold
  commit**, and refuses a name that is absolute or holds `..`. A link in that commit can't
  write outside the folder any more on the Python 3.12 and 3.13 releases whose tarfile
  `data` filter lets one through.

### Template (default)

- **Login cleanup reads only the expired attempts.** Core revision 0019 indexes
  `sys_login_attempts.attempted_at`, which every sign-in's cleanup filters on. After
  `fstack update`, run `uv run tasks.py migrate`.
- **Agents: a decision names the call it answers.** `POST
  /api/agent-runs/{run_id}/decision` requires `approval_label`, the label of the call the
  person reviewed, and refuses any other with 409, so a stale run page can't approve a
  call nobody saw. The dashboard sends it; an API client that approves calls must too.
- **Agents: a job replays earlier turns' images up to 160 MiB**, newest first; older turns
  go without their images.
- **Model calls a request waits on run on threads of their own**
  (`app/api/routes/_model_calls.py`): runs and the Playground's chat and stream. A member
  may have 4 going at once, and gets 429 past that; the owner's key has no such limit.
- **Audio: an upload's decode and speech run on audio's own threads** (`lanes.py`), one
  of a person's at a time on each, and a decoded frame longer than 30 seconds is refused
  before it is resampled.
- **pui installs over HTTPS, with no SSH key.** Its repository, `ajipurn/pui`, is public
  now: `frontend/package.json` takes it from `git+https://github.com/ajipurn/pui.git`, so
  `bun install` needs no key that can read it. `check.yml` no longer loads the
  `PUI_DEPLOY_KEY` secret (it gives `bun install` the job's own token, for GitHub's API
  limits), and `frontend/Dockerfile` builds with a plain
  `docker build frontend`, without `--ssh default`. After `fstack update`, run
  `bun install` in `frontend/`; you may then delete the `PUI_DEPLOY_KEY` secret and the
  project's deploy key on `ajipurn/pui`.

## 0.13.0 — 2026-12-15

### fstack

- **A project gets only the features you pick.** The default template's Agents (`agents`),
  Audio (`audio`), Flows (`flows`) and Members & roles (`rbac`) are features. On a
  terminal, `fstack new` shows a checklist of them with none ticked, before it writes
  anything. Enter with none ticked makes the core alone. `--with <feature>`, which you can
  repeat, picks features without the checklist. With neither a terminal nor `--with`, the
  project gets no features, and `fstack new` says how to add one. A feature left out
  leaves none of its files in the project, and its requirements leave
  `backend/pyproject.toml` (`av` and `numpy` go with Audio, `llmfy` with Flows).
  `.fstack.json` lists the project's `features`, and the `files written` line of
  `fstack new` names them. A template lists its features in
  `fstack-template.toml`, each a `[features.<name>]` table with `title`, `about`, `paths`,
  `python` and `was`.
- **`fstack update` keeps a project's features, and `--with` adds one.** Both template
  versions are rendered with the project's features, so a feature it doesn't have never
  comes in. `fstack update --with <feature>` adds one: its files come in as added, and
  fstack prints `setup` for its requirements and `migrate` for its revisions. A feature the
  project has already is named and left as it is. fstack can't remove a feature. A
  `.fstack.json` without `features` (fstack 0.12.0 and older) gets the features whose
  files the project last got from the template, where they are now or were before, so a
  project made with 0.8.0 to 0.12.0 keeps Agents and Audio and gets no Members & roles. A
  name in `--with` or `.fstack.json` that the template doesn't have stops the command,
  which lists the ones it has.
- **fstack has its first dependency, `questionary`.** It draws the checklist, and brings
  `prompt_toolkit` and `wcwidth`. `uv tool upgrade fstack` installs them, and only
  `fstack new` on a terminal imports them.
- **`fstack update` says to migrate when a revision comes in as a moved file.** The
  template can replace a revision with a similar one, which the update shows as `renamed`
  (0.12.0's 0011 and the new 0014 are one such pair). The `migrate` hint now counts those
  too. Without the template's `merge_heads`, the hint says to join Alembic's heads when
  there is more than one, not two: each feature has a head of its own.
- **`fstack update` upgrades fstack first.** Installed with `uv tool install` (not
  editable), it runs `uv tool upgrade fstack`, then the same `fstack update` again under the
  new version, so a project gets the newest template without a separate upgrade. A failed
  upgrade (offline, no `uv`) warns and updates with the installed fstack. `--no-upgrade`
  skips it.
- **The checkout's `make try` tasks are gone.** Run the default template where it is
  (`uv run templates/default/tasks.py dev`; the README says how to set it up), and
  `uv run fstack new` from the checkout to see what a project gets. `make` keeps `help`,
  `templates` and `test`.
- **Overlay templates are gone.** No template has used them since `assess` was removed.
  fstack drops `extends`, `fstack-append/`, `[deps]`, `[overrides]` and `scripts/overlay.py`.
  A template is one folder, rendered alone.

### Template (default)

- **Every table keeps its key column in view.** Agents, an agent's sessions, Prompts, Roles,
  Usage's calls and Jobs pin their first column, as Models already did, so a narrow page
  scrolls the rest sideways under it; `src/ui/pinnedColumns.test.ts` fails on a table that
  pins none. An empty table's panel no longer ends in a bare strip: a foot with nothing in
  it (`TablePager` with no rows) is hidden.
- **The Playground's title sits where every page's does.** It says in a line what the page
  is for, as the others do; without one, its title dropped to the foot of the actions.
  `src/ui/pageHeaders.test.ts` fails on a `PageHeader` with neither a `description` nor an
  `eyebrow`.
- **pui v0.5.5.** Run `bun install` in `frontend/` after `fstack update`.
- **Members, each a name and a role with their own key.** `APP_ACCESS_KEY` is the owner's
  key and still does everything. Configure → Members, a table like Roles, adds people by
  name with a role and shows each one's key once; New key, after asking, replaces a lost
  one. A key alone signs in to the dashboard, and it works as a Bearer key. Admin, Editor
  and Viewer come with the database; Configure → Roles edits their permissions
  (`app/core/permissions.py`) or adds roles. A new role or permission applies on the
  member's next request; removing a member or giving them a new key ends their sessions.
  Every API route declares what it needs with `allowed(...)`, and
  `tests/test_permissions.py` fails on a route that declares nothing: give routes of your
  own `dependencies=[allowed(Permission.X)]`, or `allowed()` for every signed-in key. The
  dashboard hides the pages and controls a role can't use. Revision 0014 adds
  `sys_sessions.member_id` and `sys_audit_events.member_id`, and Members and roles' own
  revision 0017 adds `sys_roles` (with the three roles) and `sys_members` (see "Members and
  roles are a feature"): run `uv run tasks.py migrate`. A member with `roles.manage` can
  change any role and member, so treat it as the owner's key.
- **The Playground is a studio, and compares two models.** A 20rem panel beside the chat
  holds the model (`ModelSettings`: the model, then Temperature, Max tokens and Retries as
  pui's NumberField, the first two "Default" until set, every control one width; and the
  tools) and the prompt (`PromptEditor`: the system message,
  example turns sent before the conversation every time, and the variables, the
  `{{names}}` the messages use and names of your own). Compare, in the page's header, splits
  the chat into lanes A and B, each with its own model and effort, under one composer that
  sends to both (pui's `ChatComposer` and `AiChatHandle`); lane B starts from lane A's
  conversation. `CatalogModelPicker` takes `bare`: the field alone, as wide as a row that
  names it. `PlaygroundSettings` is gone.
- **Appearance's Corners is an elastic slider and its Scale a ruler** (pui's ElasticSlider,
  one detent per rounding, and RulerSlider, 90% to 110% in steps of 5), in place of their
  SegmentedControls, without their own label or readout (`hideLabel`, `showValue={false}`), so
  each fits its row. Each saves once it's let go, so the page doesn't change under a drag.
- **Appearance lines up.** Its panel spans the page to the header's right edge (no 60rem
  cap), Navigation is a SegmentedControl like Density, Corners and Scale (the layout
  cards are gone), and every row is one height with its label and control on one centre
  line: a hairline that takes no room parts them, in place of `divide-y`.
- **fstack's schema is one revision.** Its Alembic revisions 0001–0012 are merged into
  0013 (`alembic/versions/20261214_0013_schema.py`), which makes every table, so a new
  database runs one revision; fstack's next ones are 0014 and on. A database at 0013 has
  nothing to run. One still at 0001–0012, or from before 0.7.0, is migrated with fstack
  0.12.0's template first: `migrate` stops it, changing nothing, and says so. The code that
  adopted databases from 0.3.0 to 0.6.0 is gone, and so are the tests of each merged
  revision. A revision of your own whose `down_revision` names 0001–0012 (a merge
  revision too) names `"0013"` instead. `fstack update` removes the merged files; one you
  changed stays (`! kept`): delete it.
- **A feature is a package, `backend/app/features/<f>/`.** Its `routes.py`, `uploads.py`,
  `tables.py`, `handlers.py`, `outputs.py`, `tools.py` and `permissions.py` fill the
  registries, in feature order (`app/core/discover.py`). Its routers are mounted after the
  core routes, and the one in `uploads.py`, under `/api/uploads/`, takes raw bodies up to
  its own `MAX_BODY_BYTES`. The API also loads the features' tools and permissions as it
  starts, and the worker their tools. Audio is the first of fstack's (below). The flat
  module files are gone: `app/api/routes/<m>.py` is no longer mounted on its own, and
  `app/db/tables_<m>.py`, `app/workers/handlers_<m>.py`, `app/llm/outputs_<m>.py` and
  `app/services/tools_<m>.py` are no longer read. Move such a module into a feature
  package of its own.
- **Permissions come from a registry, a feature's too.** `permissions.registry()` lists the
  core's `PERMISSIONS` (it was `REGISTRY`), then each feature's: a StrEnum of its own and a
  `PERMISSIONS` tuple of `Spec`s in its `permissions.py`. `Spec.permission` is a `str`.
  `allowed()`, `parse()`, `ordered()` and the roles checklist read the registry, and the
  owner's key holds every permission in it. A permission that two of them list stops the
  API, naming both. `everything()` replaces `ALL`, `auth.owner_access()` replaces
  `auth.OWNER`, and `TITLES` is gone: change code of your own that imports them.
- **`migrate` runs every Alembic head.** `alembic.ini` sets `recursive_version_locations`,
  so fstack's features can keep their revisions in `alembic/versions/<f>/`, each on a
  branch of its own. `uv run tasks.py migrate` and `app.db.migrations.migrate()` run
  `upgrade heads`. `uv run tasks.py revision` joins several heads first, as
  `python -m app.cli.merge_heads` does, and migrates to the join before it writes your
  revision. `merge_heads` also joins heads that are all fstack's. `adopt(tables)`
  (`app/db/migrations.py`) is for a feature's first revision: a database that has all of
  its tables keeps them, one with none gets them, and one with only some stops before
  anything is changed.
- **Audio is a feature.** Its routes, the recordings upload, its service, its PyAV decoding,
  its tables, the `audio.transcribe` job and its permissions move out of the core into
  `backend/app/features/audio/`, its tests into `backend/tests/audio/`, and its page's
  route, tab and access into `frontend/src/features/audio/module.ts`. Its rules and README
  are in those folders now. The URLs, the job kind, the tables and the permissions'
  values stay as they were: `Permission.AUDIO_VIEW` and `AUDIO_EDIT` are now
  `AudioPermission.VIEW` and `EDIT` (`app/features/audio/permissions.py`). The Audio tab
  keeps its place after the Playground, where modules' tabs go, and its permissions come
  last in the roles checklist. `POST /api/uploads/recordings` keeps taking up to
  `APP_AUDIO_MAX_MB`, from the feature's `uploads.py`; the core's uploads now take 100 MiB
  at most (`APP_IMAGE_MAX_MB`'s ceiling), and `APP_AUDIO_*` stay in `app/core/config.py`.
  Revision 0013 no longer makes `trans_recordings` and `trans_transcripts`: Audio's own
  revision 0015 (`backend/alembic/versions/audio/`, branch `audio`, on 0013) makes them,
  and a database that has them already keeps them, rows and all. After `fstack update`, run
  `uv run tasks.py migrate`. Code of your own that imports `app.services.audio`,
  `app.core.audio`, `TranscriptionCreate` or `SpeechCreate` imports them from
  `app.features.audio` (`service`, `decode`, `schemas`) instead. One of the old files you
  changed stays (`! kept`): move your change into the feature and delete it.
- **Agents is a feature.** Its routes (agents, sessions and runs), its service, its tables,
  the `agent.run` job, the `save_note` tool, its permissions and its schemas move out of the
  core into `backend/app/features/agents/`, its tests into `backend/tests/agents/`, and its
  pages' routes, tab and access into `frontend/src/features/agents/module.ts`. Its rules
  and README are in those folders now. The URLs, the job kind, the tables, the tool and the
  permissions' values stay as they were: `Permission.AGENTS_VIEW`, `AGENTS_EDIT` and
  `AGENTS_RUN` are now `AgentPermission.VIEW`, `EDIT` and `RUN`
  (`app/features/agents/permissions.py`). Modules' tabs go in folder order, so the tabs read
  as before: Overview, Playground, Agents, Audio, Prompts, Usage. Agents' permissions come
  after the core's in the roles checklist. The core no longer names Agents: a prompt's
  `agents` (names) is now `used_by`, a list of `{label, href}` that features fill from their
  `prompts.py` (`used_by(db, key)`); the prompt's page links each in place of Delete, and
  deleting a prompt in use still answers 409. A tab's sidebar rows come from its
  `useBranch` hook (`Branch` in `src/app/sidebar.ts`), and `sidebarItems()` no longer takes
  `counts`. `POST /api/uploads/attachments` and `DELETE /api/files/{id}` let through any
  permission whose `Spec` has `attaches=True`: `playground.use` and `agents.run`, as before.
  Revision 0013 no longer makes `master_agents` and the `trans_agent_*` tables: Agents' own
  revision 0016 (`backend/alembic/versions/agents/`, branch `agents`, on 0013) makes them,
  and a database that has them already keeps them, rows and all. After `fstack update`, run
  `uv run tasks.py migrate`; nothing else is needed. Code of your own that imports
  `app.services.agents`, `app.api.routes.agents` or the agent schemas in
  `app.schemas.models` imports them from `app.features.agents` (`service`, `routes`,
  `schemas`) instead; `calls.by_run` and `calls.by_sessions` are `service.run_usage` and
  `service.session_usage`, and code that reads a prompt's `agents` reads `used_by`. One of
  the old files you changed stays (`! kept`): move your change into the feature and delete
  it.
- **Members and roles are a feature.** Configure → Members and Roles, their API
  (`/api/members`, `/api/roles`), their services, tables and schemas, and `roles.manage`
  (`RbacPermission.MANAGE`, `app/features/rbac/permissions.py`) live in
  `backend/app/features/rbac/`, their tests in `backend/tests/rbac/`, and the two pages, with
  what opens them, in `frontend/src/features/rbac/module.ts`, beside their rules and README.
  The roles checklist shows the Roles area after Agents and Audio, as a feature's
  permissions come after the core's. The core keeps the owner's key, sessions, the sign-in
  throttle, each request's `member`, `role` and `permissions`, `allowed()`, and who acted in
  the audit log. A feature's `keys.py` says who any other key is (`holder`, `resume` and
  `signed_in`, read by `auth.keyring()`; the feature calls `auth.end_sessions` when a member
  goes or gets a new key), and Members and roles' does that for members' keys. Without such
  a feature the owner's key is the only key: any other key gets 401, and a session that names
  a member is refused. Revision 0014 adds the two `member_id` columns; Members and roles'
  own revision 0017 (`backend/alembic/versions/rbac/`, branch `rbac`, on 0014) makes
  `sys_roles`, with Admin, Editor and Viewer, and `sys_members`, and a database that has
  them already keeps them, rows and all. A test that needs a key holding some permissions
  takes the `keyring` fixture and makes one with `key_for(...)` (`tests/keys.py`), with or
  without Members and roles.
- **Flows: multi-step model work in code, a new feature (`flows`).** A flow is an llmfy
  FlowEngine whose nodes ask prompts: steps in order, side by side and joined, by
  condition, with retries. llmfy (`>=0.12,<0.13`) is there for its FlowEngine only: every
  model call is `run.ask(...)`, which is `runs.run_prompt` on the run's provider and
  model. `app/features/flows/catalog.py` lists the flows, and Digest ships as the example,
  with its prompts in `backend/prompts/flow-digest-*.md`. A run is a `flow.run` job on an
  input that its flow's pydantic model checks (422 when it doesn't fit). llmfy's
  checkpoint of each node that finishes is the run's trace (`trans_flow_checkpoints`),
  written by the job's lease holder only. A failed or stopped run resumes: the nodes that
  finished give what they returned, without asking the model again, and the rest run. The
  dashboard has Flows, a flow's page with a form made from its input schema, and a run's
  page, under `flows.view` and `flows.run`. Flows' revision 0018
  (`backend/alembic/versions/flows/`, branch `flows`, on 0014) makes `trans_flow_runs` and
  `trans_flow_checkpoints`. To add it to a project, run `fstack update --with flows`, then
  `uv run tasks.py setup`, `migrate` and `seed`. With Members and roles, tick its two
  permissions for the roles that need them.
- **Usage's day test passes at every hour.** `test_days_still_counts_back_from_now` took
  today's date in UTC while Usage counts days in the workspace's time zone, so with
  Asia/Jakarta (UTC+7) it failed every night from midnight to 07:00. It takes the date in
  the workspace's zone now.
- **Agents' and Audio's page styles live with them.** Their rules leave `styles/kit.css`,
  `layout.css` and `pui.css` for `features/agents/agents.css` and
  `features/audio/audio.css`, which each feature's `module.ts` imports, so a project without
  them carries none of their CSS; the pages look as before. A feature's sheet may load
  before `styles/index.css`, so one that puts rules in Tailwind's layers names their order
  first (`@layer theme, base, components, utilities;`).
- **A stacked chat keeps its height.** Where the content area is too narrow for the
  Playground's panel beside its chat, or an agent session's panes side by side, the chat is
  36rem tall and scrolls inside, as meant: it grew as long as the conversation, since pui's
  AiChat `fill` (`height: 100%`) outranked the 36rem. Those two chats drop `fill` (Compare's
  lanes keep it), and `.studio > .studio-chat` outranks the height AiChat sets itself.

## 0.12.0 — 2026-12-14

### Template (default)

- **Audio's Recordings and Speech switch with a SegmentedControl** (`pui/segmented-control`),
  sm like the Record and Upload buttons beside it, in place of 0.11.0's LiquidTabBar.
- **Audio's recordings are a list beside the open one.** Once the page has room, the
  recordings list sits on the left and the open recording on the right, in place of the
  drawer: its player and waveform, its transcripts and a new transcription. `?recording=`
  opens one, else the page's first, and its row is lit; narrower, it goes under the list.
  While it plays, a transcript with word times lights the word playing (`useCue` from
  `ui/sharedAudio.ts`, which now holds the audio elements players share); a click on a word
  still plays from there. `RecordingDrawer` is now `RecordingPane`, and the list's columns
  fold into one: name, then source, length, transcripts and age.
- **The dashboard's own icons are Tabler's too**, so they match pui's. `@gravity-ui/icons`
  is gone and `@tabler/icons-react` is a dependency. The app's icons keep their names and
  come from `src/ui/icons.tsx`, drawn with `--pui-icon-stroke` at 16px unless CSS sizes
  them. Code of your own that imports `@gravity-ui/icons` imports from `ui/icons` instead,
  or wraps a Tabler icon with `glyph(IconName)`. Run `bun install` in `frontend/` after
  `fstack update`.
- **The sign-in page has pui's AiMascot in place of the logo, and it follows the sign-in**:
  ready, listening while a key is typed, thinking while it is checked, an error when it is
  refused, and done for 700ms before the dashboard opens. The key is a `PasswordField`
  (Show key), and editing a refused key clears its error. The page no longer says where
  the key is kept (`APP_ACCESS_KEY` in `backend/.env`). `useSignIn` no longer opens the
  shell by itself: call `enter(session)` from `app/session.ts` with its answer.
  `BrandMark`'s `lg` size, which only the sign-in page used, is gone.
- **The status counts worker slots, not processes.** A worker says in its heartbeat how
  many jobs it runs at once (`APP_WORKER_CONCURRENCY`), and `/api/health`'s
  `worker.workers` adds those up across live workers: one worker at 2 reads "Worker: 2
  online". This adds a migration: revision 0013 puts `slots` on `sys_worker_heartbeats`
  (`uv run tasks.py migrate`), and a worker reads as 1 until it restarts on the new code.
- **A row's own action stays at the table's right edge.** Its column takes whatever width
  the others leave, so its button (an agent's Delete, a provider's menu…) sits at the end
  of it however they are resized, and stays in view while a wide table scrolls sideways
  (`col-action` in `styles/pui.css`).
- **The dashboard starts with default density, large corners and a 100% scale** (they
  were compact, medium and 95%). A workspace that never saved its appearance takes the new
  look after `fstack update`; Configure → Appearance sets Compact, Medium and 95% back. The
  project's accent and Asia/Jakarta stay the defaults.
- **Recordings delete from their list**, as agents and prompts do: a row's own Delete while
  it is hovered or focused, and ticked rows (across pages) from the selection bar. The
  drawer's Delete recording asks the same way (`DeleteRecordingsDialog`).
  `useDeleteRecording(id)` is `useDeleteRecordings(ids)`.

## 0.11.0 — 2026-12-14

### Template (default)

- **pui v0.5.1** (0.10.0 shipped v0.4.9): run `bun install` in `frontend/` after
  `fstack update`. The entries below say what each release brought.
- **A reasoning model's reply says how long it thought, and what.** In the Playground, a
  reply from a model its catalog says reasons wears the model's mark with "Thinking", then,
  once the answer starts, "Thought for Ns", which opens onto its reasoning, drawn as
  markdown (OpenAI's summaries title each part in bold). Such a model is asked for its
  reasoning at its default effort too, not only when an effort is picked
  (`ModelSpec.reasons`, from `pricing.reasons`): OpenAI's Responses API for a summary,
  Gemini for its thoughts. A reply with no reasoning to open (OpenAI sends no summary when
  the model barely reasoned) and a reply from any other model have no head, so no mark
  stands alone above the answer (pui v0.5.1's AiChat).
- **`test_jobs.py` no longer fails on a busy machine.** Its test of a job cancelled while it
  runs gave the lease half a second of real time, so one heartbeat that a loaded machine
  held back longer than that let the lease run out. The test now sets the leases' clock
  itself.
- **Model calls go through the providers' own SDKs; llmfy is gone.** `app/llm/providers/`
  has one adapter per wire API (OpenAI Chat Completions and Responses, Anthropic Messages,
  Bedrock Converse, Gemini) on `openai`, `anthropic`, `boto3` and `google-genai`, each a
  `backends.Provider` that sends a conversation whole or streamed and reads its text, tool
  calls, usage, finish reason and reasoning. SDK errors become `errors.ProviderFailure`s
  (`Unauthorized`, `RateLimited`, `TimedOut`…), which replace llmfy's exceptions: code of your
  own that caught `llmfy.*Exception` catches these. Run `uv sync` in `backend/` (the
  dependencies changed). What behaves differently: Claude gets no temperature (the anthropic
  SDK speaks API version 2026-10-21, which refuses it on every model); an assistant's text
  beside its tool calls is kept, in the answer and when it is sent back; Gemini's thinking
  tokens are billed as output; with a reasoning effort, OpenAI's Responses API is asked for a
  reasoning summary (sent once more without it, and remembered, where the organization can't
  have one) and Claude for its summarized thinking; Bedrock keys AWS doesn't know read as
  rejected credentials. Listing a Gemini provider's models, and Gemini transcription and
  speech, failed on every call (a `genai.Client` closes its HTTP client once it is let go):
  they hold the client now.
- **A Playground turn streams.** `POST /api/playground/chat/stream` answers one JSON object a
  line: the model's reasoning and text as it writes them, each tool call as it runs and
  ends, then `done` with the reply `/chat` returns (now with the model's `reasoning`), or
  `error`. A failure after a piece was shown is never retried (`CallFailed.streamed`), and
  Stop ends the stream. The Playground reads it: the reply's head wears the model's mark, says
  "Thinking" (shimmering) while the model reasons and "Thought for Ns", which opens onto its
  reasoning, once it answers, and the answer appears as it is written. Its stats measure the
  first token and the speed of the writing.
- **A Playground reply says who it waits for**: until its first piece arrives, its status
  line reads "Waiting for <model>", and that it may call its tools when some are on.
- **The Playground's chat header holds one size.** AiChat's New chat button takes the sm
  control's height and corners, as the model pill beside it does (pui v0.5.0's AiChat).
- **pui's icons are Tabler's** (pui v0.5.0, `@tabler/icons-react`), and `lucide-react` no
  longer comes with pui. pui's icons keep their names and draw with `--pui-icon-stroke`
  (2 by default). CSS of your own that targets `svg.lucide` inside a pui component targets
  `svg.tabler-icon`. Run `bun install` in `frontend/` after `fstack update`.
- **Buttons in a row read as one height.** pui v0.4.10 gives every Button variant the same
  drop shadow, so a red Delete or a dark Create no longer looks taller than the Cancel
  beside it.
- **Audio's Recordings and Speech are a LiquidTabBar** (`pui/liquid-tab-bar`), as tall as
  the sm Record and Upload buttons beside it (pui v0.5.0's `size`, which follows the
  workspace's scale and density).
- **A reply's Copy and Retry stay at the top when its stats open**, and its stats line sits
  on their centre line, open or not (pui v0.4.11's AiChat; the overrides in
  `styles/pui.css` are gone).
- **A reply's cost under a hundredth of a cent shows two significant digits** ($0.000038),
  not $0.0000 (pui v0.4.10's GenerationStats).
- **A delete button is red, and says what it deletes.** The Delete in an agent's, a
  session's, a prompt's and a recording's header is pui's `danger` variant, not `ghost`, as
  row deletes are `ghost-danger`, and reads Delete agent, Delete session, Delete prompt or
  Delete recording; `ui/deleteButtons.test.ts` fails on a button that deletes in any other
  variant.
- **A confirmation's buttons are sm, as every other dialog's.** Each ConfirmDialog takes
  pui's `size="sm"` for its Cancel and Confirm (pui drew them md), and
  `ui/buttonSizes.test.ts` now holds ConfirmDialog to a size too.
- **An agent's sessions can be ticked and deleted together**, as agents and prompts can:
  a row's checkbox shows on hover and ticked sessions bring up the SelectionToolbar.
  `DeleteSessionDialog` takes `sessionIds`, and `useDeleteAgentSession(agentId)` is now
  `useDeleteAgentSessions(agentId)`, whose mutation takes the ids.
- **The selection toolbar stands out.** `SelectionBar` draws pui's SelectionToolbar
  `inverted`: a dark bar on the light theme and a light one on the dark, so ticked rows
  and what to do with them are hard to miss. A page can still pass `appearance="raised"`.
- **An agent talks in sessions, and remembers them.** A session keeps the prompt version,
  provider and model it started with, and each input to it is a run, its next turn, which
  sees the session's completed turns before it (their inputs, model turns, tool results and
  answers; a turn that failed or was cancelled is left out). A session takes its next input
  only once its last turn finished; while that turn's job stopped part-way the session is
  `stopped` (resume or cancel the turn). The API gains
  `GET`/`POST /api/agents/{id}/sessions`, `GET`/`DELETE /api/agent-sessions/{id}` and
  `POST /api/agent-sessions/{id}/runs` (409 while the last turn hasn't finished).
  **`POST /api/agents/{id}/runs` and `GET /api/agents/{id}/runs` are gone**: code that
  started runs with the first starts a session instead and finds the run in its `runs`, and
  code that listed an agent's runs lists its sessions. A run carries `session_id` and `seq`,
  and a model step the request it made (`output.call_id`). This adds a migration: revision
  0012 adds `trans_agent_sessions` and makes each existing run a session of its own, under
  the run's id (`uv run tasks.py migrate`).
- **An agent's page lists its sessions, and a session has a page of its own**, as OpenAI's
  Agents platform shows them. The agent's Sessions tab (in place of its chat and runs) is a
  table of its sessions: the first input, status, turns, tokens, cost, when it started and
  its last activity, with a row's own Delete; **Start session** opens a new one. A session's
  page (`/agents/{id}/sessions/{session}`, `features/agents/SessionPage.tsx`) shows its
  facts, a timeline of its model turns, tool calls and waits for an approval (pui's
  AgentTimeline), and three panes: the conversation (pui's AiChat, `SessionChat.tsx`), whose
  messages are the session's next turns and which follows a turn still going when it opens;
  the trace, each turn with its model turns and each call under them; and the picked span's
  details, with a model turn's request and response when `APP_LOG_LLM_PAYLOADS` keeps them
  (`features/agents/session.ts` maps a session onto all three). A retry or an edit of a
  reply that completed starts a new session from that message, without the turns before it;
  retrying one that failed goes on in the session. Stop cancels a turn going, and so does
  another message, a retry or an edit; leaving the page or New chat leaves it going. A turn
  that stopped part-way shows Resume and Cancel turn, and the session takes no input until
  one of them. The timeline cuts the quiet between turns to two seconds. A tool step says
  whether its call ran (`output.ran`), and a session deleted while an approved call runs
  keeps no note from it.
  A run's page names its session and turn, and Run again starts a new session.

## 0.10.0 — 2026-12-14

### Template (default)

- **The frontend rules moved to `frontend/AGENTS.md`.** Coding agents load them only when
  they work under `frontend/` (`frontend/CLAUDE.md` imports the file for Claude Code), so
  the root `AGENTS.md` that every session reads is about a fifth shorter. It points to the
  new file. If your project edited the Frontend rules section, `fstack update` may stop on
  a conflict there: keep your lines by moving them to `frontend/AGENTS.md`.

- **The dashboard installs pui**, a private React component library (`pui` in
  `frontend/package.json`, release `v0.2.0` of `ajipurn/pui`, fetched over SSH). Its
  components import from their own paths (`pui/breadcrumb`, `pui/button`…). The agent run
  page shows a Breadcrumb and an AgentStatus (in place of the status chip and Cancel run),
  each Playground reply its GenerationStats, and Usage a DateRangePicker (in place of the
  7/30/90 days switch) and a Sunburst of spend by provider and model. pui draws with the
  dashboard's tokens (a `--pui-*` block at the end of `styles/tokens.css`), `PuiProvider` in
  `frontend/src/app/Root.tsx` sends its links through React Router, the Geist and Inter
  weights it uses load in `styles/index.css`, and Vitest loads it through Vite
  (`vite.config.ts`). After `fstack update`, run `bun install` in `frontend/`. Installing
  now needs an SSH key that can read `ajipurn/pui`: yours locally, the new `PUI_DEPLOY_KEY`
  secret in GitHub Actions (`check.yml` loads it), and `docker build --ssh default` for
  `frontend/Dockerfile`. The README's "pui components" section says how to make the deploy
  key.
- **The dashboard drops React Aria: every control and overlay is pui's** (release
  `v0.3.0`). `react-aria-components` is no longer a dependency, and `src/ui` keeps the
  app's own compositions (Panel, Card, PageHeader, Field, Chip, Stat, CodeBlock,
  CopyButton, AudioPlayer, ModelPicker, Pagination, ActionBar, SaveBar…). The kit's
  Button, PlainButton, buttonClass, Input, Textarea, Select, Segmented, SearchField,
  Switch, Checkbox, Radio, Dialog, ConfirmDialog, Drawer, Menu, Tooltip, Focusable, Tabs,
  Table, Progress, Disclosure, Dropzone and FileButton are gone, and so are
  `lib/sortRows.ts` and `lib/rangeSelect.ts`. Pages of your own that used them import
  pui's instead (`frontend/AGENTS.md` lists them; each has a "For the template" section in
  `node_modules/pui/docs/components/`):
  - Buttons take `onClick`, `disabled` and `loading` (were `onPress`, `isDisabled`,
    `pending`). pui's default variant is `primary` (the kit's was `secondary`), `soft` and
    `danger-soft` are gone, an icon-only button is an `IconButton`, and a router link
    styled as a button is a `ButtonLink href`.
  - Fields label themselves: `<Field label hint><Input/></Field>` becomes
    `<Input label description error/>` (`hideLabel` to hide it). `Field` now only names a
    control without a label of its own, such as a SegmentedControl.
  - Select, SegmentedControl and SearchField take `onValueChange`; Checkbox and Switch
    `onCheckedChange`. `ModelPicker` takes `label` and `onValueChange`.
  - Dialog and Drawer are a root plus `DialogContent`/`DrawerContent`, which take the
    title, description, footer and width. `ConfirmDialog` takes `tone="danger"` and an
    `onConfirm` that returns the mutation's promise.
  - Lists are pui's `DataTable` (`pui/sortable-data-table`): columns take `key`,
    `selected`/`onSelectedChange` become `selectedKeys`/`onSelectionChange`, and sorts
    say `"asc"`/`"desc"`.
  - The kit CSS for the controls is gone. Rules of your own that select react-aria's
    `data-hovered`, `data-pressed` or `data-focus-visible` use `:hover`, `:active` and
    `:focus-visible`.
  After `fstack update`, run `bun install` in `frontend/`. The first-load chunk drops from
  about 353 KB to 111 KB gzipped.
- **Usage takes a date range.** `GET /api/usage/summary` takes `start` and `end`
  (`YYYY-MM-DD`, whole UTC days, both included, 365 at most) in place of `days`, which
  works as before. `calls.summary(db, period)` takes the number of days or a
  `(first, last)` pair of dates: code of your own that passes `days=` by name now passes it
  by position.
- **Sizes and radii are pui's.** Controls are xs 24 / sm 28 / md 36 / lg 44 px (were
  24/28/32/36) with pui's text, padding and radius, and the app's own nav items, crumbs,
  worker status and account card follow the same scale: `--control-h-*` in
  `styles/tokens.css` now read pui's heights, and the new `--control-r-sm`, `--control-r`
  and `--panel-r` its radii. Panels, cards, tables and the floating bars take pui's panel
  radius. `--radius-lg` and `--radius-xl` are gone: CSS of your own that used them
  takes `--panel-r`.
- **pui v0.4.9, and a new sidebar: a rail beside pui's NavSidebar**
  (`app/RailSidebar.tsx`, drawn to pui's ResourceSidebar: a 260px panel that opens out of
  the rail, a 44px header, muted icons, the list fading out at its foot). The rail holds the brand, a
  Workspace and a Configure space, and the status and the account at its foot; beside it
  a panel titled by the space lists its pages in `NavSidebar` (`pui/nav-sidebar`), with
  Overview's running jobs at its right. Agents and Prompts fold open like the CRM
  screen's folders: All agents (how many), each agent (its runs), then New agent, which
  opens the dialog (`?new` on that page); Prompts the same with published versions. Rows
  are links, and the URL picks the current one (`app/sidebar.ts`). Picking a space on the
  rail shows its pages without leaving the page, and the panel's hide button or `[` folds
  it away. Nothing in the sidebar sinks when pressed (rows, rail, account), and the current row
  keeps the others' weight: its colour and raised surface mark it. The rows move like
  pui's UserMenu (`app/SidebarGlide.tsx`, on `motion`): one hover highlight glides from
  row to row under the pointer, and the current row's surface glides to the next page's
  row, following a folder as it folds; both sit still under reduced motion. The page's sheet is as tall as the sidebar and scrolls inside, with the
  body's overlay scrollbars (`useScrollbars` in `ui/scrollbars.ts`), so a `SaveBar` sticks
  to the sheet. Configure's pages are the Configure space there, so Configure drops
  its own list in the sidebar layout (`app/navLayout.ts` says which layout is drawn).
  Below `md` the sidebar still folds into the header. `NavTabs` is the header's tabs only
  now (its vertical mode and CSS are gone). SegmentedControl's
  value is generic in v0.4.0, so Providers drops its casts; a pui `Button` defaults to
  `type="button"`, so a submit button in a form of your own says `type="submit"`.
- **Prompts are edited, tested and shipped in pui's Prompt studio**
  (`pui/prompt-studio`). A prompt's page shows its versions, a draft that saves as you
  type, Publish (with a note and Activate) and Discard, the versions' word diff, and a test
  run on the provider and model you pick: the run records like any request and shows its
  real latency, tokens and cost ("unpriced" when the model has no price). The digest,
  publish time and call count sit in a line above it (`features/prompts/studio.ts` maps
  the API onto the studio). The page's own editor, version list and line diff are gone,
  and so is the `diff` package.
- **An agent run is pui's AgentRun card** (`pui/agent-run`). It titles the run with the
  input's first line and shows its model, its status and a clock of the time the model
  and the tools took (not the time a person took to decide); then its steps, each opening
  in place: what the model chose, each tool's arguments and output, each approval where
  it waited. A call waiting for approval shows its sentence and its arguments with Approve
  and Reject, and Reject asks for a note the agent reads. The run ends with the answer
  (line breaks kept) or why it stopped. Run again, also the card's restart button, starts
  a new run on the same input and images (`features/agents/runs.ts` maps the API onto the
  card). The page's own step list, approval panel and answer panel are gone, and so is the
  AgentStatus pill: Cancel run and Copy answer are buttons in the page header. The input
  panel shows only for images or a second line.
- **The dashboard is denser and flatter, like a tool.** pui runs at its compact density
  (`--pui-row-adjust` in `styles/tokens.css`). A panel is one
  surface with a hairline ring: its head and foot are split off by hairlines instead of
  sitting in a gray frame, and panels and cards have no drop shadow. Tables get a header
  strip and 44px rows (were 60px) split by hairlines, and the panel's ring is their border.
  KPI tiles (`Stat`) are a muted label over the value on one card. The header is 48px (was
  52px). Pages and features are unchanged. CSS of your own that read `--inner-radius` or
  `--table-radius` takes `--panel-r`.
- **A rejection can say why.** `POST /api/agent-runs/{id}/decision` takes an optional
  `reason` (500 characters at most): the agent reads "The person rejected this action.
  Their note: …" in place of the bare sentence, and the approval step's output keeps the
  note, and `awaiting`, the sentence the person decided on. A decision without a reason
  works as before; approvals recorded earlier have neither field, and the run page says
  "no reason given".
- **The dashboard opens with the sidebar.** `nav_position` defaults to `"side"`
  (`services/settings.py`), and Configure → Layout lists Sidebar first. A workspace that
  saved a layout keeps it; one that never did now gets the sidebar, and Configure →
  Layout → Top navigation brings the header back.
- **One status icon for the API and the worker, not the environment.** A heartbeat icon
  (`Pulse`) at the foot of the sidebar's rail, above the account (in the header beside it with the
  top navigation), green while a worker runs, amber while jobs would wait for one, red when
  the API can't be reached, grey until it answers. Its tooltip has a line for the API and
  one for the worker (`app/status.ts`).
- **The Playground and an agent's form pick their model in pui's ModelPicker**
  (`CatalogModelPicker` in `src/ui`, the picker's field layout under a `<label>`): a pill
  with a search that finds a model by name or id
  (or takes an id the list doesn't have), and under it the model's context window and its
  input and output price per million tokens. They come from the new
  `GET /api/providers/{id}/models`, which matches each listed model to its catalog the way
  billing does (`pricing.describe_models`, beside `find_rates`, now built on
  `find_price_row`), so a model shows "Unpriced" or "Unknown" only when its calls are
  recorded so. A blank model reads "Choose a model". The audio pages and a prompt's
  test run keep the plain `ModelPicker`.
- **Page-header actions are sm, like the sidebar's rows** (26.6px, 12.35px text), not md:
  the header's buttons, selects and date range no longer outweigh the navigation beside
  them. A page of your own passes `size="sm"` to its header actions.
- **Every button names its size; none is pui's md default.** Use sm for actions, toolbars,
  dialogs, empty states and forms, and xs for panel feet and row actions. The Audio page's
  Record and Upload, the dialogs' footers and the empty states' actions were md.
  `src/ui/buttonSizes.test.ts` fails on any `Button`, `IconButton`, `ButtonLink` or
  `FileButton` without a size, on your own pages too. Give each one `size="sm"`, or `xs` in
  a panel's foot.
- **pui's current rows, checks, washes and focus rings take the dashboard's accent**
  (`--pui-detail: var(--accent)` in `styles/tokens.css`), not pui's blue detail, so the
  sidebar's current row and rail space are monochrome like the rest.
- **Overview's figures are pui's Metric explorer** (`pui/metric-explorer`): spend,
  requests, error rate and average latency over the last 7 or 30 days, each beside the
  period before it, with a sparkline; a card opens a daily chart with the previous period
  dashed behind it. Spend and requests add up over the window; the error rate and latency
  average over it weighted by the day's requests (`features/overview/metrics.ts`). Spend,
  errors and latency are better down, so a rise there shows red. It replaces the four stat
  cards and the spend chart.
- **Every table is pui's DataTable, paged with pui's Pagination.** Background jobs, the
  Prompts list and Models & pricing were plain tables; Agents, an agent's runs, Audio's
  recordings and Usage's requests had no pages (the latest 50, or Load more). Each now has
  "26–50 of 312", rows per page (kept per table in this browser) and the pages in its
  panel's foot (`TablePager`, `usePager` in `src/ui`). The logs page on the server:
  `GET /api/usage/calls`, `/api/audio/recordings` and `/api/agents/{id}/runs` take
  `offset` and answer `X-Total-Count` (read with `getPage` in `lib/api.ts`), and
  `GET /api/jobs` takes `limit`/`offset` and returns `total`; the bodies are as before.
  Agents, prompts and the price catalog (now up to 500 matches) page in the browser with
  `useLocalTable`, whose headers sort the whole list. The app's own `Pagination` (and
  `pageItems`, `pageOf`) is gone.
- **Usage is a strip of figures over one chart, then one breakdown table.** Four tiles show
  the range's requests (with the error rate), tokens (audio heard or characters spoken when
  narrowed to transcription or speech), spend (with how many requests are unpriced) and p95
  latency; each is a tab of the daily chart under them, and Spend's links to Models &
  pricing when requests lack a price. Under them, one table breaks the range's requests down
  by model, provider, prompt or capability, with their errors, in place of the Sunburst and
  the two lists, and the requests below keep to the same range. The range and the filters
  sit in a row under the header, and Clear usage moved into the header's ⋯ menu
  (`features/usage/Figures.tsx`, `Breakdown.tsx`). The summary adds `by_provider`, every row
  and day counts `audio_seconds` and `characters`, and `GET /api/usage/calls` takes `since`
  and `until` (`YYYY-MM-DD`, both included).
- **A table's panel has no head.** Its title and controls go in a `SectionHeader` above
  it, as every list already did; `ui/tablePanels.test.ts` fails on a `<Panel title>` or
  `<Panel actions>` around a table. A page of your own that titles a table's panel moves
  the title out.
- **Times are Jakarta's (UTC+7), or the workspace's time zone.** A new `timezone` setting (any IANA zone,
  `Asia/Jakarta` by default; Configure → Appearance → Time) decides how dates and times
  show, and where days start: Usage's and Overview's days, the range presets and their
  today, and the calls `since` and `until` keep are whole days there. The agents'
  `current_time` tool answers in it, with its offset. Times are still stored in UTC.
  `calls.summary` counts days in `settings.zone(db)`, and `dateTime` in `lib/format.ts`
  shows times in the zone `useLook` sets. This adds a dependency, `tzdata`, for the zones
  where the system has none (slim images): run `uv sync` in `backend/`.
- **A dialog opens at full size.** pui's dialog grew in from 97%, and a browser could keep
  what it painted at that scale once the dialog stopped, until something repainted part of
  it: the Add provider dialog's Enabled switch showed its knob a pixel high until hovered,
  and a confirmation's red button stayed small and pale beside Cancel. Dialogs, confirmations
  (an `alertdialog`) too, now slide and fade in without scaling (`dialog-reveal` in
  `styles/pui.css`).
- **Providers and models wear their logos**, from pui's `pui/model-marks`. A provider shows
  its platform's (OpenAI, Anthropic, Amazon Bedrock, Gemini, Cloudflare Workers AI,
  Microsoft Foundry) in the Providers table, the model picker's groups and Usage's
  breakdown; an OpenAI- or Anthropic-compatible endpoint elsewhere keeps its initial. A
  model shows its maker's (Claude, GPT, Gemini, Llama…), read from its id, also behind a
  platform. `providerMark(provider)` in `src/ui` picks a provider's, and `lib/platforms.ts`
  tells the platform from a provider's kind and URL (the Providers page's checks, moved).
- **Prompt studio picks its model with a pill, as pui's own studio does.** One
  ModelPicker lists every enabled provider's models, grouped by provider, in place of the
  Provider select and the model combobox; an id typed in runs on the chosen provider.
  `CatalogModelPicker` takes `pill` for the pill alone (ModelPicker's inline layout), with
  no label or facts under it, and `size` sets its height, so the studio's header controls
  share one height and the theme's corners.
- **A prompt's page names it once.** A breadcrumb (Prompts / its key) and the actions head
  the page, and the studio's card carries the name. The card ends at the Run button: the
  reply's area appears with the first run (PromptStudio's `idleOutput="hidden"`),
  and the version's facts line (published when, digest, calls) is gone.
- **A table's column heads show where to drag.** pui's short separators between the heads
  mark a resizable column's edge, but on the table frame's gray they all but vanished; they
  now take the stronger line (`styles/pui.css`).
- **A run that failed says Failed.** An agent run the provider or the agent failed shows
  "Failed" in pui's AgentRun (v0.4.9's `failed`), its error in a danger panel, with Run
  again; a cancelled or interrupted run still shows "Stopped" (`features/agents/runs.ts`).
- **A reasoning model's effort can be picked.** ModelPicker's Effort row (Low, Medium,
  High) shows on the models their catalog says reason, in the Playground, Prompt studio's
  test runs and an agent's settings; untouched, the model thinks at its own default and
  nothing is sent. The backend sends it each provider's way (`ModelSpec.effort`: OpenAI's
  `reasoning_effort` or `reasoning.effort`, Claude's adaptive thinking, Nova's reasoning
  effort, Gemini 3's thinking level). `/runs`, `/playground/chat` and agents take
  `reasoning_effort`, `runs.run_prompt` takes `reasoning_effort=`, and a provider's models
  say whether each reasons (`reasoning`). Revision 0011 adds `master_agents.reasoning_effort`:
  run `uv run tasks.py migrate` (or `make migrate`).
- **A reply's Copy and Retry stay at the top when its stats open.** pui's AiChat centred
  them on the meta beside them, so opening a Playground reply's GenerationStats details slid
  them down to the middle; `styles/pui.css` keeps the row's items at its top until pui does.
- **A Playground reply's stats show what each row cost.** A reply says the rates its answer
  was billed at (`rates` in `POST /api/playground/chat`: USD per 1M input, output and cached
  tokens, null when unpriced), and GenerationStats' breakdown shows each row's rate and cost
  under the total the call was billed. A reply's stats line also sits on its Copy and Retry
  buttons' centre line (`styles/pui.css`, until pui's actions row does it).
- **The Playground and an agent's page talk through pui's AiChat.** The Playground's
  conversation is AiChat beside its settings: the model pill sits in its header, images
  upload as they are attached, dropped or pasted, each reply shows its tool calls as chips
  and its latency, tokens and cost under it, Edit and Retry keep versions of a turn, and the
  chat stays in this browser (`playground.v2`; the settings of `playground.v1` carry over,
  its conversation doesn't). A loaded prompt's user message is offered to send. On an
  agent's page each message starts a run of its own (the agent doesn't read the messages
  before it): its reply follows the run, with its tool calls, a call that waits for Approve
  or Deny, a status line while it waits for the worker, then its answer, its tokens and
  cost and a link to the run's page. Stop cancels the run. The New run form is gone.
- **An OpenAI model that takes tools only through the Responses API gets them there.**
  OpenAI's newest models refuse function tools on Chat Completions while they reason ("use
  /v1/responses"), so an agent or a Playground chat with tools on such a model failed with
  a 400 on a provider set to Chat Completions. Such a request is now sent once more through
  the Responses API, and that provider's model stays on it for the rest of the process, as
  a refused `temperature` is left out (`errors.needs_responses`, `runs.RESPONSES_API`).
- **The current menu item wears the hover's fill.** The sidebar's current space and page,
  and Configure's current page in the top navigation, show the same gray fill as a hovered
  item, not a raised white chip with a ring. The `--sidebar-active` and
  `--sidebar-active-shadow` tokens are gone.
- **DataTable columns resize, and a key column can be pinned.** Every table's columns
  resize by dragging a header's edge (Escape puts the width back, a double-click fits it),
  and each table keeps its widths in the browser (`useColumnWidths(scope)`, spread on the
  DataTable; `useLocalTable` includes it). A column with `pinned: true` stays put, with the
  checkboxes before it, while a table too wide for its panel scrolls sideways. Labels stay
  on one line. A row's own action column is `col-action`, 44px and not resizable.
- **Configure's menu items sit a unit apart**, so the current item's ring no longer touches a
  hovered one.
- **Models & pricing's Model column is pinned, and its deletes ask first.** It stays a
  DataTable like every other table, so its columns resize too. The Model column stays put
  while the prices scroll sideways under it. The reasoning chip sits by the model's name,
  and a long id is truncated, with the whole id on hover. A delete, from a row or the
  selection toolbar, opens a confirmation first. The selection toolbar centres on the table
  (`SelectionBar`'s `anchor`), not on the page beside Configure's menu. The page loads the
  whole catalog, so `GET /api/models` now returns up to 5,000 rows.
- **Loading looks like what it loads**, with pui's SkeletonMorph. It replaces the app's one
  gray block: a page shows its header and a panel, a drawer its label and value rows, a
  chart its bars, and Overview's Metric explorer its tabs, value and bars. A table draws
  DataTable's own skeleton rows; Models & pricing used to draw a block. `Skeleton` now takes
  `lines`, or `width` and `height`, and `children` that morph in when `loading` ends.
  `className="h-40"` no longer sizes it. The `.skeleton` styles are gone.
- **Models & pricing can delete models.** A row's checkbox and its own Delete show on
  hover. Shift-click ticks a range, and ticked rows bring up pui's SelectionToolbar to
  delete them all. A deleted model bills no call (its calls are "unpriced"). It stays
  deleted through every sync, and a "Deleted" view restores it with its prices as they were
  (`POST /api/models/delete` and `/api/models/restore`, `GET /api/models?deleted=true`,
  `pricing.delete_prices` and `restore_prices`). This adds a migration: revision 0010 puts
  `deleted_at` on `master_model_prices` (`uv run tasks.py migrate`).
- **Agents can be deleted from their list**, one or many: a row's own Delete shows on
  hover, and ticked rows bring up the SelectionToolbar. A deleted agent can't be brought
  back, so a dialog asks first, the same one the agent's page shows
  (`features/agents/DeleteAgentsDialog.tsx`). `useDeleteAgent(id)` is now
  `useDeleteAgents()`, whose mutation takes the ids.
- **Prompts can be deleted from their list** the same way, after the same kind of dialog,
  which the prompt's page shows too (`features/prompts/DeletePromptsDialog.tsx`). A prompt
  an agent runs on (its instructions) can't be ticked and has no Delete: it goes once the
  agent has. The API refuses it too: `DELETE /api/prompts/{key}` answers 409 naming the
  agents, and the prompts list and a prompt's detail carry `agents`, their names. A table
  row that can't be ticked now shows no box (`styles/pui.css`). `useDeletePrompt(key)` is
  now `useDeletePrompts()`, whose mutation takes the keys.
- **`SelectionBar` replaces `ActionBar`**: pui's SelectionToolbar, floating at the window's
  foot while rows are ticked, centred over the content area beside the sidebar
  (`src/ui/SelectionBar.tsx`). A page of your own that used
  `<ActionBar count onClear>` with Buttons inside passes the same `count` and `onClear`,
  plus `actions={[{ label, icon, onClick, destructive }]}` and a `noun`. The `.action-bar`
  styles are gone.
- **Providers are a table**, like Agents and Prompts: name and kind, endpoint, models, key
  and the last test, with a row menu to edit, test or delete. A click on a row edits it.
  The provider dialog picks its kind in a Select, where each kind has a line about it. Its
  keys and secrets are pui's PasswordField, so they can be shown. Load models sits with the
  model list, and the probe's answer shows under it. Enabled is in the footer. Its fields are
  sm. The app's own field labels (`.label`, as `Field` draws them) now match pui's: 13px at
  weight 550.
- **The Playground is a workbench.** It fills the window once the content area has room
  for both panes, and each pane scrolls on its own: the conversation on the left, opening
  at its latest turn, with its composer always in view, and the settings on the right.
  Narrower, the panes stack. One model picker lists every enabled provider's models,
  grouped by provider, in place of the Provider select. An id typed in runs on the chosen
  provider. `CatalogModelPicker` now takes `providers` and a `{ provider, model }` value;
  an agent's form passes its one provider. Load prompt sits in the page header beside
  Save as prompt. The system message says which prompt version it came from. Settings are
  sm, and tools are switches. The composer is one card that grows with its text. An empty
  conversation offers messages to start from, which turn on the tool they need. The
  conversation's turns, tokens and cost sit in its header.
- **Tables are Clerk-style again, as fstack 0.3.0 drew them.** A table's panel is a gray
  frame that holds its head, the column headers and its foot around an inset card of 60px
  rows (edge cells draw its ring and corners, the last row a soft lift); the pagination
  sits on the frame below the card, the range at one end and the pager at the other
  (`styles/pui.css`, for pui's DataTable in a `Panel`).
- **Configure → Appearance sets pui's theme for the workspace**: the accent (the project's
  own, or pui's iris, blue, jade, amber or rose, each with its dark shade), density
  (compact, default, comfortable), corners (none to full) and scale (90–110%), beside the
  navigation; the defaults are the look so far. The page was Layout (`/configure/layout`
  now leads to `/configure/appearance`). They are workspace settings (`accent`,
  `density`, `radius`, `scale`); `app/look.ts` sets them on `<html>` as data attributes,
  index.html too before the first paint, and `styles/tokens.css` maps them to pui's and the
  app's tokens. The accent in use is `--accent-main`: CSS of your own that read
  `--accent-base` for the accent reads `--accent` instead.
- **Rounder corners: pui's own rounding** (`--pui-rounding: 1` in `styles/tokens.css`,
  what `PuiTheme`'s `radius="medium"` sets), not three quarters of it: at the 95% scale
  controls and nav rows have 7.6px corners, menus 11.4px, panels and cards 13.3px, and
  dialogs and drawers 17.1px.
- **pui's compact density at a 95% scale, for the whole dashboard.** `--pui-scale: 0.95`
  joins `--pui-row-adjust` in `styles/tokens.css` (what `PuiTheme`'s `density="compact"`
  and `scale={0.95}` set), and the app's text sizes and Tailwind's `--spacing` multiply by
  it, so the 13px body is 12.35px and controls are 24 / 26.6 / 34.2 / 41.8px. A size of
  your own in px or rem doesn't follow: use the tokens.
- **The account menu is pui's UserMenu** (`pui/user-menu`), behind an "AK" avatar in the
  header or at the foot of the sidebar's rail (it opens upward there, and as a sheet on a
  phone): the access key as the identity, sounds, the API reference outside production,
  a Light / Dark / System switch, and Sign out with its progress. System is the new third
  choice: nothing stored, the theme follows the system's as it changes (`lib/theme.ts`:
  `useTheme` now gives the preference and a setter, not a toggle).
- **Only toasts make a sound.** Buttons, tabs, the layout cards and the Configure list no
  longer tap or tick, and sign-in, a Playground reply and a finished speech are silent; a
  success, error or info toast (`lib/notify.ts`) still sounds, info now with cuelume's
  `ready`. Turning sound on no longer plays a cue of its own. `cues` is gone from
  `lib/sound.ts`, so a project that spread `{...cues.press}` (or another) on its own
  controls drops it; `play` stays for `notify`.
- **Toasts follow the system's light or dark scheme**, not the dashboard's theme: a light
  toast on a light system, a dark one on a dark system. The `--background`, `--foreground`
  and `--muted-foreground` variables notch-toast reads moved from `:root` to `.nt-root` in
  `styles/tokens.css`.
- **Models and prices come only from the six providers the dashboard connects**: the
  models.dev catalogs `openai`, `anthropic`, `google`, `amazon-bedrock`, `azure`
  (Microsoft Foundry) and `cloudflare-workers-ai` (`CATALOGS` in `app/llm/backends.py`).
  A price sync loads all six and nothing else. A provider's Pricing catalog is a choice of
  them, not a typed models.dev id, and the API refuses any other `catalog_id` on a
  provider or a manual price (422). A model id that several catalogs list is billed at its
  vendor's price first (`openai` before `azure`). Revision 0009 sets a provider priced
  from another catalog back to its kind's own and deletes the models.dev prices of other
  catalogs. Manual prices stay. After `fstack update`, run `uv run tasks.py seed` (or
  `prices`) to load the `azure` catalog.

## 0.9.0 — 2026-12-06

### fstack

- **`fstack template add` is gone.** It turned a repo in any stack into a new template.
  fstack now has one template, the default one, and new capabilities become features of
  it instead of templates of their own.

### Template (default)

- **Agents, Audio and Playground keep their own query hooks and types.** They moved from
  `frontend/src/lib/hooks.ts`, `lib/query.ts` and `lib/types.ts` to
  `frontend/src/features/<name>/hooks.ts` and `types.ts`. What core pages or more than one
  feature use stays in `lib/`. Code of your own that imports a moved hook or type now
  imports it from the feature's folder.

## 0.8.0 — 2026-12-06

### fstack

- **The assess template is gone.** `fstack new -t assess` is no longer a choice, and
  `fstack update` can't rebuild a project made from it. Such a project can
  stay on 0.7.0 (`uv tool install git+https://github.com/ajipurn/fstack@v0.7.0`).
  Overlays (`extends`) stay supported for your own templates.
- **The TypeScript and Rust templates are gone.** fstack's only backend is now Python
  with FastAPI, in the default template. `fstack new -t typescript` and `-t rust` are no
  longer choices, and `fstack update` can't rebuild a project made from either one. Such
  a project can stay on 0.7.0, like an assess project. `fstack doctor` no longer looks
  for `cargo`.

### Template (default)

The default template is growing toward a model platform: a chat Playground, Agents and
Audio (transcription, speech, a recordings library).

- **Usage counts more than tokens.** `trans_llm_calls` records what each request did
  (`capability`: text, transcribe, speech), seconds of audio heard, characters spoken,
  and how many of its tokens were audio or images (`usage_detail`).
  `Usage` and `pricing.cost_usd` take them: a unit the model's rates lack leaves the call
  unpriced. Usage narrows to a capability, its table's Tokens column is now Usage, and a
  call's drawer shows the units and the rates they were priced at.
- **Audio and image-input prices.** The price sync also reads models.dev's per-provider
  catalog (`APP_MODELS_DEV_V2_URL`, best effort) for prices per minute and per 1M
  characters, and audio and image tokens' own rates (`master_model_prices.unit_rates`);
  models only it lists (whisper-1, tts-1) get rows of their own. `PUT
  /api/models/manual` takes `units`, and token rates are optional when it has them.
- **Providers list their media models.** Load models also keeps which listed models can
  transcribe or speak (`master_providers.media_models`; OpenAI-style catalogs
  and Gemini), and a provider says which of those it can do (`media_support`). Gemini's
  text list no longer includes its `-tts` and `-image` models.
- **Stored files.** `trans_stored_files` and `app/core/storage.py` keep uploads and what
  models make on disk (`APP_DATA_DIR`, default `backend/.data/files`) or in S3
  (`APP_S3_BUCKET`…). `POST /api/uploads/attachments` takes an image as a raw body,
  streamed to disk and capped at `APP_IMAGE_MAX_MB`; `GET /api/files/{id}` serves a file
  back, with Range. A file is kept only if its bytes are a known image or audio type.
- **Playground replaces Run.** A conversation with any provider's model: a system
  message (or a published prompt to start from), `{{placeholders}}` with a field each,
  images (attach, drop or paste; `POST /api/uploads/attachments`), read-only tools, and the
  model's settings. **Save as prompt** keeps the system message and the first user
  message as a new prompt; Prompts → **Open in Playground** starts from one. Every request
  is in Usage under the prompt version it started from, else `:playground`.
  `POST /api/playground/chat` takes the whole conversation each turn.
  - `/run` and `/run?prompt=` now open the Playground. `features/run/RunPage.tsx` is gone:
    if your project changed it, `fstack update` keeps your file (`! kept`); put its route
    back in `app/router.tsx` (on a path of its own) and its tab in `AppShell.tsx` if you
    want both. `useRun()` and `POST /api/runs` stay as they were.
  - Tools a model may call live in `app/services/tools.py` (`current_time` and
    `usage_summary` ship), or a `tools_<m>.py` module. `client.chat` sends a conversation
    with images and tool calls in each provider's format and returns the calls unrun;
    `runs.call_with_retries` gives any request a run's throttle, retries and Usage row.
  - The kit has `Dropzone` and `FileButton` for files.
- **Audio.** A recordings library: upload audio or video files (or record from the
  microphone), kept as mono FLAC with a waveform (`trans_recordings`), played with seeking.
  **Transcribe** runs an `audio.transcribe` job on an OpenAI-style or Gemini model; whisper
  models give word times, so a word seeks the player. A recording over about 24 MB or 10
  minutes is cut at quiet moments and sent in parts, and a requeued job skips the parts
  it finished (`trans_transcripts`, **Resume**). **Speech** speaks text in a voice and
  keeps the result as a recording. Uploads are capped at `APP_AUDIO_MAX_MB` (500) and
  `APP_AUDIO_MAX_MINUTES` (240); only audio and video types FFmpeg can't misread are
  decoded.
- **Agents.** An agent is instructions (a published `agent-<name>` prompt), a provider's
  model, the tools it may call and a number of turns. Each input is a run, with images if
  you like, advanced by `agent.run` jobs in the worker. A run journals every model turn,
  tool call and approval once (`trans_agent_steps`), so a run that starts again replays
  them instead of asking the model twice. A tool that changes something (`save_note`
  ships) waits for **Approve** or **Reject**, and an interrupted run has **Resume**.
  Requests carry their run (`trans_llm_calls.run_id`).
- Projects must act: `uv run tasks.py setup` (new dependencies `av` and `numpy`), then
  `uv run tasks.py migrate` (revisions 0006, 0007 and 0008), then `uv run tasks.py
  prices` for the new prices. In Docker, mount a volume at `/data` for the API and the
  worker (the image now sets `APP_DATA_DIR=/data`), or set `APP_S3_BUCKET`; the frontend's
  nginx streams `/api/uploads/` with a 2 GB body limit.

## 0.7.0 — 2026-12-05

### fstack

- **`fstack update` no longer reads through a tracked symlink to a file git doesn't track.**
  A tracked link that leads outside the project, into `.git`, or to an untracked or ignored
  file such as `backend/.env` stops the update before anything is read, so a template
  rename can't copy that file's contents into a new project file.
- **`fstack update` refuses a path that goes through a symlink it can't resolve**, such as
  a loop. On older Python 3.12 releases, whose `os.path.realpath` stops at a loop, such a
  path could pass the check that keeps writes inside the project.
- **Templates can extend another.** A template whose `fstack-template.toml` says
  `extends = "default"` is an overlay that holds only what it adds:
  - `fstack new -t <overlay>` renders the base, then the overlay's files.
  - `fstack-append/<path>` files are appended to the base's `<path>` after one blank line.
    An empty `<path>` becomes the fragment alone.
  - `[deps] python` adds requirements just before the closing `]` of `dependencies` in the
    base's `backend/pyproject.toml`, skipping packages the base already lists. A
    `# ^ from the <overlay> template.` line follows them, so the base's dependency changes,
    the overlay's and a project's own `uv add` merge without conflicts.
  - An overlay asks what its base asks, and runs and prints the base's `install`, `next` and
    `update`, then its own. `fstack update` still prints `setup` after dependency changes
    when the base declares no `update` hints.
  - `fstack update` brings changes from both templates. Later updates rebuild the old base
    from both, as their manifests were at that revision.
  - `fstack doctor` shows what an overlay extends, and uncommitted changes in its base.
  - `fstack template add` from an overlay's project writes a standalone template.

  Templates without `extends` render exactly as before: nothing to do in existing projects.
- **`fstack new` never makes `root` MySQL's root password.** Without `DB_ROOT_PASSWORD` it
  asks, and Enter (or no terminal to ask on, as in a script) generates a random one into
  `backend/.env`, which `db-up` then starts the project's MySQL with. For a MySQL that
  already runs, export `DB_ROOT_PASSWORD` before `fstack new`.
- **`fstack new --force` refuses a `backend/.env` symlink that leads outside the folder**,
  before writing anything, and only ever creates `.env` as a new file (0600), never
  through a link.
- **A title with terminal control characters is refused** (C0 and C1 controls, DEL, bidi
  overrides and isolates, line separators), whether it comes from `.fstack.json`, the
  files `fstack update` and `fstack template add` read a title from, a README heading,
  `--title` or `--source-title`. Everything fstack prints from a project or a source repo
  shows such characters as escapes (`\x1b`), so a repo can't rewrite or hide what you
  review. Emoji joiners and right-to-left direction marks stay allowed.

### Template (default)

- **The UI kit is built on React Aria Components** (`react-aria-components`) instead of
  Base UI and vaul: Button, Select, ModelPicker (virtualized), Switch, Segmented, Menu,
  Tooltip, Dialog, ConfirmDialog and Drawer keep their APIs, plus new `SearchField`,
  `Disclosure`, `PlainButton`, `Radio`/`RadioGroup` and `Focusable`. Projects must act:
  - `Button` takes `onPress` and `isDisabled` instead of `onClick` and `disabled`.
  - A `Menu` trigger must be a ui `Button` or `PlainButton`; a `Tooltip` child a ui
    `Button` or an element wrapped in `Focusable`. `TooltipProvider` is gone.
  - `Field` drops `htmlFor`: it labels the Input, Textarea, Select or ModelPicker inside.
  - Kit CSS selects react-aria data attributes (`data-hovered`, `data-pressed`,
    `data-focus-visible`, `data-selected`, `data-entering`, `data-exiting`).
  - The Drawer no longer drags to dismiss (Escape, a click outside or × close it).
- **Controls follow one size scale** (`--control-h-xs/sm/-/lg` = 24/28/32/36 px with their
  text and icon sizes): panel heads fit an sm control without growing, so panels side by
  side stay aligned; Segmented and Select match the buttons beside them; menu and subnav
  rows are 32 px; sidebar icons line up with the logo and avatar; `text-[11px]` is now
  `text-2xs`. AGENTS.md lists which size goes where.
- **Tables are named for what they hold** instead of `fstack_`: `master_` for data people
  maintain (`master_providers`, `master_prompts`, `master_prompt_versions`,
  `master_model_prices`), `trans_` for records the app produces (`trans_llm_calls`,
  `trans_jobs`) and `sys_` for the framework's own machinery (`sys_sessions`,
  `sys_login_attempts`, `sys_settings`, `sys_audit_events`, `sys_worker_heartbeats`).
  Alembic keeps its revision in `sys_alembic_version`. Migrations and autogenerate only
  touch the tables in `app/db/tables.py`, by exact name, so a shared database's other
  tables are still left alone, but one with the same name would collide (give each fstack
  project its own database). AGENTS.md has the rule for new tables. Projects must act:
  - Back the database up, stop the API and worker, then run `uv run tasks.py migrate`. It
    moves the revision out of `fstack_alembic_version`, and revision `0004` renames the
    tables and their CHECK and foreign keys, keeping every row. MySQL copies the tables
    whose CHECKs it re-adds (`trans_llm_calls` among them), so a large usage log takes a
    while. There is no way back to 0.6.0 short of the backup.
  - With revisions of your own, `fstack update` leaves two Alembic heads: run
    `uv run python -m app.cli.merge_heads` in `backend/` (`fstack update` prints it). It
    orders the merge so a new database runs your revisions before `0004`, as your existing
    ones did.
  - Raw SQL of your own that names fstack's tables needs the new names. Your own
    `fstack_*` tables keep their names and keep working.
- **The API refuses request bodies over 1 MiB** with a 413, before reading them: by
  `Content-Length`, or by counting a streamed body as it arrives. An unauthenticated client
  can no longer make the single API process read and parse up to 20 MB of JSON. A run's
  `variables` or a job's `payload` that makes a body over 1 MiB is refused too.
- **Sign-in takes a body of at most 16 KiB, and a 422 lists at most 20 issues**, so a login
  padded with thousands of unknown fields can't make the API build and send a validation
  error for each one.
- **Runs check their output, retry cut-off answers and share a per-model throttle.**
  - `run_prompt(..., validate_output=fn)` checks parsed JSON beyond its schema: raise
    `OutputInvalid` naming the items at fault (`app.llm.output.check_ids` / `check_quotes`
    cover exact id coverage and verbatim quotes) and the one correction round-trip tells the
    model which.
  - `output="<key>"` parses a replacement prompt with that key's schema. An optional
    `FAMILIES = {prefix: Model}` in `app/llm/outputs.py` gives every key with that prefix
    one schema (its own `OUTPUTS` entry wins, then the longest prefix); `outputs.py` itself
    only gains docstring lines, so a project's own `OUTPUTS` merges cleanly.
  - `Completion.finish_reason` comes from every backend (OpenAI chat and compatible servers,
    Responses, Anthropic, Bedrock, Gemini), also when a project shares one SDK client
    between calls. A cut-off answer (judged by its finish reason), a filtered one or an
    empty one is recorded as an error and never returned. An empty one is asked once more; a
    cut-off one too, at `truncation_max_tokens` (twice `max_tokens` by default, at most the
    models.dev output limit). Neither retry spends the correction. With `max_tokens` unset
    or already at the model's limit, a cut-off answer fails at once unless a larger
    `truncation_max_tokens` is set.
  - JSON is read from the first complete object, so a stray `]`/`}` after it no longer
    fails, and a reply nested too deep is corrected instead of crashing the run.
  - A model that refuses `temperature` is asked again without it, and that is remembered for
    the process.
  - An endpoint that was never reached is retried (5/10/20 s…); OpenAI's
    `insufficient_quota` 429 no longer is.
  - Requests to one provider model share an AIMD throttle (`app/llm/throttle.py`) that
    halves on a 429. `retries` still bounds every retry; rate limits wait 5/10/20/40/60 s or
    the provider's Retry-After (at most 120 s), and a run's waits add up to 180 s at most
    (`runs.MAX_WAIT_SECONDS`).
  - Projects must act:
    - A process now sends at most 32 requests at once to one provider model: raise
      `APP_LLM_MAX_IN_FLIGHT` if a project runs more in parallel.
    - Tests that zero `runs.BACKOFF_SECONDS` to skip waits also zero
      `runs.RATE_LIMIT_BACKOFF_SECONDS` (and `runs.UNREACHABLE_BACKOFF_SECONDS` for
      connection errors), or they sleep about 5 s per retried 429.
    - A cut-off, filtered or empty answer now raises (422 cut off, 502 empty or filtered)
      where its text used to be returned: raise `max_tokens` (or set
      `truncation_max_tokens`) where partial text was used.
    - Code that read `runs.OUTPUTS` uses `runs.output_for(key)` (or
      `app.llm.outputs.OUTPUTS`).
- **Jobs report progress, run again as themselves and take a priority.** A handler calls
  `ctx.progress(done, total, "message")`. The worker stores it on the job, at most once a
  second, and the jobs API returns it. **Overview** lists recent jobs with their progress,
  **Cancel** and **Run again**. `jobs.requeue` (`POST /api/jobs/{id}/requeue`) puts a
  failed, interrupted or cancelled job back in the queue under the same id, so its calls and
  rows stay with it and resumable work can carry on; `attempts` keeps counting. A job
  cancelled while it runs is `stopping` until that run has returned, and requeue answers 409
  meanwhile, so two runs of one job never overlap. Check `ctx.lost()` between a handler's
  steps. `jobs.enqueue(…, priority=5)` and `POST /api/jobs` accept a priority from -100 to
  100; higher runs first, then the oldest. `jobs.retry` keeps the priority.
- **A job's outcome is one write guarded by its lease.** `jobs.finish` records `succeeded`,
  `failed` or `cancelled` along with the last progress. A handler that raises `Cancelled`
  (`app.core.exceptions`) ends its job as cancelled. A handler that writes its own rows can
  call `ctx.finish(db, result)` inside that transaction, so a job cancelled meanwhile saves
  none of them.
- **Usage per job and per provider.** `calls.by_job(db, job_ids)` (also
  `GET /api/usage/jobs?id=…`) gives each job's calls, errors, retried attempts, tokens and
  cost; the cost is null once any of the job's calls is unpriced. The usage summary and
  calls endpoints take `?provider=<id>`, and the **Usage** page has a provider filter.
  `calls.delete_ids(db, ids)` deletes exactly the calls a project's own runs made. A run's
  failed attempts are marked `retry_succeeded` when a later attempt works.
- Revision 0005 adds `trans_jobs.priority`, `trans_jobs.progress`, the `ix_jobs_claim`
  index, `trans_llm_calls.retry_succeeded` and an index on `trans_llm_calls.job_id`: run
  `uv run tasks.py migrate`. MySQL builds the index in place, but it takes a while on a
  large ledger. If the project has revisions of its own, join the heads first with
  `uv run python -m app.cli.merge_heads`. If the project already added its own `priority` or
  `progress` column to `trans_jobs`, or its own `retry_succeeded` column to
  `trans_llm_calls`, with another shape, 0005 stops and names it: rename or drop it first.
  Calls recorded before 0005 show `retry_succeeded` 0.
- Backend tests also run on MySQL when `TEST_DATABASE_URL` points at a MySQL server, each in
  a scratch database dropped afterwards. The project's `check.yml` now sets it for its MySQL
  service: projects that changed `check.yml` should add
  `TEST_DATABASE_URL: mysql://root:ci-root@127.0.0.1:3306/` to its `env:`.
- **The UI kit gets list and form pieces**, on React Aria Components:
  - `Table`: columns that sort in the browser or on the server; a checkbox column whose
    ticks stay across pages; shift-click (on a box, or on a row once a click there ticks)
    and Shift+↑/↓ for ranges; a sticky header; skeleton rows; just the empty state when
    there are no rows; rows that open with a click or Enter.
  - `Checkbox`, `Tabs` and `Progress`.
  - `Pagination`: moves a page left past the end back to the last page, and keeps the first
    row in view when the page size changes, here or in another tab.
  - `ActionBar` and `SaveBar`: when they hide, focus goes back to where it came from.

  `src/lib` adds `sortRows`, `rangeSelect`, `neighbours`, `pageSize` (`usePageSize`, kept
  per browser) and `download` (`downloadFile`, `saveBlob`, `filenameFrom`). `lib/api.ts`
  adds `getFile`, and `api()`'s request code is left as it was. AGENTS.md lists the kit and
  how list pages use it. The TypeScript and Rust templates don't have these pieces yet.
  Nothing to do unless:
  - your project already has a file with one of these names: `src/ui/` `Table.tsx`,
    `Checkbox.tsx`, `Pagination.tsx`, `ActionBar.tsx`, `Tabs.tsx`, `Progress.tsx`,
    `SaveBar.tsx`, `useHideInert.ts`, `kit.test.tsx`, `Table.test.tsx`,
    `Pagination.test.tsx`, or `src/lib/` `sortRows.ts`, `rangeSelect.ts`, `neighbours.ts`,
    `pageSize.ts`, `download.ts`, and their tests. Each gives an add/add conflict on
    `fstack update`. If you keep your own `Checkbox`, `Tabs`, `Progress`, `SaveBar` or
    `ActionBar`, drop that component's block from `src/ui/kit.test.tsx`.
  - you edited `styles/kit.css` or the subnav rules in `styles/layout.css`: expect conflicts
    there.
- **The calls table on Overview and Usage is a `Table`**: its rows can be reached and opened
  from the keyboard. The trade-off is that their text can no longer be drag-selected; the
  drawer still shows every value. `features/usage/CallsTable.tsx` is rewritten, so a project
  that customised it gets one conflict and should re-apply its changes on top of the new
  version: keeping the old file leaves an unused `Table` import and an unused `COMPACT`
  constant that fail `tsc`. React Aria's Table now ships in the first chunk (about 29 KB
  gzip more), so `vite.config.ts` raises `chunkSizeWarningLimit` to 1200.
- **Features can plug in as modules instead of editing the registries**
  (`backend/app/core/discover.py`). A default project has none, so nothing changes until
  you add one:
  - `backend/app/api/routes/<m>.py` with a `router` is mounted by `create_app()` after the
    routes `app/api/router.py` registers, in name order (`app/api/modules.py`).
    `app/api/router.py` itself is unchanged. A router that is already served (registered
    there, or included by a router that is) is never mounted again, and neither is a router
    that another module's router includes. `_name.py` modules are never picked up.
  - A routes module can set `MAX_BODY_BYTES` to take larger bodies under its router's
    prefix, for a file import say. Everywhere else the limit stays 1 MiB.
  - `backend/app/db/tables_<m>.py` defines tables on `tables.metadata`. They use plain
    `master_`/`trans_`/`sys_` names with no module infix. AGENTS.md has the lines a module's
    first revision starts with, so it stops before creating anything when one of its names
    is already taken.
  - `backend/app/workers/handlers_<m>.py` adds `HANDLERS` (and `CHECKS`), merged by the new
    `handlers.registered()`, which the jobs service and the worker read.
  - `backend/app/llm/outputs_<m>.py` adds `OUTPUTS`, read with `outputs.OUTPUTS` through
    the new `app.llm.output.registered()` by runs and the prompts service. `outputs.py`
    itself only gains docstring lines.
  - `frontend/src/features/<m>/module.ts` default-exports
    `{ routes, tabs, configure } satisfies Module` (`src/app/modules.ts`). Its tabs go just
    before the first Settings tab, and your other tabs keep their order. The new
    `src/app/router.test.ts` fails when two pages share a path.
  - The API and the worker load every module as they start. A job kind or output key
    defined twice stops them there, and so does a module without its `HANDLERS` or
    `OUTPUTS`, or one that reads its own registry while it is being imported.

  **Act if:**
  - A module in `app/api/routes` has a `router` that nothing registers or includes. It is
    now served at its own prefix: rename it to `_name.py` if it should stay unmounted, or
    make sure its routes take `Actor`. `test_security` now fails on such a route that
    answers without the access key.
  - You have files named `app/db/tables_*.py`, `app/workers/handlers_*.py` or
    `app/llm/outputs_*.py` that are not modules. They are now imported, and the last two
    must define `HANDLERS` or `OUTPUTS`: rename them.
  - Your code imports `HANDLERS`/`CHECKS` from `app.workers.handlers` or `OUTPUTS` from
    `app.llm.outputs` to look up a kind or a prompt. Read `handlers.registered()` or
    `app.llm.output.registered()` instead, so modules' entries are found.
  - You edited the imports or `create_app()` in `app/main.py`, or added code below `CHECKS`
    in `app/workers/handlers.py`. Expect small conflicts there on update: keep your lines
    and the new ones.
- **`api.ts` sends a `Blob` body as it is**, typed by the Blob (`application/octet-stream`
  when it has no type), and adds `upload(path, file)`. An upload counts against the API's
  1 MiB body limit unless its routes module sets `MAX_BODY_BYTES`.
- **A test checks that every API route needs the access key.** Every route must answer 401
  without the key, except health, sign-in and sign-out, and a route of another kind, such
  as a websocket, fails the test. If you meant a route of your own to be open, add it to
  the test's expected answers. Once a websocket or mount has its own access test, add it
  to the test's `skip` set.
- **Bedrock answers that carry encrypted reasoning come through**: OpenAI's models on Bedrock
  (gpt-oss, GPT-6 luna) send their reasoning as `redactedContent`, which llmfy 0.11 read as
  `reasoningText` and failed with `KeyError: 'reasoningText'` on an answer already billed.
  `app/llm/backends.py` drops reasoning blocks without readable text before llmfy parses
  the reply.
- **Private-network clients can no longer choose the address the login throttle counts.**
  The frontend's nginx sets `X-Forwarded-For` to the address it sees instead of appending
  to the client's, and the API image trusts the header only from Docker bridge networks
  (`172.16.0.0/12`, `192.168.0.0/16`) instead of every private range and localhost.
  Behind another proxy, set `FORWARDED_ALLOW_IPS` to its address or subnet, and never
  publish port 8000.
- **`/api/health` tells only a signed-in caller about the deployment.** Without a valid
  session or the access key it answers `{"status": "ok"}` alone, after the same database
  check, so a down database still fails the probe; wrong or expired credentials count as
  none, never a 401. The dashboard and bearer-key callers get the full answer as before.
  Scripts that read the queue or the environment from it must send the key.
- **models.dev prices are checked before they are stored or billed.** A context tier is
  kept only with a whole-number size and the rates that are finite numbers from 0 to 100,000
  USD per 1M tokens (as for a manual price); anything else from models.dev is dropped, and a
  stored rate outside that range counts as unknown. A cost that would overflow is recorded
  as unpriced (NULL) instead of failing the call after it was billed.
- **The development fallback encryption key is created private.** `backend/.data/` is made
  0700 and `encryption.key` is created 0600 in one step (no moment where others can read
  it), and when the API and the worker start at once, the second reads the first's key
  instead of writing its own.
- **The development MySQL never gets a well-known root password.** `compose.yaml` requires
  `DB_ROOT_PASSWORD` (no `root` default; the healthcheck no longer carries a password), and
  `db-up` and `db-down` take it from `DB_ROOT_PASSWORD` or else from `APP_DATABASE_URL` in
  `backend/.env`, and stop without one. `backend/.env.example` leaves root's password empty:
  a project set up by hand puts it after `root:`. A Compose volume created earlier keeps
  `root` as the password (MySQL reads it only once): change it with `ALTER USER`, or
  recreate the volume with `docker compose down -v` (its data is lost).
- **The dashboard fits a phone and keeps the console clean.** Grids that set their columns
  only from a breakpoint up (the prompt page, Configure, Run, Usage, Providers, Layout, a
  vertical `Tabs`) get `grid-cols-1` below it, so a long prompt no longer widens the page
  past a 375 px screen, and the Usage header's actions wrap. The prompt comparison's
  version `Select` has an `aria-label`, and the router a `HydrateFallback` component
  instead of `hydrateFallbackElement: null`, which React Router took for none and warned
  about on every fresh load.
- **Searching the model list narrows it.** `ModelPicker` handed its models to React Aria's
  `ComboBox` as `items`, which the ComboBox treats as filtered by the caller, so typing
  "luna" still listed every model; it passes them as `defaultItems` now.
- **The worker's status sits in the sidebar like a nav item.** With the sidebar layout it was
  a bordered 28 px circle squeezed beside the account card; it's now a row above the account
  (dot where the nav icons are, "Worker", and online or offline), and the dot's pulse is a
  smaller halo in the header's pill too.

### Template (assess)

- **A new template: report narratives from ratings.** `fstack new my-app -t assess` makes
  the default template's app plus a `narratives` module:
  - Imports from workbooks (at most 5 MB each, checked row by row before anything is
    written): a competency library per level (competencies, key actions with their activity
    phrases, and each competency's numbered strengths, development and advice items),
    rating levels, a participant roster, and each participant's competency ratings and key
    action marks (`+`, `/`, `-`). Ratings match participants by email, else by ref; the
    report lists the rows that matched nobody, and an import can be taken back.
  - A plan per participant without a model call: which competencies each section writes
    about and why (versioned rules), what is missing, and the exact model input of each
    paragraph.
  - Runs in the worker (job `narrative.generate`), one model call per paragraph with a
    pinned provider, model and published prompt versions: strengths, development areas,
    advice, a summary per competency and an executive summary, in English or Indonesian.
    Each answer is checked (only the library items offered, every key action covered, no
    framework codes or numbers, no forbidden terms) and corrected once, or the participant
    fails and can be retried. The model never sees the participant's name or id.
  - Review: edit a paragraph or restore the generated one, approve one narrative per
    participant, and see which ones went stale since; export the approved or latest as
    XLSX or JSON.
  - Dashboard: **Participants** (imports, coverage, runs, a participant's narrative) and
    Configure → Narrative library and Rating levels.
  - `uv run --directory backend python -m app.cli.narrative_example` loads a neutral
    example framework and six fictitious participants. `docs/narratives.md` in the project
    is the spec of the rules.

  It's an overlay on the default template (`extends = "default"`): it holds only what it
  adds, so `fstack update` brings the default template's changes into its projects as well
  as its own. It adds `openpyxl` and `xlsxwriter` to the backend, the five `narrative_*`
  prompts and Alembic revisions from `1001` on, above the default template's. Start a
  project from it with `fstack new -t assess`: switching an existing project's template by
  editing `.fstack.json` isn't supported.
- **Ratings computed from several instruments (`integration`).** Instead of importing final
  ratings, a project can compute them:
  - Configure → **Instruments**: each gives a key action (or a competency, for all its key
    actions) a colour, a level with its colour bands, or a score from −1 to 1, and is
    required or optional.
  - Configure → **Weights**, per level: a default set and custom sets per competency and per
    key action, each kept at 100% by its sliders, with the colour value and the neutral
    band.
  - Configure → **Rating lookup**: the rating for a competency's red, yellow and green key
    actions, which can be filled from a rule.
  - Instrument results come from a workbook with a sheet per instrument: a value, or why
    there is none (`not rated`, `not assessed`, `flagged`), with an optional note. They
    match participants by email, else by ref, and an import can be taken back.
  - Rule `integration@1` scores each key action as the weighted mean of its instruments'
    points and colours it with the neutral band. A missing required result keeps it
    pending; a missing optional one is left out (provisional). It runs again whenever an
    input or a parameter changes, and stores the digest of the parameters it used.
  - With the rating source set to integration, the results become the ratings and marks the
    narratives read: ratings workbooks are refused, a pending participant is skipped with
    what it waits for, and a narrative goes stale when its marks, scores or ratings change.
  - Each participant's page has a **Ratings** tab with every instrument's share of each key
    action; the results export as XLSX.
  - `uv run --directory backend python -m app.cli.integration_example` loads neutral
    example instruments, weights and results. `docs/integration.md` is the spec. Revision
    `1002` adds the tables.

### Template (typescript)

- **The UI kit is built on React Aria Components** instead of Base UI and vaul, with the
  default template's size scale and the same changes for project code
  (`onPress`/`isDisabled`, react-aria triggers for menus and tooltips, `Field` without
  `htmlFor`, no drag on the Drawer). The default template's newer pieces (`Table`,
  `Pagination`, `Checkbox`, `ActionBar`, `Tabs`, `Progress` and `SaveBar`) aren't in it yet.
- **Tables are named for what they hold** instead of `fstack_ts_`, as in the default
  template: `master_providers`, `master_prompts`, `master_prompt_versions`,
  `master_model_prices`, `trans_llm_calls`, `trans_jobs`, `sys_sessions`,
  `sys_login_attempts`, `sys_settings`, `sys_audit_events` and `sys_worker_heartbeats`, with
  their keys and foreign key prefixed the same way. The migration history is
  `sys_migrations` instead of `fstack_ts_migrations`. `bun run db:migrate` now runs every
  journal entry it hasn't recorded, in journal order (drizzle's migrator skipped one older
  than the last it applied), and refuses a new database that already has a table its
  migrations would make. `drizzle.config.ts` filters on the exact names `schema.ts`
  exports, so a shared database's other tables are still left alone, but one with the same
  name would collide (give each fstack project its own database). Projects must act:
  - Back the database up, stop the API and worker, then run `make migrate`.
    `0002_table_names` renames the tables, their keys and the history in one go and keeps
    every row. It runs as a stored procedure, so the user that migrates needs CREATE
    ROUTINE and ALTER ROUTINE (root has both), and a MySQL-compatible server without stored
    procedures can't run it. There is no way back to 0.6.0 short of the backup.
  - With migrations of your own, `fstack update` leaves conflicts in
    `backend/drizzle/meta/_journal.json` and `meta/0002_snapshot.json`: run
    `bun run db:merge` (`fstack update` prints it). It keeps your entries and snapshots and
    puts the template's after them; then `make migrate`.
  - Raw SQL of your own that names fstack's tables needs the new names. Your own
    `fstack_ts_*` tables keep their names and keep working.
- **The right access key always signs in.** Sign-in compares the key before it looks at
  the failure count, so other people's wrong keys can no longer lock everyone out of the
  dashboard. Past 10 wrong keys in 15 minutes a wrong key still gets 429; the key itself
  (256 random bits from `fstack new`) is what stops guessing.
- **`/api/health` tells only a signed-in caller about the deployment.** Without a valid
  session or the access key it answers `{"status": "ok"}` alone, after the same database
  check, so a down database still fails the probe; wrong or expired credentials count as
  none, never a 401. The dashboard and bearer-key callers get the full answer as before.
  Scripts that read the queue or the environment from it must send the key.
- **models.dev prices are checked before they are stored or billed**, as in the default
  template: a context tier is kept only with a whole-number size and the rates that are
  finite numbers from 0 to 100,000 USD per 1M tokens (as for a manual price); anything else
  from models.dev is dropped, and a stored rate outside that range counts as unknown. A cost
  that would overflow is recorded as unpriced (NULL) instead of failing the call after it
  was billed.
- **The development fallback encryption key is created private.** Its folder is made 0700
  and the key file is created 0600 in one step (no moment where others can read it), and
  when the API and the worker start at once, the second reads the first's key instead of
  writing its own.
- **The development MySQL never gets a well-known root password.** `compose.yaml` requires
  `DB_ROOT_PASSWORD` (no `root` default; the healthcheck no longer carries a password), and
  `db-up` and `db-down` take it from `DB_ROOT_PASSWORD` or else from `APP_DATABASE_URL` in
  `backend/.env`, and stop without one. `backend/.env.example` leaves root's password empty:
  a project set up by hand puts it after `root:`. A Compose volume created earlier keeps
  `root` as the password (MySQL reads it only once): change it with `ALTER USER`, or
  recreate the volume with `docker compose down -v` (its data is lost).
- **The dashboard fits a phone and keeps the console clean**, as in the default template:
  grids that set their columns only from a breakpoint up get `grid-cols-1` below it, so a
  long prompt no longer widens the page past a 375 px screen; the prompt comparison's
  version `Select` has an `aria-label`; the router has a `HydrateFallback` component
  instead of `hydrateFallbackElement: null`, which React Router warned about.
- **Searching the model list narrows it**, and **the worker's status sits in the sidebar
  like a nav item**, as in the default template.

### Template (rust)

- **The dashboard is React instead of SvelteKit**, with the same UI kit, styles and shell as
  the default template: navigation on top or in a sidebar, an account menu with light and
  dark mode and sounds, toasts, and the worker status in the header. Agent lists runs and
  takes a question, a run's page shows its steps and asks for approval, and Usage gains a
  7/30/90-day range, a per-model breakdown and a status filter. `fstack update` removes
  the Svelte files a project left as they were, keeps the ones it changed (move that code
  into `frontend/src/features`), and adds the React ones; run `bun install`. The production
  build is now `frontend/dist/` instead of `frontend/build/`.
- **Configure → Layout**: a new `sys_settings` table
  (`backend/migrations/20261204175919_settings.sql`, apply it with `make migrate`) and
  `GET`/`PUT /api/settings` store the navigation layout for everyone who signs in.
- **The API reports more for the dashboard**: `/api/health` includes `environment`;
  `/api/usage/summary` takes `?days=` (1–365, default 30), scopes its totals to that range,
  lists every day of it (empty days too) and adds `by_model`; `/api/usage/calls` takes
  `?status=ok|error`.
- **Tables are named for what they hold** instead of `fstack_rs_`: `sys_sessions`,
  `sys_login_attempts`, `sys_settings`, `trans_agent_runs`, `trans_agent_steps`,
  `trans_llm_calls` and `trans_notes`, and their keys and foreign key take the same
  prefixes. sqlx records applied migrations in `sys_migrations` instead of
  `_sqlx_migrations`, and the template's new migrations use timestamp versions so they
  can't collide with a project's own `0002_…`. Projects must act: back the database up,
  stop the API, then run `make migrate`. `20261204191036_table_names.sql` renames the
  tables and keeps every row, and the history moves to `sys_migrations` (another app's
  `_sqlx_migrations` stays put). Rename `fstack_rs_` in SQL of your own. The new names
  aren't unique to the project, so another app's table with the same name (another fstack
  project's, say) would collide: give each project its own database.
- **The right access key always signs in**, as in the TypeScript template. Sign-in compares
  the key before it looks at the failure count, so other people's wrong keys can no longer
  lock everyone out of the dashboard. Past 10 wrong keys in 15 minutes a wrong key still
  gets 429; the key itself (256 random bits from `fstack new`) is what stops guessing.
  Sign-in runs at READ COMMITTED, so sign-ins at the same moment no longer deadlock.
- **`/api/health` tells only a signed-in caller about the deployment.** Without a valid
  session or the access key it answers `{"status": "ok"}` alone, after the same database
  check, so a down database still fails the probe; wrong or expired credentials count as
  none, never a 401. The dashboard and bearer-key callers get the full answer as before,
  now with `"status": "ok"` beside `ok`. Scripts that read the queue or the environment
  from it must send the key.
- **The development MySQL never gets a well-known root password.** `compose.yaml` requires
  `DB_ROOT_PASSWORD` (no `root` default; the healthcheck no longer carries a password), and
  `db-up` and `db-down` take it from `DB_ROOT_PASSWORD` or else from `APP_DATABASE_URL` in
  `backend/.env`, and stop without one. `backend/.env.example` leaves root's password empty:
  a project set up by hand puts it after `root:`. A Compose volume created earlier keeps
  `root` as the password (MySQL reads it only once): change it with `ALTER USER`, or
  recreate the volume with `docker compose down -v` (its data is lost).
- **Configure → Providers, Models & pricing and Prompts**, as in the default and TypeScript
  templates, and the agent runs on them instead of `APP_LLM_*` in `backend/.env`:
  - **Providers** (`master_providers`): OpenAI (Chat Completions or Responses) and any
    OpenAI-compatible URL (Cloudflare Workers AI, Microsoft Foundry, Bedrock Mantle,
    Ollama…), Anthropic (and Claude in Foundry), Google Gemini, and Amazon Bedrock with a
    Bedrock API key. Keys are encrypted with AES-256-GCM under the new `APP_ENCRYPTION_KEY`
    and never sent back; saving or testing a provider loads its model list without spending
    tokens. genai can't sign Bedrock requests with AWS access keys or the default
    credential chain, so those aren't offered here.
  - **Models & pricing** (`master_model_prices`): models.dev prices for the catalogs in use
    (`APP_MODELS_DEV_URL`), loaded when a provider is saved and on Sync, plus prices you set
    by hand, which a sync keeps. Each call stores its cost and the rates it was priced at.
  - **Prompts** (`master_prompts`, `master_prompt_versions`): autosaved drafts, published
    versions that never change with a SHA-256 digest, an active version and rollback.
    `backend/prompts/agent.md` holds the agent's instructions (`{{question}}` is what the
    person asked); `make migrate` turns `backend/prompts/*.md` into prompts, and a changed
    file into a draft to publish.
  - **The Agent page picks the provider and model** new runs use, for the workspace
    (`GET`/`PUT /api/agent`), and says what's missing. `POST /api/agent/runs` may name
    another `provider` (id or name) and `model`. A run fixes its provider, model and prompt
    version when it's queued, and its page shows them; `trans_llm_calls` records the
    provider, prompt version and digest, cache writes and the rates of each call.
  - `make migrate` (`fstack-starter-api migrate`) now also seeds after migrating: the prompt
    files, a provider from `APP_LLM_*` when there is none, and the missing prices. It reads
    models.dev, so give it network access on deploy or expect unpriced calls until a Sync.

  Projects must act: back the database up, run `bun install` (the dashboard adds `diff`),
  then `make migrate`. `20261205051816_configure.sql` adds the tables and the columns on
  `trans_agent_runs` and `trans_llm_calls`, keeping every row, and the seed turns
  `APP_LLM_MODEL`, `APP_LLM_API_KEY` and `APP_LLM_BASE_URL` into a provider that becomes the
  agent's, with `APP_LLM_INPUT_RATE`/`OUTPUT_RATE`/`CACHE_READ_RATE` as a manual price. Runs
  no longer read `APP_LLM_*`: remove it from `backend/.env` once `make migrate` reports the
  provider. Add `APP_ENCRYPTION_KEY` (32 bytes, `openssl rand -hex 32`) to `backend/.env`:
  production refuses to start without it, and elsewhere a key in
  `backend/.data/encryption.key` (now ignored by git) stands in, so set it before you save
  provider keys you want to keep. Runs queued before the upgrade use the agent's provider
  and active prompt. `GET /api/agent` answers `provider_id`, `provider`, `model`, `prompt`
  and `problem` instead of `model` and `provider`.
- Asking the agent opens the new run instead of the Agent page.
- **A refused model request says why.** An agent run that the provider refused showed only
  "OpenAI answered HTTP 400"; it now adds the provider's own message (the key never shows).
- **The agent runs on models that take function tools only on the Responses API**, such as
  gpt-6-luna, which refuses them on Chat Completions while it reasons. When an OpenAI-kind
  provider on Chat Completions answers a 400 that points to `/v1/responses`, the same request
  goes to Responses and that provider's model stays there until the API restarts (the refused
  request is recorded as a failed call). New OpenAI providers, in Configure and from
  `APP_LLM_*`, start on Responses; Workers AI and Foundry stay on Chat Completions.
- **The agent's answer renders its Markdown.** Models answer with `**bold**`, lists and
  `code`, which the Answer panel and the step summaries showed as written. A small renderer
  in the kit (`ui/Markdown.tsx`) draws paragraphs, lists, headings, fenced and inline code,
  bold, italic and http(s) links as React elements, never as HTML.
- **`usage_summary` keeps a cost's significant digits**: $0.00008 was "$0.0000", and the model
  reported nothing spent.
- **A long error no longer fails the run with a database error.** Text cut to fit a column
  ended one character over it (the "…" came on top), so a 255-character model error became
  "Data too long for column 'error'" and the step was retried for nothing.
- **Searching the model list narrows it**, and **the worker's status sits in the sidebar
  like a nav item**, as in the default template.

## 0.6.0 — 2026-12-04

### Template (default)

- **`uv run tasks.py db-up` uses a MySQL that already listens on 127.0.0.1:3306**
  (`DB_PORT`) instead of starting Apple container or Docker Compose, which failed on the
  taken port. `seed` creates the project's database there, as before.
- **The header shows the worker's status instead of a theme toggle**: a dot that pulses
  while a worker is online, with the counts (online, queued, running) in its tooltip, or how
  to start one when it's offline. The sidebar shows the dot alone. `/api/health` is polled
  every 15 seconds. Light and dark mode stay in the account menu.
- `vite.config.ts` imports `src/app/brand.ts` with its extension, so Vite 8 no longer warns
  about `configLoader: 'native'` on `dev` and `build`.

### Template (typescript)

- **The TypeScript template has the default template's features**, on Bun, Hono, Drizzle
  and Effect with the official OpenAI, Anthropic, Google and AWS SDKs:
  - **Configure → Providers**: OpenAI and any OpenAI-compatible URL (chat or responses),
    Anthropic, Bedrock, Gemini, Cloudflare Workers AI and Microsoft Foundry. Keys are
    encrypted at rest (AES-256-GCM, `APP_ENCRYPTION_KEY`); saving tests a provider and
    loads its models. **Models** shows models.dev prices and takes manual ones that a sync
    keeps, and **Layout** puts the navigation on top or in a sidebar for everyone.
  - **Prompts** are versioned: autosaved drafts, immutable published versions with a
    SHA-256 digest, an active version and rollback, and `backend/prompts/*.md` files that
    `make seed` turns into prompts (a changed file becomes a draft).
  - **Run** picks a prompt, its version, a provider and a model, with optional temperature,
    max tokens and retries; rate limits and overloads are retried, timeouts never. Every
    attempt is a row in Usage, with cost from models.dev rates or **unpriced**.
    `runPrompt()` does the same from code, with typed JSON for prompts listed in
    `src/llm/outputs.ts`.
  - **Background jobs** leased in MySQL and a worker (`make worker`) that never replays a
    job whose lease it lost. **The header shows the worker's status** instead of a theme
    toggle: a dot that pulses while one is online, with the queued and running jobs in its
    tooltip, or how to start one. Light and dark mode stay in the account menu.
  - **Usage → Clear usage** deletes the recorded calls.
- **The default template's tasks:** `make seed`, `key`, `prices`, `api`, `web`, `worker`,
  `test`, `lint` and `build` join `setup`, `db-up`, `db-down`, `migrate`, `revision`, `dev`
  and `check`, each wrapping a `bun run` script. `make revision m=add_widgets` names the
  migration. Projects also get `CLAUDE.md`, `.claude/launch.json`, a GitHub Actions
  check and Dockerfiles for the API (the worker runs from the same image) and the
  dashboard behind nginx, like the default template's.
- **Breaking: `APP_LLM_*` is gone.** Providers live in the database now: add yours in
  Configure → Providers, or set `APP_BOOTSTRAP_PROVIDER_KIND`, `…_BASE_URL`, `…_API_KEY`
  and `APP_BOOTSTRAP_MODEL` and run `make seed`. Run `make migrate` (or `make seed`) for
  the new migration, and set `APP_ENCRYPTION_KEY` before serving with
  `APP_ENVIRONMENT=production`. The built-in Summarize prompt is gone too: create prompts in
  the dashboard or in `backend/prompts`.

### Template (rust)

- **The header shows the agent workers' status**: `/api/health` adds `worker` (`online`,
  `workers`, `queued`, `running`), and the header polls it every 15 seconds. The workers run
  inside the API, so they show offline exactly when it doesn't answer.

## 0.5.1 — 2026-12-04

### Template (default)

- **Microsoft Foundry as a provider**: a resource and its key, on Foundry's OpenAI v1
  endpoint (GPT, DeepSeek, Grok…) or its Anthropic endpoint for Claude. Foundry can't list
  a resource's deployments for an API key, so you type their names and pick one on a run.
  A Foundry base URL in the wrong shape is refused with the one it should be.

### Template (typescript)

- **`bun run db:migrate` creates the database if it's missing**, so a MySQL you already
  run works without Compose or a manual `CREATE DATABASE`. The user in `APP_DATABASE_URL`
  needs the right to create it.
- **A Makefile for macOS and Linux.** `make setup`, `db-up`, `db-down`, `migrate`,
  `revision`, `dev` and `check` wrap the `bun run` scripts, and `make help` lists them.
  `make db-up` uses a MySQL that already listens on 127.0.0.1:3306 instead of starting
  Compose. `fstack new` prints the `make` tasks under "Next:".
- `backend/.env.example` and the README show how to point `APP_LLM_BASE_URL` at Microsoft
  Foundry.

### Template (rust)

- **A Makefile for macOS and Linux** with the same tasks (`build` instead of `revision`).
- `backend/.env.example` and the README show how to use Microsoft Foundry.

## 0.5.0 — 2026-12-03

### fstack

- **A template's manifest says what to run after an update.** `update = [{ paths, run,
  comment }]` in `fstack-template.toml` prints `run` when `fstack update` touched a file
  matching one of the `paths` globs. The TypeScript template's `bun install` and
  `bun run db:migrate` hints moved there; the default template keeps its own.
- `Cargo.lock` and `package-lock.json` stay out of new projects like the other lockfiles
  (the project's install writes its own), and `target/` and `.svelte-kit/` are never copied.
- `fstack doctor` checks for `cargo`.

### Template (rust)

- **New template: `fstack new my-app -t rust`.** A Rust API (Axum, SQLx on MySQL, genai) and
  a Svelte dashboard (SvelteKit, static) with access-key sign-in, an **Agent** page and
  **Usage**. Each question is a durable run: model turns and tool calls are journaled steps
  that a restart replays instead of repeating, run by workers inside the API process with
  leases, and `save_note` waits for a person's approval. Every provider request is recorded
  with tokens, cost (from `APP_LLM_*_RATE`) and latency. `bun run check` runs rustfmt,
  clippy, the Rust tests, svelte-check, Vitest and the build; `TEST_DATABASE_URL` adds the
  MySQL integration test. It asks for the API and web ports and the accent.

## 0.4.3 — 2026-12-03

### fstack

- `fstack new` writes `APP_DATABASE_URL` with the MySQL scheme the template's
  `backend/.env.example` uses (`mysql://`, `mysql+pymysql://`…), instead of always
  `mysql+pymysql://`.
- `fstack update` in a TypeScript project prints `bun install` when a `package.json`
  changed and `bun run db:migrate` when the template added Drizzle migrations, instead of
  the default template's `tasks.py` hints. `fstack doctor` notes that the template runs on
  `bun`.

### Template (typescript)

- **New template: `fstack new my-app -t typescript`.** A Bun workspace with a Hono API
  (Zod/OpenAPI contracts, Drizzle on MySQL) and the same React dashboard: access-key
  sign-in, Run for the included Summarize prompt against one OpenAI-compatible model, and
  Overview and Usage with tokens, cost and latency per call. Provider calls retry only on
  429/503, within a 90-second budget. `bun run check` type-checks, tests and builds; set
  `TEST_DATABASE_URL` to add the MySQL integration test. It asks for the API and web ports
  and the accent, not `--pm`.

## 0.4.2 — 2026-11-17

### Template (default)

- **Configure → Layout: navigation on top or in a sidebar**, chosen from the dashboard
  for the whole workspace. The sidebar groups the pages (Workspace, Settings), shows the
  environment under the app's name and the account at its foot, and sets the page on an
  inset sheet; the current page is a raised chip that springs between routes. The switch
  cross-fades, and below 768px the sidebar folds back into the header.
  - Stored in a new `fstack_settings` table (`GET`/`PUT /api/settings`), so **run
    `uv run tasks.py migrate`** after `fstack update` (migration `0003`). Settings with no
    row read as their defaults in `services/settings.py`; adding one needs no migration.
- **The logo and favicon follow the project's name.** Both show its initials ("Acme
  Console" → AC) on the accent, instead of a fixed "F". `APP_NAME` moved to
  `frontend/src/app/brand.ts`; `vite.config.ts` draws the favicon from it and from the
  accent in `tokens.css`, so renaming the app or changing the accent updates both.
  `public/favicon.svg` is gone.

## 0.4.1 — 2026-11-16

### Template (default)

- **Highlighted, copyable payloads in the call drawer** (Usage → a request). System, User
  and Response sit in labelled blocks with syntax highlighting (JSON, also inside prose,
  prompt markdown and `{{placeholders}}`), a **Copy** button, and folding past ~16 lines.
  In the User message, each template variable's value is marked with its name, matched
  against the prompt version's template, so older calls get the marks too. A Response that
  is a JSON document is pretty-printed, and the drawer header copies the whole call as
  JSON. New primitives: `ui/CodeBlock` and `ui/CopyButton`. No migration, no new
  dependency.

## 0.4.0 — 2026-11-16

### Template (default)

- **Tables start with `fstack_`** (`fstack_llm_calls`, `fstack_prompts`…), so a project can
  share a database that already has other tables. Alembic keeps its revision in
  `fstack_alembic_version` and autogenerate only sees `fstack_*` tables, so another app's
  tables and its own `alembic_version` are left alone. CHECK and foreign key names take the
  prefix too (MySQL scopes them to the database); index names don't change.
  - The first `uv run tasks.py migrate` (or `seed`) after `fstack update` renames an
    existing project's tables, CHECK and foreign keys, and moves its revision out of
    `alembic_version`. Data stays as it is.
  - Raw SQL and revisions of your own that name fstack's tables need the new names; tables
    you added yourself keep theirs.
- `fstack_model_prices` keeps only the models.dev catalogs in use: the first-party ones (the
  fallback for gateways and "best match" providers) plus each provider's pricing catalog,
  instead of every catalog (~8,000 rows). Saving a provider loads its catalog when it isn't
  there yet; a failed download still saves the provider. The next `uv run tasks.py prices`
  (or **Sync from models.dev**) drops catalogs no provider uses.
- **Cloudflare Workers AI provider.** A **Workers AI** preset on Configure → Providers takes
  the account id and an API token (Workers AI Read + Edit). It is stored as an
  OpenAI-compatible provider at `https://api.cloudflare.com/client/v4/accounts/<id>/ai/v1`
  (Chat Completions, or Responses for gpt-oss), so there is no migration. **Load models**
  lists the account's Text Generation models through Cloudflare's model search (Workers AI
  has no `/models`), and calls are priced from the `cloudflare-workers-ai` catalog, also
  when the provider's pricing catalog is left blank.
- **No example prompts.** `backend/prompts/rewrite.md` and `summarize.md` and the `Summary`
  output are gone, so a new project starts with an empty Prompts page. `fstack update`
  removes the two files where you left them unchanged; prompts already in the database
  stay. Keep `summarize` structured by listing your own model in `app/llm/outputs.py`.
- **Five pricing catalogs by default**: OpenAI, Anthropic, Google, Bedrock and Cloudflare
  Workers AI (Mistral, xAI and DeepSeek are no longer loaded unless a provider uses them).
  The next `uv run tasks.py prices` drops the ones no provider uses.
- The **OpenRouter** and **Ollama** presets are gone from Configure → Providers; the OpenAI
  preset still takes any OpenAI-compatible URL.
- The Overview page drops the **Setup** checklist; the spend chart takes the full width.
- Tables (latest requests, usage requests, models) no longer sit under a panel header:
  their title and filters are a `SectionHeader` above the panel.
- **Sound is off by default.** The account menu's **Enable sounds** turns it on, and the
  choice is remembered per browser.

## 0.3.0 — 2026-11-10

### fstack

- Runs on Windows. `fstack new` and `fstack update` no longer stop at the first file they
  write (`O_NOFOLLOW` is POSIX-only), keep files byte for byte (no CRLF), read and print
  UTF-8 whatever the console's code page, and run `pnpm.cmd`-style tools. Windows files
  have no executable bit, so there a mode never counts as a change.
- fstack's own files are LF on every OS (`.gitattributes`), so a Windows checkout renders
  templates as they are.
- `fstack doctor` drops `python3` (uv brings Python), lists `make` as an optional shortcut,
  and Apple `container` only on macOS.
- After `fstack update`, the next steps are one command per line and name the project's
  `tasks.py` when it has one.

### Template (default)

- **`tasks.py`** runs every task on macOS, Linux and Windows: `uv run tasks.py dev`,
  `uv run tasks.py help` for the list. It replaces `scripts/mysql.sh` (removed), and the
  Makefile now only forwards to it, so `make dev` still works on macOS and Linux.
- `.gitattributes` keeps the project's files LF on every OS, which `fstack update` merges
  against.
- Docs, error messages, `.claude/launch.json` and CI name `uv run tasks.py <task>`.
- The `revision` task takes the message as words: `uv run tasks.py revision add widgets`
  (`make revision m="add widgets"` still works).

## 0.2.0 — 2026-11-09

### fstack

- `fstack update` merges what changed in a project's template since it was made (or last
  updated) into it, file by file, keeping the project's own edits; overlapping edits get
  conflict markers. `--dry-run`, `--from <rev>`, `--allow-dirty`.
- `fstack new` writes `.fstack.json` (fstack version and commit, template, answers).
  Projects made before it are adopted from their `chore: scaffold …` commit.
- Several templates: each is `templates/<name>/` with an `fstack-template.toml` (answers,
  install and next steps). The original one is `default`; `fstack new -t <name>` picks
  another, and `fstack doctor` lists them.
- `fstack template add <name> --from <path|git url> [--ref <branch|tag|commit>]` turns an
  existing repo into a template (`fstack new` in reverse).
- `fstack update` and `fstack new --force` no longer write or delete through a symlink
  (or a symlinked `.fstack.json`) that leads outside the project or into `.git`; they
  stop with an error and change nothing. Symlinks that stay inside the project work as
  before.
- `fstack new` creates `backend/.env` (MySQL root password, app keys) readable only by
  you from the start, instead of narrowing its permissions after writing it.

### Template (default)

- The theme toggle no longer lags one step behind: the sun/moon icon and the dark-mode
  state showed the previous theme.
- An Anthropic or Google provider saved without an API key is refused instead of quietly
  using the server's `ANTHROPIC_API_KEY` / `GOOGLE_API_KEY` / `GEMINI_API_KEY` (which, for
  Anthropic, went to whatever base URL the provider named). Save the key on the provider.
- Parsing a structured-output reply no longer slows down on a reply that opens a code
  fence and then has a very long run of newlines.

## 0.1.0

First release: `fstack new` and `fstack doctor`, and the FastAPI + llmfy + MySQL + React 19
template.
