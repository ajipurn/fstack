"""Report narratives: the library, rating levels, participants and their ratings; the
plan, generation runs, review and export of the narratives written from them.

Workbooks arrive as the request body, as they are, with the file's name and the reviewer's
in the `X-Filename` and `X-Reviewer` headers, URL-encoded (headers, not the query, so the
access log never records them): at most MAX_BODY_BYTES (a 413 beyond), read in the
endpoint after `Actor`, so a caller without the access key never gets a body parsed. The
JSON bodies here are read the same way: this router's limit is larger than the app's.
Reading a body is async; everything that touches the database runs off the event loop
(`run_in_threadpool`), as a sync route's work would.

Spec: docs/narratives.md (the services cite it by section).
"""

from typing import Annotated, Literal
from urllib.parse import unquote

from fastapi import APIRouter, Header, Path, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import Response
from pydantic import BaseModel, ValidationError

from app.api.deps import DB, Actor
from app.core.exceptions import Unprocessable
from app.schemas.narratives import (
    Approval,
    ExportRequest,
    NarrativeSettingsWrite,
    ParagraphEdit,
    ParticipantWrite,
    RatingLevelsWrite,
    RunAction,
    RunCreate,
    Section,
)
from app.services.narratives import (
    example,
    export,
    generate,
    levels,
    library,
    participants,
    preview,
    ratings,
    review,
    settings,
    workbook,
)

MAX_BODY_BYTES = workbook.MAX_FILE_BYTES

router = APIRouter(prefix="/api/narratives", tags=["narratives"])

Filename = Annotated[
    str | None,
    Header(alias="X-Filename", max_length=2048, description="The file's name, URL-encoded"),
]
Reviewer = Annotated[
    str | None,
    Header(
        alias="X-Reviewer",
        max_length=2048,
        description="Who does it, URL-encoded (kept as imported_by, and in the audit log)",
    ),
]
Level = Annotated[str | None, Query(max_length=40)]
MAX_FILENAME = 255
MAX_REVIEWER = 160


async def _json[T: BaseModel](request: Request, model: type[T]) -> T:
    try:
        return model.model_validate_json(await request.body())
    except ValidationError as exc:
        raise RequestValidationError(
            [{**error, "loc": ("body", *error["loc"])} for error in exc.errors()]
        ) from exc


def _name(filename: str | None) -> str:
    """The X-Filename header: the file's own name, without a folder some browsers send."""
    name = unquote(filename or "").replace("\\", "/").rsplit("/", 1)[-1].strip()
    if not name:
        raise Unprocessable("Name the file in the X-Filename header (URL-encoded).")
    if len(name) > MAX_FILENAME:
        raise Unprocessable(f"The file's name is at most {MAX_FILENAME} characters.")
    return name


def _reviewer(reviewer: str | None) -> str:
    """The X-Reviewer header, as the JSON bodies' `reviewer` is kept."""
    by = _by(unquote(reviewer or ""))
    if not by:
        raise Unprocessable("Say who does it in the X-Reviewer header (URL-encoded).")
    if len(by) > MAX_REVIEWER:
        raise Unprocessable(f"The reviewer's name is at most {MAX_REVIEWER} characters.")
    return by


def _by(reviewer: str) -> str:
    return " ".join(reviewer.split())


# ── library ──────────────────────────────────────────────────────────────────


@router.get("/library")
def read_library(db: DB, _: Actor, level: Level = None):
    """Each level's competencies, key actions and lists, and the rating levels."""
    return library.overview(db, level)


@router.post("/library")
async def import_library(
    request: Request,
    db: DB,
    actor: Actor,
    filename: Filename = None,
    reviewer: Reviewer = None,
    dry_run: bool = False,
):
    """Body: the library workbook. `dry_run` checks and reports, writing nothing."""
    name, by = _name(filename), _reviewer(reviewer)
    content = await request.body()
    return await run_in_threadpool(
        library.import_workbook,
        db,
        actor,
        content,
        filename=name,
        by=by,
        dry_run=dry_run,
    )


