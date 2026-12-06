"""Where file bytes live: a folder on disk (APP_DATA_DIR), or an S3 bucket (APP_S3_BUCKET).

Keys are made by the server (`<purpose>/<id><ext>`), never taken from a request; each
backend still refuses one that would leave its root. A file is written next to its place
under a temporary name and moved into it, so a reader never sees half a file. Which
backend holds a file is stored with it (trans_stored_files.storage), so files written
before a switch to S3 (or back) stay readable.
"""

import os
import re
import shutil
from functools import lru_cache
from pathlib import Path
from typing import Any, Protocol
from uuid import uuid4

from app.core.config import get_settings

KEY = re.compile(r"[a-z]+/[A-Za-z0-9._-]{1,200}")
LOCAL, S3 = "local", "s3"
# How long a presigned S3 link to a file works.
LINK_SECONDS = 300


class Storage(Protocol):
    name: str

    def put(self, key: str, source: Path, content_type: str) -> None: ...

    def read(self, key: str) -> bytes: ...

    def local_path(self, key: str) -> Path | None:
        """The file on disk (local storage), else None."""
        ...

    def link(self, key: str, content_type: str, filename: str, download: bool) -> str | None:
        """A short-lived URL the browser can fetch the file from (S3), else None."""
        ...

    def delete(self, key: str) -> None: ...


def _checked(key: str) -> str:
    if not KEY.fullmatch(key) or ".." in key:
        raise ValueError(f"Not a storage key: {key!r}")
    return key


class LocalStorage:
    name = LOCAL

    def __init__(self, root: Path) -> None:
        self.root = root.resolve()

    def _path(self, key: str) -> Path:
        path = (self.root / _checked(key)).resolve()
        if not path.is_relative_to(self.root):
            raise ValueError(f"Not a storage key: {key!r}")
        return path

    def put(self, key: str, source: Path, content_type: str) -> None:
        target = self._path(key)
        target.parent.mkdir(parents=True, exist_ok=True)
        partial = target.with_name(f"{target.name}.{uuid4().hex}.partial")
        try:
            shutil.copyfile(source, partial)
            os.replace(partial, target)
        finally:
            partial.unlink(missing_ok=True)

    def read(self, key: str) -> bytes:
        return self._path(key).read_bytes()

    def local_path(self, key: str) -> Path | None:
        path = self._path(key)
        return path if path.is_file() else None

    def link(self, key: str, content_type: str, filename: str, download: bool) -> str | None:
        return None

    def delete(self, key: str) -> None:
        self._path(key).unlink(missing_ok=True)


class S3Storage:
    name = S3

    def __init__(self, bucket: str, prefix: str, client: Any) -> None:
        self.bucket = bucket
        self.prefix = prefix
        self.client = client

    def _key(self, key: str) -> str:
        return f"{self.prefix}{_checked(key)}"

    def put(self, key: str, source: Path, content_type: str) -> None:
        self.client.upload_file(
            str(source), self.bucket, self._key(key), ExtraArgs={"ContentType": content_type}
        )

    def read(self, key: str) -> bytes:
        return self.client.get_object(Bucket=self.bucket, Key=self._key(key))["Body"].read()

    def local_path(self, key: str) -> Path | None:
        return None

    def link(self, key: str, content_type: str, filename: str, download: bool) -> str | None:
        disposition = "attachment" if download else "inline"
        safe = re.sub(r"[^A-Za-z0-9._ -]", "_", filename) or "file"
        return self.client.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": self.bucket,
                "Key": self._key(key),
                "ResponseContentType": content_type,
                "ResponseContentDisposition": f'{disposition}; filename="{safe}"',
            },
            ExpiresIn=LINK_SECONDS,
        )

    def delete(self, key: str) -> None:
        self.client.delete_object(Bucket=self.bucket, Key=self._key(key))


def _s3_client() -> Any:
    import boto3

    settings = get_settings()
    return boto3.client(
        "s3",
        region_name=settings.s3_region or None,
        endpoint_url=settings.s3_endpoint_url or None,
        aws_access_key_id=settings.s3_access_key_id or None,
        aws_secret_access_key=settings.s3_secret_access_key or None,
    )


def current() -> Storage:
    """Where new files go: S3 when APP_S3_BUCKET is set, else APP_DATA_DIR."""
    return backend(S3 if get_settings().s3_bucket else LOCAL)


def backend(name: str) -> Storage:
    """The storage a stored file names (trans_stored_files.storage)."""
    settings = get_settings()
    if name == S3:
        if not settings.s3_bucket:
            raise ValueError("This file is in S3, and APP_S3_BUCKET isn't set.")
        return _s3(settings.s3_bucket, settings.s3_prefix)
    if name == LOCAL:
        return LocalStorage(Path(settings.data_dir))
    raise ValueError(f"Unknown storage: {name}")


@lru_cache(maxsize=4)
def _s3(bucket: str, prefix: str) -> S3Storage:
    return S3Storage(bucket, prefix, _s3_client())
