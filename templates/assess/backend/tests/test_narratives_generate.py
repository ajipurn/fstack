"""Report narratives, generation (app/services/narratives): the output language, the plan
and preview, runs of the `narrative.generate` job against the fake provider, review
(edit, restore, approve, withdraw, staleness) and export."""

import io
import json
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.cli import narrative_example
from app.db.session import transaction
from app.services import jobs, prompts
from app.services.narratives import example, export, library, participants, ratings
from app.workers import handlers
from app.workers.worker import process_one
from tests.conftest import FakeOpenAI, add_provider
from tests.narrative_workbooks import REVIEWER, ok, refused, upload

pytest_plugins = ("tests.narrative_fixtures",)

BACKEND = Path(__file__).resolve().parents[1]
ACTOR = {"id": "dashboard"}
LEVEL = example.LEVEL
RUNS = "/api/narratives/runs"
TEXT = "They keep the work moving and help colleagues settle on a shared plan in good time."
LISTS = {
    "strengths": {"+": "strengths", "/": "strengths"},
    "development": {"-": "development", "/": "strengths"},
    "advice": {"-": "advice"},
    "competency_summary": {"+": "strengths", "/": "strengths", "-": "development"},
}
# P-001: 2 strengths, 1 development, 1 advice, 3 summaries, the executive summary.
# P-006: 2 strengths, 2 summaries (SOLVE isn't rated), the executive summary.
CALLS = {"P-001": 8, "P-006": 5}


def rows(client: TestClient, sql: str, values: tuple = ()) -> list[dict]:
    with transaction(client.app.state.database_url) as db:
        return [dict(row) for row in db.execute(sql, values).fetchall()]


def answer(payload: dict[str, Any], text: str = TEXT) -> dict[str, Any]:
    """A valid answer to a payload: every key action under item 1 of the list its mark
    takes."""
    if payload["section"] == "executive_summary":
        return {"paragraphs": [text, text, text]}
    used: dict[str, list[str]] = {}
    for action in payload["key_actions"] if payload["key_actions"] != "none" else []:
        used.setdefault(LISTS[payload["section"]][action["mark"]], []).append(action["code"])
    return {
        "used_items": [
            {"list": name, "item": 1, "key_actions": codes} for name, codes in used.items()
        ],
        "paragraph": text,
    }


class Writer:
    """Answers the fake provider's narrative requests; `reply(payload, n)` may replace the
    answer to the n-th one (from 1), `hook(n)` runs before it."""

    def __init__(self, fake: FakeOpenAI) -> None:
        self.fake = fake
        self.count = 0
        self.payloads: list[dict[str, Any]] = []
        self.reply: Callable[[dict[str, Any], int], dict[str, Any] | None] = lambda p, n: None
        self.hook: Callable[[int], None] = lambda n: None
        self.lock = threading.Lock()
        original = fake.handler

        def handler(request: httpx.Request) -> httpx.Response:
            with self.lock:
                body = json.loads(request.content) if request.method == "POST" else {}
                user = next(
                    (m["content"] for m in body.get("messages", []) if m["role"] == "user"), ""
                )
                if "Narrative input:" in user:
                    self.count += 1
                    payload = json.loads(user.split("Narrative input:", 1)[1])
                    self.payloads.append(payload)
                    self.hook(self.count)
                    found = self.reply(payload, self.count) or answer(payload)
                    fake.replies.insert(0, json.dumps(found))
                return original(request)

        fake.handler = handler


@pytest.fixture()
def ready(api: TestClient, fake_openai: FakeOpenAI) -> dict[str, Any]:
    """The example loaded, the narrative prompts seeded, a provider: ready to generate."""
    url = api.app.state.database_url
    with transaction(url) as db:
        library.import_workbook(db, ACTOR, example.library_workbook(), filename="l.xlsx", by="t")
        participants.import_workbook(
            db, ACTOR, example.roster_workbook(), filename="r.xlsx", by="t"
        )
        ratings.import_workbook(db, ACTOR, example.ratings_workbook(), filename="x.xlsx", by="t")
        prompts.sync_files(db, BACKEND / "prompts")
    ids = {row["ref"]: row["id"] for row in ok(api.get("/api/narratives/participants"))}
    provider = add_provider(api)
    return {
        "api": api,
        "url": url,
        "ids": ids,
        "provider": provider,
        "writer": Writer(fake_openai),
        "fake": fake_openai,
    }