# ── rating levels ────────────────────────────────────────────────────────────


@router.get("/rating-levels")
def read_rating_levels(db: DB, _: Actor):
    return levels.stored(db)


@router.put("/rating-levels")
async def write_rating_levels(request: Request, db: DB, actor: Actor):
    """Every level at once: one left out is removed (refused while ratings use its score)."""
    body = await _json(request, RatingLevelsWrite)
    wanted = [levels.RatingLevel(**level.model_dump()) for level in body.levels]
    return await run_in_threadpool(
        levels.write, db, actor, wanted, by=_by(body.reviewer), source="dashboard"
    )


@router.post("/rating-levels")
async def import_rating_levels(
    request: Request,
    db: DB,
    actor: Actor,
    filename: Filename = None,
    reviewer: Reviewer = None,
):
    """Body: a workbook with a Rating levels sheet (the library workbook's will do)."""
    name, by = _name(filename), _reviewer(reviewer)
    content = await request.body()
    return await run_in_threadpool(levels.import_workbook, db, actor, content, filename=name, by=by)


# ── participants and ratings ─────────────────────────────────────────────────


@router.get("/participants")
def list_participants(db: DB, _: Actor, level: Level = None):
    """Every participant with their coverage: rated competencies, marked key actions."""
    return participants.listing(db, level)


@router.post("/participants", status_code=201)
async def add_participant(request: Request, db: DB, actor: Actor):
    body = await _json(request, ParticipantWrite)
    row = participants.entry(body.ref, body.email, body.name, body.level)
    return await run_in_threadpool(participants.add, db, actor, row, by=_by(body.reviewer))


@router.post("/participants/import")
async def import_roster(
    request: Request,
    db: DB,
    actor: Actor,
    filename: Filename = None,
    reviewer: Reviewer = None,
):
    """Body: a roster workbook (Ref, Email, Name, Level). Adds new refs, updates the rest."""
    name, by = _name(filename), _reviewer(reviewer)
    content = await request.body()
    return await run_in_threadpool(
        participants.import_workbook, db, actor, content, filename=name, by=by
    )


@router.post("/ratings")
async def import_ratings(
    request: Request,
    db: DB,
    actor: Actor,
    filename: Filename = None,
    reviewer: Reviewer = None,
):
    """Body: a ratings workbook. Replaces the ratings and marks of every participant it
    matches; reports the rows it couldn't match."""
    name, by = _name(filename), _reviewer(reviewer)
    content = await request.body()
    return await run_in_threadpool(
        ratings.import_workbook, db, actor, content, filename=name, by=by
    )


@router.get("/ratings/imports")
def list_rating_imports(db: DB, _: Actor):
    return ratings.imports(db)


@router.delete("/ratings/imports/{import_id}")
def delete_rating_import(import_id: str, db: DB, actor: Actor, reviewer: Reviewer = None):
    """Delete an import with the ratings and marks it still holds. `X-Reviewer` says who."""
    return ratings.delete_import(db, actor, import_id, by=_reviewer(reviewer))


# ── samples ──────────────────────────────────────────────────────────────────


@router.get("/samples/{kind}")
def sample(kind: Literal["library", "roster", "ratings"], _: Actor):
    """A workbook to start from: the example framework, its participants or their ratings."""
    return Response(
        example.SAMPLES[kind](),
        media_type=workbook.XLSX,
        headers={"Content-Disposition": f'attachment; filename="{example.FILES[kind]}"'},
    )


# ── settings ─────────────────────────────────────────────────────────────────


@router.get("/settings")
def read_settings(db: DB, _: Actor):
    """The output language, and the languages there are."""
    return settings.public(db)


@router.put("/settings")
async def write_settings(request: Request, db: DB, actor: Actor):
    body = await _json(request, NarrativeSettingsWrite)
    return await run_in_threadpool(
        settings.update, db, actor, language=body.language, by=_by(body.reviewer)
    )


# ── plan and preview ─────────────────────────────────────────────────────────


