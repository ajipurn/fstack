"""llm_calls: one row per provider request — the observability source of truth."""

from collections.abc import Iterable, Sequence
from datetime import UTC, date, datetime, time, timedelta, tzinfo
from typing import Any

from app.core.config import get_settings
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection
from app.llm.backends import Usage
from app.services import settings
from app.services.pricing import Rates


def json_list(value: str | None) -> list[Any]:
    data = loads(value, [])
    return data if isinstance(data, list) else []


def record(
    db: Connection,
    *,
    provider: dict[str, Any],
    model: str,
    prompt_key: str,
    version: dict[str, Any] | None,
    usage: Usage,
    cost_usd: float | None,
    rates: Rates | None,
    latency_ms: int,
    status: str,
    error: str | None = None,
    source: str = "api",
    user_id: str | None = None,
    job_id: str | None = None,
    request: dict[str, Any] | None = None,
    response: str | None = None,
    capability: str = "text",
    run_id: str | None = None,
) -> str:
    """`capability`: what the request did (text, or backends.MEDIA). `request` and
    `response` are kept only with APP_LOG_LLM_PAYLOADS; never put file bytes in them."""
    keep = get_settings().log_llm_payloads
    call_id = uid()
    detail = usage.detail()
    db.execute(
        "INSERT INTO trans_llm_calls (id, provider_id, provider_name, provider_kind, model,"
        " prompt_key, prompt_version_id, prompt_version, prompt_digest, status, error,"
        " input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, capability,"
        " usage_detail, audio_seconds, characters, cost_usd, pricing,"
        " latency_ms, source, job_id, user_id, run_id, request, response, created_at)"
        " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        (
            call_id,
            provider.get("id"),
            provider.get("name", ""),
            provider.get("kind", ""),
            model,
            prompt_key,
            version["id"] if version else None,
            version["version"] if version else None,
            version["digest"] if version else None,
            status,
            (error or "")[:1000] or None,
            usage.input_tokens,
            usage.output_tokens,
            usage.cache_read_tokens,
            usage.cache_write_tokens,
            capability,
            dumps(detail) if detail else None,
            round(usage.audio_seconds, 3),
            usage.characters,
            cost_usd,
            dumps(rates.snapshot()) if rates else None,
            latency_ms,
            source,
            job_id,
            user_id,
            run_id,
            dumps(request) if keep and request else None,
            response if keep else None,
            stamp(),
        ),
    )
    return call_id


# Ids per IN (...) list: well under every driver's limit on bound values.
CHUNK = 500


def _chunks(ids: Iterable[str]) -> list[list[str]]:
    unique = sorted(set(ids))
    return [unique[i : i + CHUNK] for i in range(0, len(unique), CHUNK)]


def _marks(ids: Sequence[str]) -> str:
    return ",".join("?" * len(ids))


def mark_retried(db: Connection, call_ids: Iterable[str]) -> None:
    """A later attempt of the run succeeded: its failed attempts were made up for."""
    for chunk in _chunks(call_ids):
        db.execute(
            "UPDATE trans_llm_calls SET retry_succeeded=1"
            f" WHERE status='error' AND id IN ({_marks(chunk)})",
            chunk,
        )


JOB_COUNTS = (
    "calls",
    "errors",
    "retried",
    "input_tokens",
    "output_tokens",
    "cache_read_tokens",
    "cache_write_tokens",
)


def by_job(db: Connection, job_ids: Iterable[str]) -> dict[str, dict[str, Any]]:
    """Each job's provider requests, every run of it included (a requeued job keeps its
    id): calls, errors, `retried` (errors a later attempt of their run made up for),
    tokens and cost. Cost is None once any call is unpriced, since a partial sum would read
    as the whole cost. Every job asked for is in the answer, with zeros if it made no call."""
    totals: dict[str, dict[str, Any]] = {}
    for chunk in _chunks(job_ids):
        rows = db.execute(
            "SELECT job_id, COUNT(*) AS calls,"
            " SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS errors,"
            " SUM(retry_succeeded) AS retried,"
            " SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,"
            " SUM(cache_read_tokens) AS cache_read_tokens,"
            " SUM(cache_write_tokens) AS cache_write_tokens, SUM(cost_usd) AS cost_usd,"
            " SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced"
            f" FROM trans_llm_calls WHERE job_id IN ({_marks(chunk)}) GROUP BY job_id",
            chunk,
        ).fetchall()
        found = {r["job_id"]: r for r in rows}
        for job_id in chunk:
            row = found.get(job_id) or {}
            counts = {key: int(row.get(key) or 0) for key in JOB_COUNTS}
            unpriced = int(row.get("unpriced") or 0)
            totals[job_id] = {
                **counts,
                "tokens": counts["input_tokens"] + counts["output_tokens"],
                "unpriced_calls": unpriced,
                "cost_usd": None if unpriced else float(row.get("cost_usd") or 0),
            }
    return totals


