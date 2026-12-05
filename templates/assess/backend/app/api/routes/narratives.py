"""Report narratives: the library, rating levels, participants and their ratings.

Workbooks arrive as the request body, as they are (`upload(path, file)` in lib/api.ts), with
the file's name and the reviewer's in the query: at most MAX_BODY_BYTES (a 413 beyond),
read in the endpoint after `Actor`, so a caller without the access key never gets a body
parsed. The JSON bodies here are read the same way: this router's limit is larger than the
app's. Parsing a workbook takes a while, so it runs off the event loop.
"""

from typing import Annotated, Literal

from fastapi import APIRouter, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.exceptions import RequestValidationError
from fastapi.responses import Response
from pydantic import BaseModel, ValidationError

from app.api.deps import DB, Actor
from app.schemas.narratives import ParticipantWrite, RatingLevelsWrite
from app.services.narratives import example, levels, library, participants, ratings, workbook

MAX_BODY_BYTES = workbook.MAX_FILE_BYTES

router = APIRouter(prefix="/api/narratives", tags=["narratives"])

Filename = Annotated[str, Query(min_length=1, max_length=255, description="The file's name")]
Reviewer = Annotated[
    str, Query(min_length=1, max_length=160, description="Who imports it (kept as imported_by)")
]
Level = Annotated[str | None, Query(max_length=40)]


async def _json[T: BaseModel](request: Request, model: type[T]) -> T:
    try:
        return model.model_validate_json(await request.body())
    except ValidationError as exc:
        raise RequestValidationError(
            [{**error, "loc": ("body", *error["loc"])} for error in exc.errors()]
        ) from exc


def _name(filename: str) -> str:
    """The file's own name, without a folder some browsers send."""
    return filename.replace("\\", "/").rsplit("/", 1)[-1].strip() or "workbook.xlsx"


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
    filename: Filename,
    reviewer: Reviewer,
    dry_run: bool = False,
):
    """Body: the library workbook. `dry_run` checks and reports, writing nothing."""
    content = await request.body()
    return await run_in_threadpool(
        library.import_workbook,
        db,
        actor,
        content,
        filename=_name(filename),
        by=_by(reviewer),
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
    request: Request, db: DB, actor: Actor, filename: Filename, reviewer: Reviewer
):
    """Body: a workbook with a Rating levels sheet (the library workbook's will do)."""
    content = await request.body()
    return await run_in_threadpool(
        levels.import_workbook, db, actor, content, filename=_name(filename), by=_by(reviewer)
    )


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
    request: Request, db: DB, actor: Actor, filename: Filename, reviewer: Reviewer
):
    """Body: a roster workbook (Ref, Email, Name, Level). Adds new refs, updates the rest."""
    content = await request.body()
    return await run_in_threadpool(
        participants.import_workbook,
        db,
        actor,
        content,
        filename=_name(filename),
        by=_by(reviewer),
    )


@router.post("/ratings")
async def import_ratings(
    request: Request, db: DB, actor: Actor, filename: Filename, reviewer: Reviewer
):
    """Body: a ratings workbook. Replaces the ratings and marks of every participant it
    matches; reports the rows it couldn't match."""
    content = await request.body()
    return await run_in_threadpool(
        ratings.import_workbook, db, actor, content, filename=_name(filename), by=_by(reviewer)
    )


@router.get("/ratings/imports")
def list_rating_imports(db: DB, _: Actor):
    return ratings.imports(db)


@router.delete("/ratings/imports/{import_id}")
def delete_rating_import(import_id: str, db: DB, actor: Actor):
    """Delete an import with the ratings and marks it still holds."""
    return ratings.delete_import(db, actor, import_id)


# ── samples ──────────────────────────────────────────────────────────────────


@router.get("/samples/{kind}")
def sample(kind: Literal["library", "roster", "ratings"], _: Actor):
    """A workbook to start from: the example framework, its participants or their ratings."""
    return Response(
        example.SAMPLES[kind](),
        media_type=workbook.XLSX,
        headers={"Content-Disposition": f'attachment; filename="{example.FILES[kind]}"'},
    )