def queue(ready: dict[str, Any], *refs: str, concurrency: int = 1, **extra: Any):
    body = {
        "level": LEVEL,
        "participant_ids": [ready["ids"][ref] for ref in refs],
        "provider_id": ready["provider"]["id"],
        "model": "gpt-test-mini",
        "concurrency": concurrency,
        "reviewer": REVIEWER,
        **extra,
    }
    return ready["api"].post(RUNS, json=body)


def run_job(ready: dict[str, Any]) -> None:
    assert process_one(ready["url"])


def plan(ready: dict[str, Any], ref: str) -> dict[str, Any]:
    return ok(ready["api"].get(f"/api/narratives/participants/{ready['ids'][ref]}/narrative"))


def audit(ready: dict[str, Any], action: str) -> list[dict]:
    found = rows(
        ready["api"],
        "SELECT detail FROM sys_audit_events WHERE action=? ORDER BY created_at",
        (action,),
    )
    return [json.loads(row["detail"]) for row in found]


# ── settings, plan and preview ───────────────────────────────────────────────


def test_the_output_language_is_a_setting_of_its_own(api: TestClient) -> None:
    assert ok(api.get("/api/narratives/settings"))["language"] == "en"
    put = {"language": "id", "reviewer": REVIEWER}
    found = ok(api.put("/api/narratives/settings", json=put))
    assert found["language"] == "id"
    assert [x["code"] for x in found["languages"]] == ["en", "id"]
    assert refused(api.put("/api/narratives/settings", json={**put, "language": "fr"}))
    ok(api.put("/api/narratives/settings", json=put))  # unchanged: not audited again
    assert (
        len(
            rows(
                api,
                "SELECT 1 FROM sys_audit_events WHERE action=?",
                ("narrative.settings_updated",),
            )
        )
        == 1
    )
    assert ok(api.get("/api/settings")) == {"nav_position": "top"}  # the core's are untouched


def test_the_plan_shows_the_ranking_sections_and_issues(ready: dict[str, Any]) -> None:
    found = plan(ready, "P-006")
    assert found["skip"] is None and found["calls"] == 5
    assert [
        (r["code"], r["role"], r["decided_by"], r["rating_label"])
        for r in found["ranking"]["order"]
    ] == [
        ("PLAN", "strength", None, "Developing"),
        ("TEAM", "strength", "rating", "Proficient"),
        ("SOLVE", None, None, "not rated"),
    ]
    assert found["category"]["label"] == "Proficient" and found["category"]["mean"] == 2.5
    assert [s["section"] for s in found["skipped"]] == ["development", "advice"]
    assert found["issues"] == ["unrated", "unmarked:SOLVE-1", "unmarked:SOLVE-2"]
    first = found["sections"][0]
    assert (first["section"], first["competency_code"], first["offered"]) == (
        "strengths",
        "TEAM",
        {"strengths": 3},
    )
    assert found["narratives"] == {"latest": None, "approved": None}
    preview = ok(ready["api"].get(f"/api/narratives/participants/{ready['ids']['P-006']}/preview"))
    assert [p["digest"] for p in preview["paragraphs"]] == [s["digest"] for s in found["sections"]]
    sent = json.dumps([p["payload"] for p in preview["paragraphs"]])
    assert "Finley" not in sent and "finley" not in sent and "P-006" not in sent