def _since(days: int) -> str:
    return (datetime.now(UTC) - timedelta(days=days)).isoformat(timespec="milliseconds")


def _percentile(values: list[int], q: float) -> int:
    if not values:
        return 0
    ordered = sorted(values)
    index = min(len(ordered) - 1, max(0, round(q * (len(ordered) - 1))))
    return ordered[index]


def _midnight(day: date, zone: tzinfo) -> str:
    """When `day` starts in `zone`, as a stored timestamp (UTC) to compare `created_at` with."""
    start = datetime.combine(day, time(), zone).astimezone(UTC)
    return start.isoformat(timespec="milliseconds")


def _days_of(
    slots: list[dict[str, Any]], zone: tzinfo, first: date, last: date
) -> list[dict[str, Any]]:
    """Ten-minute slots of UTC time (`slot`: "2026-12-13T01:2") added up into the days of
    `zone` from `first` to `last`, quiet days at zero. Ten minutes divide every offset in use
    but a few (Nepal's +5:45), so a day takes each of its slots whole."""
    days: dict[str, dict[str, Any]] = {}
    for row in slots:
        moment = datetime.fromisoformat(f"{row['slot']}0:00+00:00")
        day = days.setdefault(moment.astimezone(zone).date().isoformat(), dict.fromkeys(_SUMMED, 0))
        for key in _SUMMED:
            day[key] += row[key] or 0
    out = []
    for offset in range((last - first).days + 1):
        key = (first + timedelta(days=offset)).isoformat()
        day = days.get(key, dict.fromkeys(_SUMMED, 0))
        calls = int(day["calls"])
        out.append(
            _num(
                {
                    "day": key,
                    "calls": calls,
                    "cost_usd": day["cost_usd"],
                    "tokens": day["tokens"],
                    "errors": day["errors"],
                    "avg_latency_ms": day["latency_ms"] / calls if calls else 0,
                    "audio_seconds": day["audio_seconds"],
                    "characters": day["characters"],
                }
            )
        )
    return out


_SUMMED = ("calls", "cost_usd", "tokens", "errors", "latency_ms", "audio_seconds", "characters")


