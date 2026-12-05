"""Integration: the instruments, each level's weights, the rating lookup, the rating source,
the instrument results imported for participants, and what was computed from them.

Uploads and JSON bodies are read as the narratives routes read them (that module's
docstring): a workbook is the request body as it is, with its file's name and the reviewer
in the `X-Filename` and `X-Reviewer` headers, URL-encoded, at most MAX_BODY_BYTES (a 413
beyond), read after `Actor`; database work runs off the event loop.

Spec: docs/integration.md (the services cite it by section).
"""

from fastapi import APIRouter, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import Response

from app.api.deps import DB, Actor
from app.api.routes.narratives import Filename, Level, Reviewer, _by, _json, _name, _reviewer
from app.schemas.integration import (
    ExportRequest,
    InstrumentsWrite,
    LevelWrite,
    LookupFill,
    LookupWrite,
    SourceWrite,
)
from app.services.integration import (
    export,
    instruments,
    lookup,
    overview,
    results,
    source,
    weights,
)
from app.services.integration.rules import Instrument
from app.services.narratives import workbook

MAX_BODY_BYTES = workbook.MAX_FILE_BYTES

router = APIRouter(prefix="/api/integration", tags=["integration"])


def _xlsx(content: bytes, filename: str) -> Response:
    return Response(
        content,
        media_type=workbook.XLSX,
        headers={
            "Content-Disposition": f'attachment; filename="{filename}"',
            "Cache-Control": "no-store",
        },
    )


# ── the rating source ────────────────────────────────────────────────────────


@router.get("/source")
def read_source(db: DB, _: Actor):
    """Where ratings come from, and how many participants a switch would change."""
    return source.public(db)


@router.put("/source")
async def write_source(request: Request, db: DB, actor: Actor):
    body = await _json(request, SourceWrite)
    return await run_in_threadpool(
        source.switch, db, actor, body.rating_source, by=_by(body.reviewer)
    )


# ── instruments ──────────────────────────────────────────────────────────────


@router.get("/instruments")
def read_instruments(db: DB, _: Actor):
    return instruments.public(db)


@router.put("/instruments")
async def write_instruments(request: Request, db: DB, actor: Actor):
    """Every instrument, in order: one left out is removed."""
    body = await _json(request, InstrumentsWrite)
    wanted = [
        Instrument(
            code=item.code,
            name=item.name,
            description=item.description,
            scope=item.scope,
            kind=item.kind,
            required=item.required,
            sort_order=0,
            level_min=item.level_min,
            level_max=item.level_max,
            red_to=item.red_to,
            green_from=item.green_from,
        )
        for item in body.instruments
    ]
    return await run_in_threadpool(instruments.replace, db, actor, wanted, by=_by(body.reviewer))


# ── a level's weights ────────────────────────────────────────────────────────


@router.get("/levels/{level}")
def read_level(level: str, db: DB, _: Actor):
    """The level's colour value, neutral band and weight sets, with its framework."""
    return weights.public(db, level)


@router.put("/levels/{level}")
async def write_level(level: str, request: Request, db: DB, actor: Actor):
    body = await _json(request, LevelWrite)
    return await run_in_threadpool(
        weights.save,
        db,
        actor,
        level,
        revision=body.revision,
        colour_value=body.colour_value,
        neutral_band=body.neutral_band,
        default=body.default,
        competencies=body.competencies,
        key_actions=body.key_actions,
        by=_by(body.reviewer),
    )


# ── the rating lookup ────────────────────────────────────────────────────────


@router.get("/lookup")
def read_lookup(db: DB, _: Actor):
    return lookup.public(db)


@router.put("/lookup")
async def write_lookup(request: Request, db: DB, actor: Actor):
    """The whole lookup: a row left out is removed."""
    body = await _json(request, LookupWrite)
    rows = [(r.key_action_count, r.red, r.yellow, r.green, r.rating) for r in body.rows]
    return await run_in_threadpool(lookup.replace, db, actor, rows, by=_by(body.reviewer))


@router.post("/lookup/fill")
async def fill_lookup(request: Request, db: DB, actor: Actor):
    body = await _json(request, LookupFill)
    return await run_in_threadpool(
        lookup.fill, db, actor, wanted=body.counts, overwrite=body.overwrite, by=_by(body.reviewer)
    )


# ── instrument results ───────────────────────────────────────────────────────


@router.post("/results")
async def import_results(
    request: Request,
    db: DB,
    actor: Actor,
    filename: Filename = None,
    reviewer: Reviewer = None,
):
    """Body: an instrument results workbook (a sheet per instrument). Replaces each matched
    participant's results of the instruments it has; reports the rows it couldn't match."""
    name, by = _name(filename), _reviewer(reviewer)
    content = await request.body()
    return await run_in_threadpool(
        results.import_workbook, db, actor, content, filename=name, by=by
    )


@router.get("/results/imports")
def list_result_imports(db: DB, _: Actor):
    return results.imports(db)


@router.delete("/results/imports/{import_id}")
def delete_result_import(import_id: str, db: DB, actor: Actor, reviewer: Reviewer = None):
    """Delete an import with the results it still holds. `X-Reviewer` says who."""
    return results.delete_import(db, actor, import_id, by=_reviewer(reviewer))


@router.get("/results/template")
def results_template(db: DB, _: Actor):
    """A workbook to fill in: a sheet per instrument, a row per participant."""
    return _xlsx(results.template(db), "instrument-results.xlsx")


# ── what was computed ────────────────────────────────────────────────────────


@router.get("/participants")
def list_participants(db: DB, _: Actor, level: Level = None):
    """Every participant's integration status (null without results)."""
    return overview.listing(db, level)


@router.get("/participants/{participant_id}")
def read_participant(participant_id: str, db: DB, _: Actor):
    """One participant's breakdown: per key action and competency."""
    return overview.detail(db, participant_id)


@router.post("/export", response_class=Response)
async def export_results(request: Request, db: DB, _: Actor):
    body = await _json(request, ExportRequest)
    content = await run_in_threadpool(export.build, db, body.level, body.participant_ids)
    return _xlsx(content, "integration.xlsx")