def test_the_example_shows_each_rule(api: TestClient) -> None:
    """The example the demo loads (docs/narratives.md §17): what each fictitious
    participant's plan shows."""
    narrative_example.main()
    found = {}
    for person in ok(api.get("/api/narratives/participants")):
        body = ok(api.get(f"/api/narratives/participants/{person['id']}/narrative"))
        decided = {row["code"]: row["decided_by"] for row in body["ranking"]["order"]}
        found[person["ref"]] = (
            [(code, decided[code]) for code in body["ranking"]["strengths"]],
            body["ranking"]["developments"],
            [s["section"] for s in body["skipped"]],
            body["category"]["label"],
            body["calls"],
        )
    assert found == {
        "P-001": ([("PLAN", "rating"), ("TEAM", None)], ["SOLVE"], [], "Proficient", 8),
        "P-002": ([("TEAM", "rating"), ("SOLVE", "rating")], ["PLAN"], [], "Proficient", 8),
        "P-003": (
            [("SOLVE", "rating"), ("PLAN", "mean_score")],
            [],
            ["development", "advice"],
            "Proficient",
            6,
        ),
        "P-004": ([("PLAN", "rating"), ("SOLVE", "rating")], ["TEAM"], [], "Proficient", 8),
        "P-005": (
            [("TEAM", "plus"), ("SOLVE", "rating")],
            [],
            ["development", "advice"],
            "Strong",
            6,
        ),
        "P-006": (
            [("TEAM", "rating"), ("PLAN", None)],
            [],
            ["development", "advice"],
            "Proficient",
            5,
        ),
    }


def test_a_participant_without_ratings_is_skipped_with_the_reason(ready: dict[str, Any]) -> None:
    api = ready["api"]
    added = ok(
        api.post(
            "/api/narratives/participants",
            json={"ref": "P-100", "name": "New Person", "level": LEVEL, "reviewer": REVIEWER},
        )
    )
    found = ok(api.get(f"/api/narratives/participants/{added['id']}/narrative"))
    assert found["skip"] == "None of their competencies is rated yet." and found["calls"] == 0
    board = ok(api.get("/api/narratives/summaries", params={"level": LEVEL}))
    assert board[added["id"]]["skip"] == found["skip"]
    assert board[ready["ids"]["P-001"]] == {
        "skip": None,
        "calls": 8,
        "latest": None,
        "approved": None,
        "active_run": None,
    }


# ── queueing ─────────────────────────────────────────────────────────────────


def test_a_run_is_refused_until_it_can_run(ready: dict[str, Any]) -> None:
    api = ready["api"]
    assert "No library has the level" in refused(queue(ready, "P-001", level="Nobody"))
    assert refused(queue(ready, "P-001", concurrency=17))
    ghost = {**ready, "ids": {"X": "no-such-id"}}
    assert "aren't at the Operations Lead level" in refused(queue(ghost, "X"), 404)
    # A prompt whose active version reads another variable is refused before queueing.
    with transaction(ready["url"]) as db:
        db.execute(
            "UPDATE master_prompt_versions SET user_template='{{payload}} {{name}}'"
            " WHERE prompt_key='narrative_advice'"
        )
    assert "narrative_advice prompt must use {{payload}}" in refused(queue(ready, "P-001"))
    with transaction(ready["url"]) as db:
        prompts.delete(db, ACTOR, "narrative_advice")
    assert "Add the narrative_advice prompt" in refused(queue(ready, "P-001"))
    assert rows(api, "SELECT id FROM trans_narrative_runs") == []


def test_one_run_per_level_is_queued_or_running(ready: dict[str, Any]) -> None:
    first = ok(queue(ready, "P-001", "P-002"))
    assert first["status"] == "queued" and first["created_by"] == REVIEWER
    assert set(first["prompts"]) == {
        "strengths",
        "development",
        "advice",
        "competency_summary",
        "executive_summary",
    }
    assert first["prompts"]["strengths"]["key"] == "narrative_strengths"
    assert (first["language"], first["concurrency"]) == ("en", 1)
    assert "already queued or running" in refused(queue(ready, "P-006"), 409)
    [active] = plan(ready, "P-001")["active_runs"]
    assert (active["id"], active["participants"]) == (first["id"], 2)  # Cancel stops both
    ok(ready["api"].post(f"{RUNS}/{first['id']}/cancel", json={"reviewer": REVIEWER}))
    assert ok(queue(ready, "P-006"))["status"] == "queued"
    assert [row["by"] for row in audit(ready, "narrative.run_queued")] == [REVIEWER, REVIEWER]
    assert len(audit(ready, "narrative.run_cancelled")) == 1


