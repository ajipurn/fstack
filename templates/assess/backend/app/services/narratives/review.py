"""Stored narratives: each participant's latest one and the approved one, with their
paragraphs and the library items and key actions each was written from; editing a
paragraph (and restoring the generated text); approving and withdrawing.

A reviewer's text goes in `edited`: the generated paragraph stays, and Restore brings it
back. One narrative per participant is approved, the one the report uses: approving one
withdraws the participant's other. Every change bumps the narrative's `revision`, and a
change made against an older revision is refused (409), so two reviewers never overwrite
each other. Who did it is the reviewer's name the dashboard sends.

Spec: docs/narratives.md §13.
"""

from collections import defaultdict
from collections.abc import Sequence
from typing import Any

from app.core.exceptions import Conflict, NotFound, Unprocessable
from app.core.utils import loads, stamp
from app.db.session import Connection
from app.services import audit
from app.services.narratives import inputs
from app.services.narratives.selection import SECTIONS

CHANGED = "The narrative changed since you opened it. Reload and try again."
MAX_TEXT = 10_000
HEADER = (
    "SELECT n.id, n.run_id, n.participant_id, n.level, n.status, n.source_digest,"
    " n.ranking_rule, n.selection_rule, n.language, n.inputs, n.revision, n.created_at,"
    " n.approved_at, n.approved_by, r.provider, r.model, r.created_by"
    " FROM trans_narratives n JOIN trans_narrative_runs r ON r.id=n.run_id"
)
ORDER = {section: index for index, section in enumerate(SECTIONS)}


def batches(ids: Sequence[str]) -> list[tuple[list[str], str]]:
    unique = list(dict.fromkeys(ids))
    return [
        (batch, ",".join("?" for _ in batch))
        for batch in (unique[i : i + inputs.BATCH] for i in range(0, len(unique), inputs.BATCH))
    ]


def paragraphs(db: Connection, ids: Sequence[str]) -> dict[str, list[dict[str, Any]]]:
    """Each narrative's paragraphs in report order, with their points and key actions."""
    found: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for batch, marks in batches(ids):
        actions: dict[tuple, list[dict[str, str]]] = defaultdict(list)
        for row in db.execute(
            "SELECT narrative_id, section, slot, point_no, key_action_code, activity"
            f" FROM trans_narrative_point_actions WHERE narrative_id IN ({marks})"
            " ORDER BY narrative_id, section, slot, point_no, key_action_code",
            batch,
        ).fetchall():
            key = (row["narrative_id"], row["section"], row["slot"], row["point_no"])
            actions[key].append({"code": row["key_action_code"], "activity": row["activity"]})
        points: dict[tuple, list[dict[str, Any]]] = defaultdict(list)
        for row in db.execute(
            "SELECT narrative_id, section, slot, point_no, mark, list, item_no, text"
            f" FROM trans_narrative_points WHERE narrative_id IN ({marks})"
            " ORDER BY narrative_id, section, slot, point_no",
            batch,
        ).fetchall():
            key = (row["narrative_id"], row["section"], row["slot"])
            points[key].append(
                {
                    "point_no": row["point_no"],
                    "mark": row["mark"],
                    "list": row["list"],
                    "item_no": row["item_no"],
                    "text": row["text"],
                    "key_actions": actions[(*key, row["point_no"])],
                }
            )
        for row in db.execute(
            "SELECT narrative_id, section, slot, competency_code, paragraph, edited, edited_by,"
            " edited_at, prompt_key, prompt_version_id, prompt_version, prompt_digest, payload,"
            f" payload_digest, library_digest, call_ids FROM trans_narrative_paragraphs"
            f" WHERE narrative_id IN ({marks})",
            batch,
        ).fetchall():
            payload = loads(row["payload"], {})
            competency = payload.get("competency")
            call_ids = loads(row["call_ids"], [])
            found[row["narrative_id"]].append(
                {
                    **{k: v for k, v in row.items() if k not in ("narrative_id", "payload")},
                    "title": SECTIONS[row["section"]].title,
                    "competency_name": competency["name"] if isinstance(competency, dict) else None,
                    "text": row["edited"] if row["edited"] is not None else row["paragraph"],
                    "payload": payload,
                    "call_ids": call_ids,
                    "calls": len(call_ids),
                    "points": points[(row["narrative_id"], row["section"], row["slot"])],
                }
            )
    for entries in found.values():
        entries.sort(key=lambda p: (ORDER[p["section"]], p["slot"]))
    return found


def _public(row: dict[str, Any]) -> dict[str, Any]:
    return {**row, "inputs": loads(row["inputs"], {})}


def header(db: Connection, narrative_id: str) -> dict[str, Any]:
    row = db.execute(HEADER + " WHERE n.id=?", (narrative_id,)).fetchone()
    if row is None:
        raise NotFound("No such narrative.")
    return _public(row)


def latest(db: Connection, participant_id: str) -> dict[str, dict[str, Any] | None]:
    """The participant's latest narrative, and the approved one when that is another."""
    rows = db.execute(
        HEADER + " WHERE n.participant_id=? ORDER BY n.created_at DESC, n.id DESC",
        (participant_id,),
    ).fetchall()
    newest = _public(rows[0]) if rows else None
    approved = next((_public(row) for row in rows if row["status"] == "approved"), None)
    if approved and newest and approved["id"] == newest["id"]:
        approved = newest
    texts = paragraphs(db, [entry["id"] for entry in (newest, approved) if entry])
    for entry in (newest, approved):
        if entry is not None:
            entry["paragraphs"] = texts.get(entry["id"], [])
    return {"latest": newest, "approved": approved}