@router.get("/summaries")
def narrative_summaries(db: DB, _: Actor, level: Level = None):
    """Per participant: whether a run would skip them, its calls, their latest and approved
    narratives (stale or not) and the run still to write them."""
    return preview.summaries(db, level)


@router.get("/participants/{participant_id}/narrative")
def narrative_plan(participant_id: str, db: DB, _: Actor):
    """The plan (ranking, category, paragraphs, issues), the stored narratives and runs."""
    return preview.participant(db, participant_id)


@router.get("/participants/{participant_id}/preview")
def narrative_payloads(participant_id: str, db: DB, _: Actor):
    """Each paragraph's exact model input, without calling a model. The app puts no name,
    email or ref of the participant in it (a note that holds one skips them)."""
    return preview.payloads(db, participant_id)


# ── runs ─────────────────────────────────────────────────────────────────────


@router.post("/runs", status_code=202)
async def start_run(request: Request, db: DB, actor: Actor):
    """Queue a run for some participants of a level (one participant: regenerate)."""
    body = await _json(request, RunCreate)
    return await run_in_threadpool(
        generate.start,
        db,
        actor,
        level=body.level,
        participant_ids=body.participant_ids,
        provider_id=body.provider_id,
        model=body.model,
        concurrency=body.concurrency,
        by=_by(body.reviewer),
    )


@router.get("/runs")
def list_runs(db: DB, _: Actor, level: Level = None):
    return generate.recent(db, level)


@router.get("/runs/{run_id}")
def read_run(run_id: str, db: DB, _: Actor):
    """A run: each participant's status and reason, and what its calls cost."""
    return generate.run(db, run_id)


@router.post("/runs/{run_id}/retry", status_code=202)
async def retry_run(run_id: str, request: Request, db: DB, actor: Actor):
    """Write the run's failed participants again, in the same job."""
    body = await _json(request, RunAction)
    return await run_in_threadpool(generate.retry, db, actor, run_id, by=_by(body.reviewer))


@router.post("/runs/{run_id}/cancel")
async def cancel_run(run_id: str, request: Request, db: DB, actor: Actor):
    body = await _json(request, RunAction)
    return await run_in_threadpool(generate.cancel, db, actor, run_id, by=_by(body.reviewer))


# ── review ───────────────────────────────────────────────────────────────────


@router.put("/narratives/{narrative_id}/paragraphs/{section}/{slot}")
async def edit_paragraph(
    narrative_id: str,
    section: Section,
    slot: Annotated[int, Path(ge=1, le=100)],
    request: Request,
    db: DB,
    actor: Actor,
):
    """Replace a paragraph's text; `text: null` restores the generated one."""
    body = await _json(request, ParagraphEdit)
    return await run_in_threadpool(
        review.edit,
        db,
        actor,
        narrative_id,
        section,
        slot,
        body.text,
        body.revision,
        by=_by(body.reviewer),
    )


@router.put("/narratives/{narrative_id}/approval")
async def approve_narrative(narrative_id: str, request: Request, db: DB, actor: Actor):
    """Approve the participant's latest narrative for the report (withdrawing their other
    one), or withdraw an approval. A stale one needs `acknowledge_stale`."""
    body = await _json(request, Approval)
    return await run_in_threadpool(
        preview.approve,
        db,
        actor,
        narrative_id,
        approved=body.approved,
        revision=body.revision,
        acknowledge_stale=body.acknowledge_stale,
        by=_by(body.reviewer),
    )


@router.post("/export", response_class=Response)
async def export_narratives(request: Request, db: DB, _: Actor):
    """The approved (or latest) narratives of a level's participants, as XLSX or JSON."""
    body = await _json(request, ExportRequest)
    content = await run_in_threadpool(
        export.export, db, body.level, body.participant_ids, body.version, body.format
    )
    return Response(
        content,
        media_type=workbook.XLSX if body.format == "xlsx" else "application/json",
        headers={
            "Content-Disposition": (
                f'attachment; filename="{export.filename(body.level, body.version, body.format)}"'
            ),
            "Cache-Control": "no-store",
        },
    )