def summary(
    db: Connection,
    period: int | tuple[date, date] = 30,
    provider_id: str = "",
    capability: str = "",
) -> dict[str, Any]:
    """Totals and breakdowns over `period`: the last that many days, or `(first, last)`,
    an inclusive range of whole days in the workspace's time zone (`settings.zone`), which
    `by_day` counts in too. `provider_id` narrows every figure to the calls made through
    that provider, `capability` to the calls that did that."""
    zone = settings.zone(db)
    params: tuple[Any, ...]
    if isinstance(period, int):
        since = _since(period)
        last = datetime.now(zone).date()
        first = last - timedelta(days=period - 1)
        scope = "created_at >= ?"
        params = (since,)
    else:
        first, last = period
        since = _midnight(first, zone)
        scope = "created_at >= ? AND created_at < ?"
        params = (since, _midnight(last + timedelta(days=1), zone))
    if provider_id:
        scope += " AND provider_id=?"
        params += (provider_id,)
    if capability:
        scope += " AND capability=?"
        params += (capability,)
    totals = db.execute(
        "SELECT COUNT(*) AS calls,"
        " SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS errors,"
        " COALESCE(SUM(input_tokens),0) AS input_tokens,"
        " COALESCE(SUM(output_tokens),0) AS output_tokens,"
        " COALESCE(SUM(cache_read_tokens),0) AS cache_read_tokens,"
        " COALESCE(SUM(audio_seconds),0) AS audio_seconds,"
        " COALESCE(SUM(characters),0) AS characters,"
        " COALESCE(SUM(cost_usd),0) AS cost_usd,"
        " SUM(CASE WHEN cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced"
        f" FROM trans_llm_calls WHERE {scope}",
        params,
    ).fetchone()
    latencies = [
        r["latency_ms"]
        for r in db.execute(
            f"SELECT latency_ms FROM trans_llm_calls WHERE {scope} AND status='ok'"
            " ORDER BY created_at DESC LIMIT 5000",
            params,
        ).fetchall()
    ]
    group = (
        "COUNT(*) AS calls, COALESCE(SUM(cost_usd),0) AS cost_usd,"
        " COALESCE(SUM(input_tokens + output_tokens),0) AS tokens,"
        " SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS errors,"
        " COALESCE(AVG(latency_ms),0) AS avg_latency_ms,"
        " COALESCE(SUM(audio_seconds),0) AS audio_seconds,"
        " COALESCE(SUM(characters),0) AS characters"
    )
    # Stored times are UTC: count ten-minute slots here, and add them up into the zone's days.
    slots = db.execute(
        "SELECT SUBSTR(created_at, 1, 15) AS slot, COUNT(*) AS calls,"
        " COALESCE(SUM(cost_usd),0) AS cost_usd,"
        " COALESCE(SUM(input_tokens + output_tokens),0) AS tokens,"
        " SUM(CASE WHEN status='error' THEN 1 ELSE 0 END) AS errors,"
        " COALESCE(SUM(latency_ms),0) AS latency_ms,"
        " COALESCE(SUM(audio_seconds),0) AS audio_seconds,"
        " COALESCE(SUM(characters),0) AS characters"
        f" FROM trans_llm_calls WHERE {scope} GROUP BY SUBSTR(created_at, 1, 15)",
        params,
    ).fetchall()
    by_model = db.execute(
        f"SELECT model, provider_name, {group} FROM trans_llm_calls WHERE {scope}"
        " GROUP BY model, provider_name ORDER BY cost_usd DESC, calls DESC LIMIT 20",
        params,
    ).fetchall()
    by_provider = db.execute(
        f"SELECT provider_id, provider_name, {group} FROM trans_llm_calls WHERE {scope}"
        " GROUP BY provider_id, provider_name ORDER BY cost_usd DESC, calls DESC",
        params,
    ).fetchall()
    by_prompt = db.execute(
        f"SELECT prompt_key, {group} FROM trans_llm_calls WHERE {scope}"
        " GROUP BY prompt_key ORDER BY cost_usd DESC, calls DESC LIMIT 20",
        params,
    ).fetchall()
    by_capability = db.execute(
        f"SELECT capability, {group} FROM trans_llm_calls WHERE {scope}"
        " GROUP BY capability ORDER BY cost_usd DESC, calls DESC",
        params,
    ).fetchall()
    calls = int(totals["calls"] or 0)
    return {
        "days": (last - first).days + 1,
        "since": since,
        "provider_id": provider_id or None,
        "capability": capability or None,
        "generated_at": stamp(),
        "totals": {
            "calls": calls,
            "errors": int(totals["errors"] or 0),
            "error_rate": (int(totals["errors"] or 0) / calls) if calls else 0,
            "input_tokens": int(totals["input_tokens"]),
            "output_tokens": int(totals["output_tokens"]),
            "cache_read_tokens": int(totals["cache_read_tokens"]),
            "audio_seconds": round(float(totals["audio_seconds"] or 0), 3),
            "characters": int(totals["characters"]),
            "cost_usd": float(totals["cost_usd"] or 0),
            "unpriced_calls": int(totals["unpriced"] or 0),
            "p50_latency_ms": _percentile(latencies, 0.5),
            "p95_latency_ms": _percentile(latencies, 0.95),
        },
        "by_day": _days_of([dict(r) for r in slots], zone, first, last),
        "by_model": [_num(dict(r)) for r in by_model],
        "by_provider": [_num(dict(r)) for r in by_provider],
        "by_prompt": [_num(dict(r)) for r in by_prompt],
        "by_capability": [_num(dict(r)) for r in by_capability],
    }


def _num(row: dict[str, Any]) -> dict[str, Any]:
    for k in ("cost_usd", "avg_latency_ms"):
        row[k] = float(row[k] or 0)
    for k in ("calls", "tokens", "errors", "characters"):
        row[k] = int(row[k] or 0)
    row["audio_seconds"] = round(float(row["audio_seconds"] or 0), 3)
    return row


def _filters(
    prompt_key: str,
    provider_id: str,
    status: str,
    before: str,
    capability: str,
    days: tuple[date | None, date | None, tzinfo],
) -> tuple[str, list[Any]]:
    """The calls `recent` lists and `count` counts, as a WHERE clause and its values. `days`
    is the first and the last day to keep (either may be None) and the zone they are in."""
    sql = " WHERE 1=1"
    values: list[Any] = []
    first, last, zone = days
    if first:
        sql += " AND created_at >= ?"
        values.append(_midnight(first, zone))
    if last:
        sql += " AND created_at < ?"
        values.append(_midnight(last + timedelta(days=1), zone))
    if capability:
        sql += " AND capability=?"
        values.append(capability)
    if prompt_key:
        sql += " AND prompt_key=?"
        values.append(prompt_key)
    if provider_id:
        sql += " AND provider_id=?"
        values.append(provider_id)
    if status in ("ok", "error"):
        sql += " AND status=?"
        values.append(status)
    if before:
        sql += " AND created_at < ?"
        values.append(before)
    return sql, values