def test_a_note_that_names_the_participant_skips_them(ready: dict[str, Any]) -> None:
    """The competency summary sends a note as written, so one naming the participant
    keeps them from a run until it is rewritten: no call carries the name."""
    book = load_workbook(io.BytesIO(example.ratings_workbook()))
    sheet = book["Ratings"]
    header = [cell.value for cell in sheet[2]]
    row = next(r for r in sheet.iter_rows(min_row=3) if r[0].value == "P-001")
    row[header.index("SOLVE note")].value = "Fixed it, as AVERY  stone always does."
    out = io.BytesIO()
    book.save(out)
    ok(upload(ready["api"], "/api/narratives/ratings", out.getvalue(), "named.xlsx"))

    reason = (
        "The SOLVE note names the participant: rewrite it without their name, email or ref,"
        " and import the ratings again."
    )
    assert plan(ready, "P-001")["skip"] == reason
    pid = ready["ids"]["P-001"]
    assert ok(ready["api"].get(f"/api/narratives/participants/{pid}/preview"))["paragraphs"] == []
    board = ok(ready["api"].get("/api/narratives/summaries", params={"level": LEVEL}))
    assert board[pid]["skip"] == reason and board[pid]["calls"] == 0
    queued = ok(queue(ready, "P-001", "P-006"))
    run_job(ready)
    found = ok(ready["api"].get(f"{RUNS}/{queued['id']}"))
    assert found["counts"] == {"queued": 0, "succeeded": 1, "failed": 0, "skipped": 1}
    assert [(p["ref"], p["status"], p["reason"]) for p in found["participants"]] == [
        ("P-001", "skipped", reason),
        ("P-006", "succeeded", None),
    ]
    assert ready["writer"].count == CALLS["P-006"]
    assert "stone" not in json.dumps(ready["fake"].requests).casefold()


# ── the job ──────────────────────────────────────────────────────────────────


def test_a_run_writes_each_participant_with_one_correction(ready: dict[str, Any]) -> None:
    api, writer, fake = ready["api"], ready["writer"], ready["fake"]

    corrected = []

    def however_once(payload: dict, n: int) -> dict | None:
        """P-001's first strengths paragraph (PLAN, with + key actions) says "However"."""
        first = payload["section"] == "strengths" and payload["key_actions"][0]["mark"] == "+"
        if first and payload["competency"]["name"] == "Planning the Work" and not corrected:
            corrected.append(n)
            return answer(payload, f"However, {TEXT}")
        return None

    writer.reply = however_once
    queued = ok(queue(ready, "P-001", "P-006", concurrency=2))
    run_job(ready)
    found = ok(api.get(f"{RUNS}/{queued['id']}"))
    assert found["status"] == "succeeded", found
    assert found["counts"] == {"queued": 0, "succeeded": 2, "failed": 0, "skipped": 0}
    assert writer.count == CALLS["P-001"] + CALLS["P-006"] + 1  # one correction
    assert found["usage"]["calls"] == writer.count and found["usage"]["errors"] == 1
    assert found["progress"] == {"done": 2, "total": 2, "message": "2 written, 0 failed, 0 skipped"}
    sent = json.dumps(fake.requests)
    for secret in ("Avery Stone", "avery.stone@example.com", "P-001", ready["ids"]["P-001"]):
        assert secret not in sent
    assert {p["language"] for p in writer.payloads} == {"English"}

    view = plan(ready, "P-001")
    latest = view["narratives"]["latest"]
    assert latest["status"] == "draft" and not latest["stale"] and latest["revision"] == 1
    assert [(p["section"], p["slot"], p["competency_code"]) for p in latest["paragraphs"]] == [
        ("strengths", 1, "PLAN"),
        ("strengths", 2, "TEAM"),
        ("development", 1, "SOLVE"),
        ("advice", 1, "SOLVE"),
        ("competency_summary", 1, "PLAN"),
        ("competency_summary", 2, "TEAM"),
        ("competency_summary", 3, "SOLVE"),
        ("executive_summary", 1, None),
    ]
    strengths = latest["paragraphs"][0]
    assert strengths["calls"] == 2 and strengths["text"] == TEXT  # the corrected answer
    assert strengths["points"] == [
        {
            "point_no": 1,
            "mark": "+",
            "list": "strengths",
            "item_no": 1,
            "text": example.ITEMS["PLAN"]["strengths"][0],
            "key_actions": [
                {"code": "PLAN-1", "activity": "setting the team's priorities for the week"},
                {"code": "PLAN-2", "activity": "assigning people and equipment to tasks"},
                {"code": "PLAN-3", "activity": "checking progress against the schedule"},
            ],
        }
    ]
    development = latest["paragraphs"][2]
    assert [(p["mark"], p["list"]) for p in development["points"]] == [("-", "development")]
    assert latest["paragraphs"][-1]["text"] == f"{TEXT}\n\n{TEXT}\n\n{TEXT}"
    assert latest["inputs"]["category"] == {"score": 3, "label": "Proficient"}
    assert latest["inputs"]["ranking"]["rule"] == "ranking@1"
    calls = rows(
        api, "SELECT DISTINCT job_id FROM trans_llm_calls WHERE prompt_key LIKE 'narrative_%'"
    )
    assert calls == [{"job_id": queued["job_id"]}]
    board = ok(api.get("/api/narratives/summaries"))[ready["ids"]["P-001"]]
    assert board["latest"]["id"] == latest["id"] and board["latest"]["stale"] is False


