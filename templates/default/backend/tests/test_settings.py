from fastapi.testclient import TestClient

from app.db.session import transaction
from app.services import audit

DEFAULTS = {
    "nav_position": "side",
    "accent": "project",
    "density": "compact",
    "radius": "medium",
    "scale": 95,
    "timezone": "Asia/Jakarta",
}


def test_settings_start_at_their_defaults(client: TestClient) -> None:
    response = client.get("/api/settings")
    assert response.status_code == 200
    assert response.json() == DEFAULTS


def test_nav_position_is_saved_for_the_workspace(client: TestClient, database: str) -> None:
    response = client.put("/api/settings", json={"nav_position": "top"})
    assert response.status_code == 200, response.text
    assert response.json()["nav_position"] == "top"
    assert client.get("/api/settings").json()["nav_position"] == "top"

    # Saved again (an update, not a second row), and a no-op is not audited.
    assert (
        client.put("/api/settings", json={"nav_position": "side"}).json()["nav_position"] == "side"
    )
    assert client.put("/api/settings", json={"nav_position": "side"}).status_code == 200
    with transaction(database, write=False) as db:
        rows = db.execute("SELECT `key`, updated_by FROM sys_settings").fetchall()
        events = audit.recent(db, "setting:nav_position")
    assert [(r["key"], r["updated_by"]) for r in rows] == [("nav_position", "dashboard")]
    assert [e["action"] for e in events] == ["setting.updated", "setting.updated"]


def test_an_empty_update_changes_nothing(client: TestClient) -> None:
    assert client.put("/api/settings", json={}).json() == DEFAULTS


def test_the_appearance_is_saved_for_the_workspace(client: TestClient) -> None:
    look = {"accent": "jade", "density": "comfortable", "radius": "full", "scale": 105}
    response = client.put("/api/settings", json=look)
    assert response.status_code == 200, response.text
    assert client.get("/api/settings").json() == {**DEFAULTS, **look}
    # One field at a time keeps the others.
    assert client.put("/api/settings", json={"scale": 90}).json() == {
        **DEFAULTS,
        **look,
        "scale": 90,
    }


def test_unknown_values_and_fields_are_refused(client: TestClient) -> None:
    assert client.put("/api/settings", json={"nav_position": "bottom"}).status_code == 422
    for bad in ({"accent": "purple"}, {"density": "tight"}, {"radius": "huge"}, {"scale": 97}):
        assert client.put("/api/settings", json=bad).status_code == 422, bad
    assert client.put("/api/settings", json={"color": "red"}).status_code == 422


def test_the_time_zone_is_any_iana_zone(client: TestClient) -> None:
    saved = client.put("/api/settings", json={"timezone": "Europe/Amsterdam"})
    assert saved.status_code == 200, saved.text
    assert client.get("/api/settings").json()["timezone"] == "Europe/Amsterdam"
    for bad in ("Jakarta", "Mars/Olympus", "+07:00", ""):
        refused = client.put("/api/settings", json={"timezone": bad})
        assert refused.status_code == 422, bad
    assert "IANA" in str(client.put("/api/settings", json={"timezone": "Jakarta"}).json())


def test_settings_need_a_session(client: TestClient) -> None:
    client.cookies.clear()
    assert client.get("/api/settings").status_code == 401
