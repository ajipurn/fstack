"""A participant's narrative plan before any model call, and whether what was generated is
still current.

- The plan: the ranking with `decided_by`, the overall category, each paragraph's
  competency and key actions with the digest of its model input, the sections left out
  and why, what the plan flags, and how many calls generating takes.
- The preview: each paragraph's exact model input, as a run would send it now.
- Staleness: a narrative is stale when its source digest (level, rules, ratings, marks and
  scores) differs from today's, and a paragraph when its model input would differ now
  (the library's items, activity phrases, rating labels, the note, the output language).
  Approving a stale narrative needs `acknowledge_stale`.

Spec: docs/narratives.md §8.8, §12 and §13.
"""

from collections import defaultdict
from collections.abc import Sequence
from typing import Any

from app.core.exceptions import Conflict, NotFound
from app.db.session import Connection
from app.services.narratives import inputs, ranking, review, selection, settings
from app.services.narratives.selection import ParticipantInput, Plan

Digests = dict[tuple[str, int], str]


def _person(db: Connection, participant_id: str) -> dict[str, Any]:
    row = db.execute(
        "SELECT id, ref, name, level, revision FROM trans_participants WHERE id=?",
        (participant_id,),
    ).fetchone()
    if row is None:
        raise NotFound("No such participant.")
    return dict(row)


def _current(
    found: inputs.Inputs, entry: ParticipantInput, language: str
) -> tuple[ranking.Ranking, Plan] | None:
    if entry.skip or found.library is None:
        return None
    order = ranking.rank(entry.competencies)
    return order, selection.plan(found.library, entry, order, language)


def digests(plan: Plan) -> Digests:
    return {(unit.section, unit.slot): unit.digest for unit in plan.units}


def now(found: inputs.Inputs, language: str) -> dict[str, tuple[str | None, Digests, int]]:
    """Per participant read in `found`: today's source digest (None when they'd be skipped),
    their paragraphs' payload digests and how many calls a run takes."""
    out: dict[str, tuple[str | None, Digests, int]] = {}
    for pid, entry in found.participants.items():
        current = _current(found, entry, language)
        if current is None:
            out[pid] = (None, {}, 0)
        else:
            order, plan = current
            out[pid] = (selection.source_digest(entry, order), digests(plan), len(plan.units))
    return out


def staleness(entry: dict[str, Any] | None, source: str | None, now: Digests) -> None:
    """Mark a stored narrative (and each of its paragraphs) stale against today's inputs:
    `inputs_changed` when its source digest differs, a paragraph when its model input
    would differ now, `stale` when either is so."""
    if entry is None:
        return
    entry["inputs_changed"] = source is None or entry["source_digest"] != source
    for paragraph in entry.get("paragraphs", ()):
        place = (paragraph["section"], paragraph["slot"])
        changed = now.get(place) != paragraph["payload_digest"]
        paragraph["stale"] = entry["inputs_changed"] or changed
    entry["stale"] = entry["inputs_changed"] or any(p["stale"] for p in entry.get("paragraphs", ()))


def _unit(unit: selection.Unit) -> dict[str, Any]:
    return {
        "section": unit.section,
        "title": unit.title,
        "slot": unit.slot,
        "competency_code": unit.competency,
        "competency_name": unit.competency_name,
        "key_actions": [
            {
                "code": a.code,
                "name": a.name,
                "mark": a.mark,
                "score": a.score,
                "activity": a.activity,
                "activity_fallback": a.activity_fallback,
            }
            for a in unit.actions
        ],
        "offered": {name: len(items) for name, items in unit.offered.items()},
        "digest": unit.digest,
    }


def participant(db: Connection, participant_id: str) -> dict[str, Any]:
    """Everything the participant's narrative page shows: the plan, the stored narratives
    marked stale or not, the runs still to write them and the last failure."""
    person = _person(db, participant_id)
    found = inputs.read(db, person["level"], [participant_id])
    entry = found.participants[participant_id]
    language = settings.language(db)
    stored = review.latest(db, participant_id)
    base = {
        "participant": person,
        "level": person["level"],
        "language": language,
        "rules": {"ranking": ranking.RULE, "selection": selection.RULE},
        "skip": entry.skip,
        "active_runs": review.active_runs(db, participant_id),
        "last_problem": review.last_problem(db, participant_id),
    }
    current = _current(found, entry, language)
    if current is None:
        for value in stored.values():
            staleness(value, None, {})
        return {
            **base,
            "ranking": None,
            "category": None,
            "sections": [],
            "skipped": [],
            "issues": [],
            "calls": 0,
            "source_digest": None,
            "narratives": stored,
        }
    order, plan = current
    source = selection.source_digest(entry, order)
    for value in stored.values():
        staleness(value, source, digests(plan))
    category = entry.category
    rows = [
        {**row, "rating_label": entry.ratings[row["code"]].label}
        for row in order.as_dict()["order"]
    ]
    return {
        **base,
        "ranking": {**order.as_dict(), "order": rows},
        "category": (
            {
                "score": category.score,
                "label": category.label,
                "interpretation": category.interpretation,
                "mean": entry.mean,
            }
            if category
            else {"score": None, "label": None, "interpretation": None, "mean": entry.mean}
        ),
        "sections": [_unit(unit) for unit in plan.units],
        "skipped": list(plan.skipped),
        "issues": list(plan.issues),
        "calls": len(plan.units),
        "source_digest": source,
        "narratives": stored,
    }


