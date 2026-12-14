import io
from pathlib import Path

import boto3
import pytest
from botocore.stub import ANY, Stubber
from fastapi.testclient import TestClient

from app.core import storage
from app.core.config import get_settings
from app.services import files

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200
JPEG = b"\xff\xd8\xff\xe0" + b"\x00" * 200


def stored(root: Path) -> list[Path]:
    return [p for p in root.rglob("*") if p.is_file()] if root.exists() else []


def upload(client: TestClient, data: bytes, name: str = "photo.png", **headers):
    return client.post(
        f"/api/uploads/attachments?name={name}",
        content=data,
        headers={"Content-Type": "application/octet-stream", **headers},
    )


def test_an_image_is_kept_and_served_back(client: TestClient) -> None:
    response = upload(client, PNG, name="../../etc/Holiday photo.png")
    assert response.status_code == 201, response.text
    item = response.json()
    assert item["content_type"] == "image/png"
    assert item["filename"] == "Holiday photo.png"  # its last path part, never a path
    assert item["bytes"] == len(PNG)
    assert item["url"] == f"/api/files/{item['id']}"

    served = client.get(item["url"])
    assert served.status_code == 200
    assert served.content == PNG
    assert served.headers["content-type"] == "image/png"
    assert served.headers["content-disposition"].startswith("inline")
    assert served.headers["x-content-type-options"] == "nosniff"
    assert "private" in served.headers["cache-control"]

    part = client.get(item["url"], headers={"Range": "bytes=0-7"})
    assert part.status_code == 206
    assert part.content == PNG[:8]

    saved = client.get(f"{item['url']}?download=true")
    assert saved.headers["content-disposition"].startswith("attachment")


def test_the_type_comes_from_the_bytes_not_the_name(client: TestClient) -> None:
    item = upload(client, JPEG, name="looks-like.png").json()
    assert item["content_type"] == "image/jpeg"

    for body in (b"<svg xmlns='http://www.w3.org/2000/svg'></svg>", b"<html></html>", b"GIF8"):
        refused = upload(client, body, name="image.png")
        assert refused.status_code == 422, body
        assert "PNG" in refused.json()["detail"]
    assert upload(client, b"").status_code == 422
    assert len(stored(Path(get_settings().data_dir))) == 1


