"""Fixtures of the narratives tests. A test module takes them with
`pytest_plugins = ("tests.narrative_fixtures",)`, and never imports this module itself (pytest
loads it as a plugin)."""

from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from tests.conftest import ACCESS_KEY
from tests.narrative_workbooks import LIBRARY, ROSTER, ok, upload, xlsx


@pytest.fixture()
def api(any_database: str) -> Iterator[TestClient]:
    """Signed in to an app on SQLite, and on MySQL too with TEST_DATABASE_URL."""
    from app.main import create_app

    with TestClient(create_app(any_database)) as client:
        response = client.post("/api/auth/login", json={"key": ACCESS_KEY})
        assert response.status_code == 200, response.text
        client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        yield client


@pytest.fixture()
def loaded(api: TestClient) -> TestClient:
    """The library and the roster imported."""
    ok(upload(api, "/api/narratives/library", xlsx(LIBRARY)))
    ok(upload(api, "/api/narratives/participants/import", xlsx(ROSTER)))
    return api