def payloads(db: Connection, participant_id: str) -> dict[str, Any]:
    """The exact model input of each paragraph, as a run queued now would send it. The app
    puts no name, email or ref of the participant in it (inputs.naming)."""
    person = _person(db, participant_id)
    found = inputs.read(db, person["level"], [participant_id])
    entry = found.participants[participant_id]
    language = settings.language(db)
    current = _current(found, entry, language)
    units = current[1].units if current else ()
    return {
        "participant_id": participant_id,
        "level": person["level"],
        "language": language,
        "skip": entry.skip,
        "paragraphs": [
            {
                "section": unit.section,
                "title": unit.title,
                "slot": unit.slot,
                "competency_code": unit.competency,
                "payload": unit.payload,
                "digest": unit.digest,
            }
            for unit in units
        ],
    }


def approve(
    db: Connection,
    actor: dict[str, Any],
    narrative_id: str,
    *,
    approved: bool,
    revision: int,
    acknowledge_stale: bool = False,
    by: str,
) -> dict[str, Any]:
    """Approve the participant's latest narrative for the report, or withdraw an approval.
    One whose inputs changed since it was generated needs `acknowledge_stale`."""
    found = review.header(db, narrative_id)
    if found["revision"] != revision:
        raise Conflict(review.CHANGED)
    if not approved:
        if found["status"] != "approved":
            raise Conflict("This narrative isn't approved.")
        return review.set_approval(db, actor, found, False, revision, by=by)
    view = participant(db, found["participant_id"])
    latest = view["narratives"]["latest"]
    if latest is None or latest["id"] != narrative_id:
        raise Conflict("A newer narrative exists for this participant: approve that one.")
    if latest["stale"] and not acknowledge_stale:
        raise Conflict(
            "Its inputs changed since it was generated: generate it again, or approve it anyway."
        )
    return review.set_approval(db, actor, found, True, revision, by=by, stale=latest["stale"])


# ── the participants board ───────────────────────────────────────────────────


def summaries(db: Connection, level: str | None = None) -> dict[str, dict[str, Any]]:
    """Per participant (of `level`): why they would be skipped, how many calls a run takes,
    their latest and approved narratives with whether each is stale, and the run still to
    write them."""
    levels = [
        row["level"]
        for row in db.execute(
            "SELECT DISTINCT level FROM trans_participants ORDER BY level"
        ).fetchall()
        if level is None or row["level"].casefold() == level.casefold()
    ]
    language = settings.language(db)
    today: dict[str, tuple[str | None, Digests, int]] = {}
    out: dict[str, dict[str, Any]] = {}
    for name in levels:
        found = inputs.read(db, name)
        today |= now(found, language)
        for pid, entry in found.participants.items():
            out[pid] = {
                "skip": entry.skip,
                "calls": today[pid][2],
                "latest": None,
                "approved": None,
                "active_run": None,
            }
    ids = list(out)
    narratives = _briefs(db, ids)
    for pid, (latest, approved) in narratives.items():
        source, places, _ = today[pid]
        for value in {id(v): v for v in (latest, approved) if v is not None}.values():
            staleness(value, source, places)
        for key, value in (("latest", latest), ("approved", approved)):
            if value is not None:
                out[pid][key] = {k: v for k, v in value.items() if k != "paragraphs"}
    for batch, marks in review.batches(ids):
        for row in db.execute(
            "SELECT p.participant_id, r.id FROM trans_narrative_run_participants p"
            " JOIN trans_narrative_runs r ON r.id=p.run_id JOIN trans_jobs j ON j.id=r.job_id"
            f" WHERE p.participant_id IN ({marks}) AND p.status='queued'"
            " AND j.status IN ('queued','running')",
            batch,
        ).fetchall():
            out[row["participant_id"]]["active_run"] = row["id"]
    return out


def _briefs(
    db: Connection, ids: Sequence[str]
) -> dict[str, tuple[dict[str, Any] | None, dict[str, Any] | None]]:
    """Each participant's latest narrative and approved one, with their paragraphs' digests."""
    rows: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for batch, marks in review.batches(ids):
        for row in db.execute(
            "SELECT id, participant_id, status, source_digest, revision, created_at,"
            " approved_at, approved_by FROM trans_narratives"
            f" WHERE participant_id IN ({marks}) ORDER BY created_at DESC, id DESC",
            batch,
        ).fetchall():
            rows[row["participant_id"]].append(dict(row))
    chosen: dict[str, tuple[dict[str, Any] | None, dict[str, Any] | None]] = {}
    for pid, found in rows.items():
        latest = found[0]
        approved = next((row for row in found if row["status"] == "approved"), None)
        chosen[pid] = (latest, approved)
    wanted = {entry["id"]: entry for pair in chosen.values() for entry in pair if entry}
    for batch, marks in review.batches(list(wanted)):
        for row in db.execute(
            "SELECT narrative_id, section, slot, payload_digest FROM trans_narrative_paragraphs"
            f" WHERE narrative_id IN ({marks})",
            batch,
        ).fetchall():
            wanted[row["narrative_id"]].setdefault("paragraphs", []).append(
                {key: row[key] for key in ("section", "slot", "payload_digest")}
            )
    return chosen
