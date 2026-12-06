"""Receiving a large request body: streamed to a temporary file as it arrives, never held
in memory. A route that takes one has no body parameter (so the access key is checked
first) and lives under /api/uploads, the one prefix with a large body limit (uploads.py):
every JSON route keeps the 1 MiB limit, even signed out."""

import os
import tempfile
from pathlib import Path

from fastapi import Request

from app.core.exceptions import AppError

MIB = 1024 * 1024


class TooLarge(AppError):
    status_code = 413


async def receive(request: Request, limit: int) -> Path:
    """The body, in a temporary file the caller removes. 413 past `limit` bytes, at once
    when Content-Length says so, else as the bytes arrive (the partial file goes)."""
    try:
        declared = int(request.headers.get("content-length", ""))
    except ValueError:
        declared = 0
    if declared > limit:
        raise TooLarge(f"The file is larger than {limit // MIB} MB.")
    handle, name = tempfile.mkstemp(prefix="upload-")
    path = Path(name)
    received = 0
    try:
        with os.fdopen(handle, "wb") as out:
            async for chunk in request.stream():
                received += len(chunk)
                if received > limit:
                    raise TooLarge(f"The file is larger than {limit // MIB} MB.")
                out.write(chunk)
    except BaseException:
        path.unlink(missing_ok=True)
        raise
    return path
