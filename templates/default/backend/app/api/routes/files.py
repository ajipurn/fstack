"""Stored files, served back: from disk (Range requests work, so audio seeks), or by a
redirect to a short-lived S3 link. Only types files.TYPES lists are ever stored."""

from fastapi import APIRouter
from fastapi.responses import FileResponse, RedirectResponse, Response

from app.api.deps import Actor, DatabaseUrl, allowed
from app.core.permissions import Permission
from app.db.session import transaction
from app.services import files

router = APIRouter(prefix="/api/files", tags=["files"])
CACHE = "private, max-age=300"


@router.get("/{file_id}", dependencies=[allowed()])
def read_file(file_id: str, url: DatabaseUrl, _: Actor, download: bool = False) -> Response:
    with transaction(url, write=False) as db:
        row = files.get(db, file_id)
    where = files.locate(row, download)
    if isinstance(where, str):
        return RedirectResponse(where, status_code=307, headers={"Cache-Control": "no-store"})
    return FileResponse(
        where,
        media_type=row["content_type"],
        filename=row["filename"],
        content_disposition_type="attachment" if download else "inline",
        headers={"Cache-Control": CACHE},
    )


@router.delete(
    "/{file_id}",
    status_code=204,
    dependencies=[allowed(Permission.PLAYGROUND_USE, Permission.AGENTS_RUN)],
)
def delete_attachment(file_id: str, url: DatabaseUrl, _: Actor) -> None:
    """An attachment uploaded for a message. Recordings go with their own page's delete,
    which removes what was made from them too."""
    with transaction(url) as db:
        row = files.remove(db, file_id, purpose="attachment")
    files.discard(row)