def active_runs(db: Connection, participant_id: str) -> list[dict[str, Any]]:
    """Runs still to write this participant, with how many participants each one writes
    (cancelling one stops it for all of them)."""
    return db.execute(
        "SELECT r.id, r.level, r.model, r.created_at, j.id AS job_id, j.status,"
        " (SELECT COUNT(*) FROM trans_narrative_run_participants q WHERE q.run_id=r.id)"
        " AS participants FROM trans_narrative_run_participants p"
        " JOIN trans_narrative_runs r ON r.id=p.run_id JOIN trans_jobs j ON j.id=r.job_id"
        " WHERE p.participant_id=? AND p.status='queued' AND j.status IN ('queued','running')"
        " ORDER BY r.created_at",
        (participant_id,),
    ).fetchall()


def last_problem(db: Connection, participant_id: str) -> dict[str, Any] | None:
    """The participant's latest failure or skip in a run that has ended, unless a narrative
    was written for them since."""
    return db.execute(
        "SELECT r.id AS run_id, p.status, p.reason, p.finished_at, j.status AS run_status"
        " FROM trans_narrative_run_participants p"
        " JOIN trans_narrative_runs r ON r.id=p.run_id JOIN trans_jobs j ON j.id=r.job_id"
        " WHERE p.participant_id=? AND p.status IN ('failed','skipped')"
        " AND j.status NOT IN ('queued','running')"
        " AND NOT EXISTS (SELECT 1 FROM trans_narratives n"
        " WHERE n.participant_id=p.participant_id AND n.created_at > r.created_at)"
        " ORDER BY r.created_at DESC LIMIT 1",
        (participant_id,),
    ).fetchone()


def _clean(section: str, text: str) -> str:
    """A reviewer's text as stored: runs of spaces and line breaks become one space; the
    executive summary keeps a blank line between its paragraphs."""
    if section == "executive_summary":
        parts = [" ".join(part.split()) for part in text.replace("\r", "").split("\n\n")]
        return "\n\n".join(part for part in parts if part)
    return " ".join(text.split())


def edit(
    db: Connection,
    actor: dict[str, Any],
    narrative_id: str,
    section: str,
    slot: int,
    text: str | None,
    revision: int,
    *,
    by: str,
) -> dict[str, Any]:
    """Replace a paragraph's text by hand, or with None (Restore) go back to the generated
    one. The generated text is never changed."""
    found = header(db, narrative_id)
    row = db.execute(
        "SELECT paragraph FROM trans_narrative_paragraphs WHERE narrative_id=? AND section=?"
        " AND slot=?",
        (narrative_id, section, slot),
    ).fetchone()
    if row is None:
        raise NotFound("No such paragraph.")
    if text is not None:
        text = _clean(section, text)
        if not 1 <= len(text) <= MAX_TEXT:
            raise Unprocessable(f"A paragraph has 1 to {MAX_TEXT:,} characters.")
        if text == row["paragraph"]:
            text = None  # the generated text: nothing edited
    if not db.execute(
        "UPDATE trans_narratives SET revision=revision+1 WHERE id=? AND revision=?",
        (narrative_id, revision),
    ).rowcount:
        raise Conflict(CHANGED)
    now = stamp()
    db.execute(
        "UPDATE trans_narrative_paragraphs SET edited=?, edited_by=?, edited_at=?"
        " WHERE narrative_id=? AND section=? AND slot=?",
        (
            text,
            by if text is not None else None,
            now if text is not None else None,
            narrative_id,
            section,
            slot,
        ),
    )
    audit.record(
        db,
        actor,
        f"narrative:{narrative_id}",
        "narrative.paragraph_edited" if text is not None else "narrative.paragraph_restored",
        {"by": by, "participant_id": found["participant_id"], "section": section, "slot": slot},
    )
    return {"id": narrative_id, "revision": revision + 1}


def set_approval(
    db: Connection,
    actor: dict[str, Any],
    found: dict[str, Any],
    approved: bool,
    revision: int,
    *,
    by: str,
    stale: bool = False,
) -> dict[str, Any]:
    """Approve one narrative for the report (withdrawing the participant's other one, which
    the audit log records too) or withdraw it. The caller has checked that it may be."""
    now = stamp()
    detail = {"by": by, "participant_id": found["participant_id"]}
    replaced = None
    if approved:
        replaced = db.execute(
            "SELECT id FROM trans_narratives WHERE participant_id=? AND status='approved'"
            " AND id<>?",
            (found["participant_id"], found["id"]),
        ).scalar()
    if replaced:
        db.execute(
            "UPDATE trans_narratives SET status='draft', approved_at=NULL, approved_by=NULL,"
            " revision=revision+1 WHERE id=? AND status='approved'",
            (replaced,),
        )
        audit.record(
            db,
            actor,
            f"narrative:{replaced}",
            "narrative.approval_withdrawn",
            {**detail, "replaced_by": found["id"]},
        )
    if not db.execute(
        "UPDATE trans_narratives SET status=?, approved_at=?, approved_by=?,"
        " revision=revision+1 WHERE id=? AND revision=?",
        (
            "approved" if approved else "draft",
            now if approved else None,
            by if approved else None,
            found["id"],
            revision,
        ),
    ).rowcount:
        raise Conflict(CHANGED)
    audit.record(
        db,
        actor,
        f"narrative:{found['id']}",
        "narrative.approved" if approved else "narrative.approval_withdrawn",
        {**detail, "stale": stale, "replaced": replaced} if approved else detail,
    )
    return {
        "id": found["id"],
        "status": "approved" if approved else "draft",
        "revision": revision + 1,
    }


def competency_label(paragraph: dict[str, Any]) -> str:
    """The competency a paragraph is about, as the report names it ("" for the summary)."""
    return paragraph.get("competency_name") or paragraph.get("competency_code") or ""