def test_a_stopped_run_saves_nothing_more_and_retry_finishes_it(ready: dict[str, Any]) -> None:
    api, writer = ready["api"], ready["writer"]
    queued = ok(queue(ready, "P-001", "P-006"))

    def cancel_on_first(n: int) -> None:
        if n == 1:
            with transaction(ready["url"]) as db:
                jobs.cancel(db, queued["job_id"])

    writer.hook = cancel_on_first
    run_job(ready)
    found = ok(api.get(f"{RUNS}/{queued['id']}"))
    assert found["status"] == "cancelled" and not found["stopping"]
    assert found["counts"]["queued"] == 2  # P-001's paragraphs came back, and weren't saved
    assert writer.count == CALLS["P-001"]  # and P-006 was never started
    assert rows(api, "SELECT id FROM trans_narratives") == []

    writer.hook = lambda n: None
    again = ok(api.post(f"{RUNS}/{queued['id']}/retry", json={"reviewer": REVIEWER}))
    assert again["status"] == "queued" and again["job_id"] == queued["job_id"]
    run_job(ready)
    found = ok(api.get(f"{RUNS}/{queued['id']}"))
    assert found["status"] == "succeeded" and found["counts"]["succeeded"] == 2
    assert writer.count == 2 * CALLS["P-001"] + CALLS["P-006"]


def test_retry_runs_only_the_failed_participants(ready: dict[str, Any]) -> None:
    api, writer = ready["api"], ready["writer"]
    # P-001 goes first (ref order): its first paragraph has a digit, and again when corrected.
    writer.reply = lambda payload, n: answer(payload, f"{TEXT} 2") if n <= 2 else None
    queued = ok(queue(ready, "P-001", "P-006"))
    run_job(ready)
    found = ok(api.get(f"{RUNS}/{queued['id']}"))
    assert found["status"] == "failed" and "1 of 2 participants failed" in found["error"]
    failed = {p["ref"]: p for p in found["participants"]}
    assert failed["P-001"]["status"] == "failed" and "digits" in failed["P-001"]["reason"]
    assert failed["P-006"]["status"] == "succeeded"
    assert writer.count == 2 + CALLS["P-006"]
    assert plan(ready, "P-001")["last_problem"]["status"] == "failed"

    ok(api.post(f"{RUNS}/{queued['id']}/retry", json={"reviewer": REVIEWER}))
    run_job(ready)
    found = ok(api.get(f"{RUNS}/{queued['id']}"))
    assert found["status"] == "succeeded"
    assert found["counts"] == {"queued": 0, "succeeded": 2, "failed": 0, "skipped": 0}
    assert writer.count == 2 + CALLS["P-006"] + CALLS["P-001"]  # P-006 wasn't written again
    assert len(rows(api, "SELECT id FROM trans_narratives")) == 2
    assert plan(ready, "P-001")["last_problem"] is None
    assert found["usage"]["calls"] == writer.count
    assert audit(ready, "narrative.run_retried") == [{"by": REVIEWER, "participants": 1}]


