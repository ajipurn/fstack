"""The evals and their cases."""

import pytest
from fastapi.testclient import TestClient

from app.db.session import transaction
from app.features.evals.schemas import MAX_CASES

POLITE = {"kind": "judge", "value": "It is polite."}


def make(client: TestClient, **fields) -> dict:
    body = {"prompt_key": "rewrite", "name": "Tone", "checks": [POLITE], **fields}
    response = client.post("/api/evals", json=body)
    assert response.status_code == 201, response.text
    return response.json()


def upload(client: TestClient, item: dict, text: str | bytes):
    data = text.encode() if isinstance(text, str) else text
    return client.post(f"/api/uploads/evals/{item['id']}/cases?name=cases.csv", content=data)


def cases(client: TestClient, item: dict) -> list[dict]:
    return client.get(f"/api/evals/{item['id']}/cases").json()


def test_an_eval_belongs_to_a_prompt_and_shows_its_versions(client: TestClient) -> None:
    item = make(client, description="Rewrites keep their manners.")
    assert item["checks"] == [POLITE] and item["revision"] == 1
    [version] = item["prompt"]["versions"]
    assert version["id"] == item["prompt"]["active_version_id"]
    assert version["variables"] == ["tone", "text"]
    [row] = client.get("/api/evals").json()
    assert (row["name"], row["prompt_name"], row["cases"], row["runs"]) == ("Tone", "Rewrite", 0, 0)
    body = {"prompt_key": "gone", "name": "x"}
    assert client.post("/api/evals", json=body).status_code == 404


def test_editing_an_eval_takes_the_revision_it_was_read_at(client: TestClient) -> None:
    item = make(client)
    body = {"name": "Manners", "checks": [{"kind": "equals"}], "revision": 1}
    saved = client.put(f"/api/evals/{item['id']}", json=body).json()
    assert (saved["name"], saved["revision"]) == ("Manners", 2)
    assert saved["checks"] == [{"kind": "equals", "value": ""}]
    assert client.put(f"/api/evals/{item['id']}", json=body).status_code == 409


def test_a_prompt_with_an_eval_cant_be_deleted_and_neither_can_the_judges(
    client: TestClient, models
) -> None:
    item = make(client)
    used = client.get("/api/prompts/rewrite").json()["used_by"]
    assert used == [{"label": "Eval Tone", "href": f"/evals/{item['id']}"}]
    assert client.delete("/api/prompts/rewrite").status_code == 409
    assert client.delete("/api/prompts/eval-judge").status_code == 409
    assert client.delete(f"/api/evals/{item['id']}").status_code == 204
    assert client.delete("/api/prompts/rewrite").status_code == 204


def test_cases_keep_their_texts_as_given_and_their_order(client: TestClient) -> None:
    item = make(client)
    url = f"/api/evals/{item['id']}/cases"
    long = "  two spaces first" + "x" * 500
    first = client.post(url, json={"name": "a", "variables": {"text": long}}).json()
    second = client.post(url, json={"variables": {"text": "b"}, "expected": "B"}).json()
    assert first["variables"]["text"] == long
    listed = cases(client, item)
    assert [case["position"] for case in listed] == [1, 2]
    assert listed[0]["variables"]["text"] == long[:200]
    changed = {"name": "b", "variables": {"text": "c"}, "expected": ""}
    assert client.put(f"{url}/{second['id']}", json=changed).json()["variables"] == {"text": "c"}
    client.post(f"{url}/delete", json={"ids": [first["id"]]})
    assert [case["name"] for case in cases(client, item)] == ["b"]
    # The next one comes last, never in a deleted one's place.
    assert client.post(url, json={"variables": {}}).json()["position"] == 3
    other = make(client, name="Other")
    assert client.get(f"/api/evals/{other['id']}/cases/{second['id']}").status_code == 404
    assert client.post(url, json={"variables": {"Not a name": ""}}).status_code == 422


@pytest.mark.parametrize("mark", [",", ";", "\t"])
def test_a_file_adds_its_cases(client: TestClient, mark: str) -> None:
    item = make(client)
    rows = [
        ["text", "tone", "Expected answer", "Case name"],
        ['"Hi, you;\nthere ""friend"""', "formal", "Good day", "greeting"],
        ["Bye", "casual", "", ""],
        ["", "", "", ""],
    ]
    text = "\r\n".join(mark.join(row) for row in rows)
    response = upload(client, item, "\ufeff" + text)
    assert response.status_code == 201 and response.json() == {"added": 2}
    first, second = cases(client, item)
    assert first["variables"] == {"text": 'Hi, you;\nthere "friend"', "tone": "formal"}
    assert (first["name"], first["expected"]) == ("greeting", "Good day")
    assert second["variables"] == {"text": "Bye", "tone": "casual"}


@pytest.mark.parametrize(
    ("text", "said"),
    [
        ("text,tone\n", "no cases"),
        ("", "no cases"),
        ("text,tine\nHi,formal\n", "tine"),
        ("text,text\nHi,Hi\n", "same name"),
        ("text,tone\nHi,formal\nHi,formal,more\n", "Case 2 has more cells"),
        ("text,tone\nHi,fo\xefrmal\n".encode("cp1252"), "CSV UTF-8"),
        (f"text,tone\n{'x' * 100_001},formal\n", "too long"),
        (f"text,tone\n{'x' * 200_000},formal\n", "isn't CSV"),
        ('text,tone\nHi,formal\n"Hi,formal\nHi,formal\n', "isn't CSV at line 4"),
        ('text,tone\n"Hi" he said,formal\n', "isn't CSV at line 2"),
        ("text\n" + "Hi\n" * (MAX_CASES + 1), "500 cases at most"),
    ],
)
def test_a_file_that_is_off_adds_nothing_and_says_why(
    client: TestClient, text: str | bytes, said: str
) -> None:
    item = make(client)
    response = upload(client, item, text)
    assert response.status_code == 422 and said in response.json()["detail"]
    assert cases(client, item) == []


def test_deleting_an_eval_takes_its_cases(client: TestClient, database: str) -> None:
    item = make(client)
    upload(client, item, "text,tone\nHi,formal\n")
    assert client.delete(f"/api/evals/{item['id']}").status_code == 204
    assert client.get(f"/api/evals/{item['id']}").status_code == 404
    with transaction(database) as db:
        assert db.execute("SELECT COUNT(*) AS n FROM master_eval_cases").scalar() == 0
