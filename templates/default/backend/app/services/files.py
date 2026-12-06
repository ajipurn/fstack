"""Stored files: what was uploaded, and what models made (speech, images).

A file is known by what its first bytes are, never by its name or the type a client
claims: only the types listed here are kept, so whatever is served back is one of them
(no HTML, no SVG). The bytes go to app/core/storage.py first, outside any transaction,
and the row after; a file whose row couldn't be written is removed again. Deleting goes
the other way: the row in the request's transaction, the bytes once that has committed.
"""

import contextlib
import hashlib
from pathlib import Path
from typing import Any

from app.core import storage
from app.core.exceptions import NotFound, Unprocessable
from app.core.utils import stamp, uid
from app.db.session import Connection, transaction

PURPOSES = ("attachment", "recording", "speech", "image")
IMAGES = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp",
}
AUDIO = {
    "audio/flac": ".flac",
    "audio/mpeg": ".mp3",
    "audio/wav": ".wav",
    "audio/ogg": ".ogg",
    "audio/webm": ".webm",
    "audio/mp4": ".m4a",
}
TYPES = {**IMAGES, **AUDIO}
HEAD_BYTES = 64
COLUMNS = "id, purpose, filename, content_type, bytes, sha256, storage, storage_key, created_at"


def sniff(head: bytes) -> str | None:
    """The type of a file from its first bytes, among TYPES; None for anything else."""
    if head.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png"
    if head.startswith(b"\xff\xd8\xff"):
        return "image/jpeg"
    if head[:6] in (b"GIF87a", b"GIF89a"):
        return "image/gif"
    if head[:4] == b"RIFF" and head[8:12] == b"WEBP":
        return "image/webp"
    if head[:4] == b"RIFF" and head[8:12] == b"WAVE":
        return "audio/wav"
    if head.startswith(b"fLaC"):
        return "audio/flac"
    if head.startswith(b"OggS"):
        return "audio/ogg"
    if head.startswith(b"ID3") or (len(head) > 1 and head[0] == 0xFF and head[1] & 0xE0 == 0xE0):
        return "audio/mpeg"
    if head.startswith(b"\x1a\x45\xdf\xa3"):
        return "audio/webm"  # Matroska/WebM, what a browser's recorder makes
    if head[4:8] == b"ftyp":
        return "audio/mp4"  # MP4/M4A: decoded by the audio pages, never served as video
    return None


def clean_name(name: str) -> str:
    """A filename to show and to offer on download: its last path part, printable, short."""
    base = name.replace("\\", "/").rsplit("/", 1)[-1]
    kept = "".join(ch for ch in base if ch.isprintable() and ch not in '"<>|*?:')
    return kept.strip()[:255]


def public(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "purpose": row["purpose"],
        "filename": row["filename"],
        "content_type": row["content_type"],
        "bytes": int(row["bytes"]),
        "sha256": row["sha256"],
        "created_at": row["created_at"],
        "url": f"/api/files/{row['id']}",
    }


def store(
    source: Path,
    *,
    purpose: str,
    filename: str,
    accept: dict[str, str],
    actor: dict[str, Any],
    database_url: str | None = None,
    content_type: str | None = None,
) -> dict[str, Any]:
    """Keep the file at `source` (the caller removes it afterwards) if its bytes are one
    of `accept`'s types. `content_type` skips the sniffing for bytes the server made
    itself (a FLAC it encoded). Holds no transaction while the bytes are written."""
    if purpose not in PURPOSES:
        raise ValueError(f"Unknown purpose: {purpose}")
    size = source.stat().st_size
    if not size:
        raise Unprocessable("The file is empty.")
    with source.open("rb") as handle:
        kind = content_type or sniff(handle.read(HEAD_BYTES))
    if kind not in accept:
        allowed = ", ".join(sorted({ext.lstrip(".").upper() for ext in accept.values()}))
        raise Unprocessable(f"That file type isn't accepted here. Upload {allowed}.")
    digest = hashlib.sha256()
    with source.open("rb") as handle:
        for block in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(block)
    file_id = uid()
    key = f"{purpose}/{file_id}{accept[kind]}"
    where = storage.current()
    where.put(key, source, kind)
    row = {
        "id": file_id,
        "purpose": purpose,
        "filename": clean_name(filename) or f"{purpose}{accept[kind]}",
        "content_type": kind,
        "bytes": size,
        "sha256": digest.hexdigest(),
        "storage": where.name,
        "storage_key": key,
        "created_at": stamp(),
    }
    try:
        with transaction(database_url) as db:
            db.execute(
                "INSERT INTO trans_stored_files (id, purpose, filename, content_type, bytes,"
                " sha256, storage, storage_key, created_by, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    row["id"],
                    row["purpose"],
                    row["filename"],
                    row["content_type"],
                    row["bytes"],
                    row["sha256"],
                    row["storage"],
                    key,
                    actor["id"],
                    row["created_at"],
                ),
            )
    except BaseException:
        where.delete(key)
        raise
    return public(row)


def get(db: Connection, file_id: str, purpose: str | None = None) -> dict[str, Any]:
    row = db.execute(f"SELECT {COLUMNS} FROM trans_stored_files WHERE id=?", (file_id,)).fetchone()
    if not row or (purpose is not None and row["purpose"] != purpose):
        raise NotFound("File not found.")
    return dict(row)


def read(row: dict[str, Any]) -> bytes:
    """A stored file's bytes (to send to a model). Outside any transaction."""
    return storage.backend(row["storage"]).read(row["storage_key"])


def locate(row: dict[str, Any], download: bool = False) -> Path | str:
    """Where to serve a stored file from: its path on disk, or a short-lived S3 link."""
    where = storage.backend(row["storage"])
    path = where.local_path(row["storage_key"])
    if path is not None:
        return path
    link = where.link(row["storage_key"], row["content_type"], row["filename"], download)
    if link is None:
        raise NotFound("The file's bytes are gone.")
    return link


def remove(db: Connection, file_id: str, purpose: str | None = None) -> dict[str, Any]:
    """Delete the row; `discard` the bytes once the transaction has committed."""
    row = get(db, file_id, purpose)
    db.execute("DELETE FROM trans_stored_files WHERE id=?", (file_id,))
    return row


def discard(row: dict[str, Any]) -> None:
    """Remove a deleted file's bytes. A failure leaves an orphan, never a broken row."""
    # The row is gone already: nothing points at the bytes any more.
    with contextlib.suppress(Exception):
        storage.backend(row["storage"]).delete(row["storage_key"])