def test_a_job_that_doesnt_own_its_run_fails(ready: dict[str, Any]) -> None:
    api = ready["api"]
    assert "narrative.generate" in handlers.registered().handlers
    assert "queue narratives" in refused(
        api.post("/api/jobs", json={"kind": "narrative.generate", "payload": {"run": "x"}})
    )
    queued = ok(queue(ready, "P-006"))
    ok(api.post(f"{RUNS}/{queued['id']}/cancel", json={"reviewer": REVIEWER}))
    stray = ok(
        api.post(
            "/api/jobs", json={"kind": "narrative.generate", "payload": {"run_id": queued["id"]}}
        )
    )
    run_job(ready)
    found = ok(api.get(f"/api/jobs/{stray['id']}"))
    assert found["status"] == "failed" and "doesn't run that narrative run" in found["error"]
    assert ready["writer"].count == 0


# ── review ───────────────────────────────────────────────────────────────────


@pytest.fixture()
def generated(ready: dict[str, Any]) -> dict[str, Any]:
    """P-001 and P-006 written."""
    ok(queue(ready, "P-001", "P-006"))
    run_job(ready)
    return ready


def approval(ready: dict[str, Any], narrative_id: str, **body: Any):
    return ready["api"].put(
        f"/api/narratives/narratives/{narrative_id}/approval",
        json={"approved": True, "reviewer": REVIEWER, **body},
    )


def test_a_paragraph_is_edited_and_restored(generated: dict[str, Any]) -> None:
    api = generated["api"]
    latest = plan(generated, "P-001")["narratives"]["latest"]
    path = f"/api/narratives/narratives/{latest['id']}/paragraphs/strengths/1"
    body = {"text": "  They set\nclear priorities.  ", "revision": 1, "reviewer": REVIEWER}
    assert ok(api.put(path, json=body)) == {"id": latest["id"], "revision": 2}
    assert "changed since you opened it" in refused(api.put(path, json=body), 409)
    first = plan(generated, "P-001")["narratives"]["latest"]["paragraphs"][0]
    assert (first["text"], first["paragraph"], first["edited_by"]) == (
        "They set clear priorities.",
        TEXT,
        REVIEWER,
    )
    executive = f"/api/narratives/narratives/{latest['id']}/paragraphs/executive_summary/1"
    ok(api.put(executive, json={**body, "text": "One.\n\n  Two\nthree.\n\n\nFour.", "revision": 2}))
    summary = plan(generated, "P-001")["narratives"]["latest"]["paragraphs"][-1]
    assert summary["text"] == "One.\n\nTwo three.\n\nFour."
    ok(api.put(path, json={**body, "text": None, "revision": 3}))  # Restore
    first = plan(generated, "P-001")["narratives"]["latest"]["paragraphs"][0]
    assert first["edited"] is None and first["text"] == TEXT
    assert refused(
        api.put(path.replace("strengths/1", "strengths/9"), json={**body, "revision": 4}), 404
    )
    assert refused(api.put(path.replace("strengths/1", "tone/1"), json={**body, "revision": 4}))
    assert [row["section"] for row in audit(generated, "narrative.paragraph_edited")] == [
        "strengths",
        "executive_summary",
    ]
    assert len(audit(generated, "narrative.paragraph_restored")) == 1