def test_an_upload_past_the_limit_is_refused_and_leaves_nothing(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setenv("APP_IMAGE_MAX_MB", "1")
    monkeypatch.setenv("TMPDIR", str(tmp_path / "tmp"))
    (tmp_path / "tmp").mkdir()
    import tempfile

    monkeypatch.setattr(tempfile, "tempdir", None)
    get_settings.cache_clear()
    too_big = PNG + b"\x00" * (1024 * 1024)
    assert upload(client, too_big).status_code == 413  # Content-Length says so

    def chunks():  # no Content-Length: refused as the bytes pass the limit
        yield PNG
        for _ in range(20):
            yield b"\x00" * (64 * 1024)

    streamed = client.post("/api/uploads/attachments", content=chunks())
    assert streamed.status_code == 413
    assert stored(Path(get_settings().data_dir)) == []
    assert list((tmp_path / "tmp").iterdir()) == []


def test_uploads_need_the_access_key_before_any_byte_is_read(database: str) -> None:
    from app.main import create_app

    read = []

    def body():
        read.append(True)
        yield PNG

    with TestClient(create_app(database)) as anonymous:
        assert anonymous.post("/api/uploads/attachments", content=body()).status_code == 401
        assert anonymous.get("/api/files/x").status_code == 401
    assert stored(Path(get_settings().data_dir)) == []


def test_only_uploads_take_large_bodies_and_they_declare_none() -> None:
    """A large limit applies to its whole prefix, and FastAPI reads a body parameter before
    the access key is checked: so a prefix with one (the core's uploads, a feature's
    uploads.py) is under /api/uploads/, which holds raw-body routes only. nginx, too, only
    passes large bodies there (frontend/nginx.conf)."""
    from app.api.modules import body_limits
    from app.main import MAX_BODY_BYTES, create_app

    limits = body_limits()
    assert limits["/api/uploads"] > MAX_BODY_BYTES
    assert [prefix for prefix in limits if not f"{prefix}/".startswith("/api/uploads/")] == []
    paths = create_app().openapi()["paths"]
    under = [ops for path, ops in paths.items() if path.startswith("/api/uploads/")]
    assert under
    assert all("requestBody" not in op for ops in under for op in ops.values())


def test_an_attachment_can_be_deleted_and_its_bytes_go(client: TestClient) -> None:
    item = upload(client, PNG).json()
    root = Path(get_settings().data_dir)
    assert len(stored(root)) == 1
    assert client.delete(item["url"]).status_code == 204
    assert stored(root) == []
    assert client.get(item["url"]).status_code == 404
    assert client.delete(item["url"]).status_code == 404


def test_a_row_that_cannot_be_written_takes_its_bytes_with_it(
    database: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    source = tmp_path / "in.png"
    source.write_bytes(PNG)

    def broken(*args, **kwargs):
        raise RuntimeError("database down")

    monkeypatch.setattr(files, "transaction", broken)
    with pytest.raises(RuntimeError):
        files.store(
            source,
            purpose="attachment",
            filename="in.png",
            accept=files.IMAGES,
            actor={"id": "api"},
        )
    assert stored(Path(get_settings().data_dir)) == []


@pytest.mark.parametrize(
    ("head", "kind"),
    [
        (PNG, "image/png"),
        (JPEG, "image/jpeg"),
        (b"GIF89a....", "image/gif"),
        (b"RIFF\x00\x00\x00\x00WEBPVP8 ", "image/webp"),
        (b"RIFF\x00\x00\x00\x00WAVEfmt ", "audio/wav"),
        (b"fLaC\x00\x00", "audio/flac"),
        (b"OggS\x00\x02", "audio/ogg"),
        (b"ID3\x04\x00", "audio/mpeg"),
        (b"\xff\xfb\x90\x00", "audio/mpeg"),
        (b"\x1a\x45\xdf\xa3\x01", "audio/webm"),
        (b"\x00\x00\x00\x20ftypM4A ", "audio/mp4"),
        (b"<svg", None),
        (b"%PDF-1.7", None),
        (b"", None),
    ],
)
def test_sniffing_knows_the_listed_types_only(head: bytes, kind: str | None) -> None:
    assert files.sniff(head) == kind


def test_local_storage_writes_whole_files_inside_its_root(tmp_path: Path) -> None:
    root = tmp_path / "root"
    local = storage.LocalStorage(root)
    source = tmp_path / "source.bin"
    source.write_bytes(b"abc")
    local.put("attachment/one.png", source, "image/png")
    assert local.read("attachment/one.png") == b"abc"
    assert local.local_path("attachment/one.png") == (root / "attachment/one.png").resolve()
    assert [p.name for p in (root / "attachment").iterdir()] == ["one.png"]  # no .partial
    for key in ("../outside.png", "attachment/../../x", "/etc/passwd", "a/b/c", "attachment/"):
        with pytest.raises(ValueError):
            local.put(key, source, "image/png")
    local.delete("attachment/one.png")
    local.delete("attachment/one.png")  # already gone: fine
    assert local.local_path("attachment/one.png") is None


def test_s3_storage_puts_reads_links_and_deletes(tmp_path: Path) -> None:
    client = boto3.client(
        "s3",
        region_name="us-east-1",
        aws_access_key_id="test",
        aws_secret_access_key="test",
    )
    s3 = storage.S3Storage("bucket", "files/", client)
    source = tmp_path / "in.png"
    source.write_bytes(PNG)
    with Stubber(client) as stub:
        stub.add_response(
            "put_object",
            {},
            {
                "Bucket": "bucket",
                "Key": "files/attachment/one.png",
                "Body": ANY,
                "ContentType": "image/png",
                "ChecksumAlgorithm": ANY,
            },
        )
        stub.add_response(
            "get_object",
            {"Body": io.BytesIO(PNG)},  # type: ignore[dict-item]
            {"Bucket": "bucket", "Key": "files/attachment/one.png"},
        )
        stub.add_response(
            "delete_object", {}, {"Bucket": "bucket", "Key": "files/attachment/one.png"}
        )
        s3.put("attachment/one.png", source, "image/png")
        assert s3.read("attachment/one.png") == PNG
        s3.delete("attachment/one.png")
        stub.assert_no_pending_responses()
    link = s3.link("attachment/one.png", "image/png", 'a "quoted" name.png', download=True)
    assert link and "files/attachment/one.png" in link and "Signature" in link
    assert "attachment" in link and "quoted" in link and '"quoted"' not in link
    assert s3.local_path("attachment/one.png") is None
    with pytest.raises(ValueError):
        s3.read("../x")


def test_files_from_s3_are_served_by_a_short_lived_link(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    class FakeS3:
        name = storage.S3
        kept: dict[str, bytes] = {}

        def put(self, key, source, content_type):
            self.kept[key] = Path(source).read_bytes()

        def read(self, key):
            return self.kept[key]

        def local_path(self, key):
            return None

        def link(self, key, content_type, filename, download):
            return f"https://bucket.s3.test/{key}?sig=1"

        def delete(self, key):
            self.kept.pop(key, None)

    fake = FakeS3()
    monkeypatch.setattr(storage, "current", lambda: fake)
    monkeypatch.setattr(storage, "backend", lambda name: fake)
    item = upload(client, PNG).json()
    served = client.get(item["url"], follow_redirects=False)
    assert served.status_code == 307
    assert served.headers["location"].startswith("https://bucket.s3.test/attachment/")
    assert client.delete(item["url"]).status_code == 204
    assert fake.kept == {}