def recent(
    db: Connection,
    *,
    limit: int = 50,
    offset: int = 0,
    prompt_key: str = "",
    provider_id: str = "",
    status: str = "",
    before: str = "",
    capability: str = "",
    since: date | None = None,
    until: date | None = None,
) -> list[dict[str, Any]]:
    """Newest first: `limit` of them from `offset` (a page), or before `before` (a cursor).
    `since` and `until` keep the calls made on those days and between them, in the
    workspace's time zone."""
    days = (since, until, settings.zone(db))
    where, values = _filters(prompt_key, provider_id, status, before, capability, days)
    sql = (
        "SELECT id, provider_id, provider_name, provider_kind, model, prompt_key, prompt_version,"
        " status, error, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,"
        " capability, audio_seconds, characters,"
        " cost_usd, latency_ms, source, job_id, created_at FROM trans_llm_calls"
        f"{where} ORDER BY created_at DESC LIMIT ? OFFSET ?"
    )
    values += [max(1, min(limit, 200)), max(0, offset)]
    return [dict(r) for r in db.execute(sql, values).fetchall()]


def count(
    db: Connection,
    *,
    prompt_key: str = "",
    provider_id: str = "",
    status: str = "",
    before: str = "",
    capability: str = "",
    since: date | None = None,
    until: date | None = None,
) -> int:
    """How many calls `recent` pages through with the same filters."""
    days = (since, until, settings.zone(db))
    where, values = _filters(prompt_key, provider_id, status, before, capability, days)
    return db.execute(f"SELECT COUNT(*) AS n FROM trans_llm_calls{where}", values).fetchone()["n"]


_RUN_USAGE = (
    "COUNT(*) AS calls, COALESCE(SUM(c.input_tokens),0) AS input_tokens,"
    " COALESCE(SUM(c.output_tokens),0) AS output_tokens, SUM(c.cost_usd) AS cost_usd,"
    " SUM(CASE WHEN c.cost_usd IS NULL THEN 1 ELSE 0 END) AS unpriced"
)


def _run_usage(row: Any) -> dict[str, Any]:
    unpriced = int(row["unpriced"] or 0)
    return {
        "calls": int(row["calls"] or 0),
        "input_tokens": int(row["input_tokens"] or 0),
        "output_tokens": int(row["output_tokens"] or 0),
        "cost_usd": None if unpriced else float(row["cost_usd"] or 0),
    }


def by_run(db: Connection, run_id: str) -> dict[str, Any]:
    """An agent run's requests: how many, tokens and cost (None once any is unpriced)."""
    sql = f"SELECT {_RUN_USAGE} FROM trans_llm_calls c WHERE c.run_id=?"
    return _run_usage(db.execute(sql, (run_id,)).fetchone())


def by_sessions(db: Connection, session_ids: Sequence[str]) -> dict[str, dict[str, Any]]:
    """Each agent session's requests (its runs'), as `by_run` counts them."""
    found = {
        row["session_id"]: _run_usage(row)
        for chunk in _chunks(session_ids)
        for row in db.execute(
            f"SELECT r.session_id, {_RUN_USAGE} FROM trans_agent_runs r"
            f" JOIN trans_llm_calls c ON c.run_id = r.id WHERE r.session_id IN ({_marks(chunk)})"
            " GROUP BY r.session_id",
            chunk,
        ).fetchall()
    }
    none = {"calls": 0, "input_tokens": 0, "output_tokens": 0, "cost_usd": 0.0}
    return {session_id: found.get(session_id, none) for session_id in session_ids}


def clear(db: Connection) -> int:
    """Delete every recorded call (tokens, cost, payloads). Returns how many."""
    return db.execute("DELETE FROM trans_llm_calls").rowcount


def delete_ids(db: Connection, call_ids: Iterable[str]) -> int:
    """Delete these calls: for code that removes its own runs (`RunResult.call_ids`) and
    their usage with them. Returns how many were there."""
    return sum(
        db.execute(f"DELETE FROM trans_llm_calls WHERE id IN ({_marks(chunk)})", chunk).rowcount
        for chunk in _chunks(call_ids)
    )


def detail(db: Connection, call_id: str) -> dict[str, Any] | None:
    row = db.execute("SELECT * FROM trans_llm_calls WHERE id=?", (call_id,)).fetchone()
    if not row:
        return None
    item = dict(row)
    item["pricing"] = loads(item["pricing"])
    item["request"] = loads(item["request"])
    item["usage_detail"] = loads(item["usage_detail"], {})
    return item