def test_approval_needs_the_current_revision_and_the_latest_narrative(
    generated: dict[str, Any],
) -> None:
    api = generated["api"]
    first = plan(generated, "P-001")["narratives"]["latest"]
    assert "changed since you opened it" in refused(
        approval(generated, first["id"], revision=2), 409
    )
    assert ok(approval(generated, first["id"], revision=1)) == {
        "id": first["id"],
        "status": "approved",
        "revision": 2,
    }
    view = plan(generated, "P-001")["narratives"]
    assert view["latest"]["status"] == "approved" and view["approved"]["approved_by"] == REVIEWER
    # Regenerating is a new run for the one participant; its narrative is the latest one.
    ok(queue(generated, "P-001"))
    run_job(generated)
    view = plan(generated, "P-001")["narratives"]
    assert view["latest"]["id"] != first["id"] and view["approved"]["id"] == first["id"]
    assert "A newer narrative exists" in refused(approval(generated, first["id"], revision=2), 409)
    ok(approval(generated, view["latest"]["id"], revision=1))
    view = plan(generated, "P-001")["narratives"]
    assert view["approved"]["id"] == view["latest"]["id"]  # the old approval was withdrawn
    assert rows(api, "SELECT status FROM trans_narratives WHERE id=?", (first["id"],)) == [
        {"status": "draft"}
    ]
    withdraw = approval(generated, view["latest"]["id"], revision=2, approved=False)
    assert ok(withdraw)["status"] == "draft"
    assert "isn't approved" in refused(
        approval(generated, view["latest"]["id"], revision=3, approved=False), 409
    )
    latest, pid = view["latest"]["id"], generated["ids"]["P-001"]
    approvals = audit(generated, "narrative.approved")
    assert [(a["replaced"], a["stale"]) for a in approvals] == [(None, False), (first["id"], False)]
    assert audit(generated, "narrative.approval_withdrawn") == [
        {"by": REVIEWER, "participant_id": pid, "replaced_by": latest},  # by approving another
        {"by": REVIEWER, "participant_id": pid},  # by withdrawing
    ]


def test_changed_inputs_make_a_narrative_stale(generated: dict[str, Any]) -> None:
    api, ids = generated["api"], generated["ids"]
    latest = plan(generated, "P-006")["narratives"]["latest"]
    ok(api.put("/api/narratives/settings", json={"language": "id", "reviewer": REVIEWER}))
    view = plan(generated, "P-006")["narratives"]["latest"]
    assert view["stale"] and not view["inputs_changed"]
    assert all(p["stale"] for p in view["paragraphs"])  # each one's input names the language
    ok(api.put("/api/narratives/settings", json={"language": "en", "reviewer": REVIEWER}))
    assert not plan(generated, "P-006")["narratives"]["latest"]["stale"]
    with transaction(generated["url"]) as db:
        db.execute(
            "UPDATE trans_key_action_marks SET score=4.0 WHERE participant_id=?"
            " AND key_action_code='TEAM-2'",
            (ids["P-006"],),
        )
        ratings.refresh(db, [ids["P-006"]])
    view = plan(generated, "P-006")["narratives"]["latest"]
    assert view["stale"] and view["inputs_changed"]
    board = ok(api.get("/api/narratives/summaries"))[ids["P-006"]]
    assert board["latest"]["stale"] is True
    assert "Its inputs changed" in refused(approval(generated, latest["id"], revision=1), 409)
    ok(approval(generated, latest["id"], revision=1, acknowledge_stale=True))
    assert audit(generated, "narrative.approved")[-1]["stale"] is True


# ── export ───────────────────────────────────────────────────────────────────


def sheet(content: bytes, title: str) -> list[list[Any]]:
    book = load_workbook(io.BytesIO(content))
    return [[cell.value for cell in row] for row in book[title].iter_rows()]


def test_the_export_round_trips_as_strings(generated: dict[str, Any]) -> None:
    api = generated["api"]
    first = plan(generated, "P-001")["narratives"]["latest"]
    path = f"/api/narratives/narratives/{first['id']}/paragraphs/strengths/1"
    formula = '=HYPERLINK("http://example.com","x")'
    ok(api.put(path, json={"text": formula, "revision": 1, "reviewer": REVIEWER}))
    ok(approval(generated, first["id"], revision=2))
    response = api.post("/api/narratives/export", json={"level": LEVEL})
    assert response.status_code == 200, response.text
    assert response.headers["content-disposition"] == (
        'attachment; filename="narratives-Operations-Lead-approved.xlsx"'
    )
    summary = sheet(response.content, "Summary")
    header = summary[0]
    assert header[:7] == [
        "Ref",
        "Name",
        "Status",
        "Generated at",
        "Approved by",
        "Strengths 1",
        "Strengths 1 paragraph",
    ]
    assert header[-5:] == [
        "Planning the Work summary",
        "Working with the Team summary",
        "Solving Problems summary",
        "Executive summary",
        "Notes",
    ]
    by_ref = {row[0]: row for row in summary[1:]}
    assert len(by_ref) == 6
    p1 = dict(zip(header, by_ref["P-001"], strict=True))
    assert (p1["Name"], p1["Status"], p1["Approved by"]) == ("Avery Stone", "approved", REVIEWER)
    assert p1["Strengths 1"] == "Planning the Work" and p1["Strengths 1 paragraph"] == formula
    assert p1["Development areas 2"] is None and p1["Notes"] is None
    assert by_ref["P-006"][-1] == "No approved narrative"
    book = load_workbook(io.BytesIO(response.content))
    cell = book["Summary"].cell(row=2 + [r[0] for r in summary[1:]].index("P-001"), column=7)
    assert cell.value == formula and cell.data_type == "s"
    assert book["Summary"].freeze_panes == "A2" and book["Summary"].auto_filter.ref
    detail = sheet(response.content, "Detail")
    assert len(detail) == 1 + CALLS["P-001"]
    assert detail[1][2:8] == [
        "Strengths",
        "1",
        "Planning the Work",
        formula,
        "Yes",
        "+ strengths 1",
    ]
    assert detail[1][8:11] == [
        "PLAN-1, PLAN-2, PLAN-3",
        "narrative_strengths v1",
        "OpenAI · gpt-test-mini",
    ]
    assert export.filename("Équipe Lead", "latest", "json") == "narratives-quipe-Lead-latest.json"
    parameters = dict(sheet(response.content, "Parameters")[1:])
    assert parameters["Ranking rule"] == "ranking@1" and parameters["Exported"] == "1"

    latest = api.post(
        "/api/narratives/export", json={"level": LEVEL, "version": "latest", "format": "json"}
    )
    found = {entry["ref"]: entry for entry in latest.json()}
    assert found["P-006"]["narrative"]["status"] == "draft"
    sections = found["P-001"]["narrative"]["sections"]
    assert sections["strengths"][0]["paragraph"] == formula and sections["strengths"][0]["edited"]
    assert sections["development"][0]["points"][0]["key_actions"][0]["code"] == "SOLVE-1"
    assert found["P-002"] == {
        "ref": "P-002",
        "name": "Blake Rivers",
        "level": LEVEL,
        "narrative": None,
        "note": "Not generated",
    }
    # A latest narrative whose inputs changed isn't exported.
    with transaction(generated["url"]) as db:
        db.execute(
            "UPDATE trans_competency_ratings SET rating=2 WHERE participant_id=?"
            " AND competency_code='TEAM'",
            (generated["ids"]["P-006"],),
        )
    later = api.post(
        "/api/narratives/export",
        json={
            "level": LEVEL,
            "version": "latest",
            "format": "json",
            "participant_ids": [generated["ids"]["P-006"]],
        },
    ).json()
    assert [(e["ref"], e["narrative"], e["note"]) for e in later] == [
        ("P-006", None, "Inputs changed since it was generated: generate it again")
    ]


# ── the access key ───────────────────────────────────────────────────────────


def test_every_generation_route_needs_the_access_key(database: str) -> None:
    from app.main import create_app

    with TestClient(create_app(database)) as anonymous:
        for method, path in [
            ("GET", "/api/narratives/settings"),
            ("PUT", "/api/narratives/settings"),
            ("GET", "/api/narratives/summaries"),
            ("GET", "/api/narratives/participants/x/narrative"),
            ("GET", "/api/narratives/participants/x/preview"),
            ("POST", RUNS),
            ("GET", RUNS),
            ("GET", f"{RUNS}/x"),
            ("POST", f"{RUNS}/x/retry"),
            ("POST", f"{RUNS}/x/cancel"),
            ("PUT", "/api/narratives/narratives/x/paragraphs/strengths/1"),
            ("PUT", "/api/narratives/narratives/x/approval"),
            ("POST", "/api/narratives/export"),
        ]:
            response = anonymous.request(method, path, content=b"x" * 2_000_000)
            assert response.status_code == 401, (method, path, response.text)
