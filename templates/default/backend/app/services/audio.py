"""Audio: recordings (the audio of an upload, or speech a model made) and their transcripts.

A recording keeps only its audio, decoded to mono FLAC (app/core/audio.py) and stored as a
file (services/files.py), with its loudness worked out once for a waveform. Decoding takes
a while, so it holds no transaction. Only files whose first bytes are a known audio or
video type are decoded: FFmpeg's playlist formats would read other files. Audio longer
than APP_AUDIO_MAX_MINUTES is refused before anything is stored.

A transcription is an `audio.transcribe` job. A recording longer than a provider takes in
one request (CHUNK_SECONDS, CHUNK_BYTES) is cut at quiet moments and sent in parts; each
part is saved in `parts` by the job holding the lease, so a requeued job carries on after
the parts it finished, and the words of every part keep their time in the recording. A
transcript whose job stopped before finishing it reads `failed` until it is resumed.

Speech is made while the request waits, and kept as a recording (source 'speech').
"""

import tempfile
from dataclasses import asdict
from functools import partial
from pathlib import Path
from typing import Any, NoReturn

from app.core.audio import (
    RATE,
    AudioError,
    AudioInfo,
    TooLong,
    envelope,
    extract_audio,
    peaks,
    quiet_cuts,
    split,
)
from app.core.config import get_settings
from app.core.exceptions import (
    AppError,
    Cancelled,
    Conflict,
    NotFound,
    ProviderError,
    Unprocessable,
)
from app.core.utils import dumps, loads, stamp, uid
from app.db.session import Connection, transaction
from app.llm import media
from app.llm.backends import SPEECH, TRANSCRIBE, default_catalog
from app.schemas.models import SpeechCreate, TranscriptionCreate
from app.services import audit, calls, files, jobs, pricing, providers, runs
from app.workers.handlers import JobContext

JOB_KIND = "audio.transcribe"
TRANSCRIBE_KEY, SPEECH_KEY = ":audio.transcribe", ":audio.speech"
PEAKS = 1000
# Speech models make 24 kHz audio; an upload keeps RATE, plenty for speech and half the size.
SPEECH_RATE = 24_000
# The most one transcription request carries: 10 minutes, and less than OpenAI's 25 MB.
CHUNK_SECONDS = 600.0
CHUNK_BYTES = 24 * 1024 * 1024
FLAC = {"audio/flac": ".flac"}
NO_AUDIO = "That file has no audio."
UNREADABLE = "The provider's audio couldn't be decoded."
RECORDING = "id, name, file_id, source, duration_s, sample_rate, bytes, created_by, created_at"
LISTED = (
    f"SELECT {RECORDING}, (SELECT COUNT(*) FROM trans_transcripts t"
    " WHERE t.recording_id = r.id) AS transcripts FROM trans_recordings r"
)
TRANSCRIPT = (
    "t.id, t.recording_id, t.provider_id, t.provider_name, t.model, t.language, t.status,"
    " t.error, t.job_id, t.created_by, t.created_at, t.finished_at,"
    " j.status AS job_status, j.error AS job_error, j.progress AS job_progress"
)
LISTED_TEXT = 300


# ── recordings ───────────────────────────────────────────────────────────────


def public(row: dict[str, Any]) -> dict[str, Any]:
    item = {key: row[key] for key in RECORDING.split(", ")}
    item["duration_s"] = float(row["duration_s"])
    item["bytes"] = int(row["bytes"])
    item["url"] = f"/api/files/{row['file_id']}"
    item["content_type"] = "audio/flac"
    item["transcripts"] = int(row["transcripts"])
    return item


def _row(db: Connection, recording_id: str) -> dict[str, Any]:
    row = db.execute("SELECT * FROM trans_recordings WHERE id=?", (recording_id,)).fetchone()
    if not row:
        raise NotFound("Recording not found.")
    return dict(row)


def list_recordings(db: Connection, limit: int = 50, before: str = "") -> list[dict[str, Any]]:
    """Newest first; `before` (a created_at) pages back."""
    sql = LISTED
    values: list[Any] = []
    if before:
        sql += " WHERE r.created_at < ?"
        values.append(before)
    rows = db.execute(sql + " ORDER BY r.created_at DESC LIMIT ?", (*values, limit)).fetchall()
    return [public(dict(row)) for row in rows]


def get(db: Connection, recording_id: str) -> dict[str, Any]:
    row = db.execute(f"{LISTED} WHERE r.id=?", (recording_id,)).fetchone()
    if not row:
        raise NotFound("Recording not found.")
    return public(dict(row))


def ingest(
    source: Path,
    *,
    name: str,
    actor: dict[str, Any],
    database_url: str | None = None,
) -> dict[str, Any]:
    """Keep the audio of the file at `source` (the caller removes the file) as a recording.
    A file without audio is refused, and nothing is kept."""
    with tempfile.TemporaryDirectory(prefix="audio-") as folder:
        try:
            flac, info, levels = _decode(source, Path(folder), RATE)
        except TooLong:
            raise Unprocessable(_too_long()) from None
        except AudioError:
            raise Unprocessable(NO_AUDIO) from None
        return _keep(flac, info, levels, name, "upload", actor, database_url)


def _decode(source: Path, folder: Path, rate: int) -> tuple[Path, AudioInfo, list[float]]:
    """The audio as mono FLAC in `folder`, what it is, and its waveform. Raises AudioError,
    TooLong when it lasts longer than APP_AUDIO_MAX_MINUTES."""
    with source.open("rb") as handle:
        if files.sniff(handle.read(files.HEAD_BYTES)) not in files.AUDIO:
            raise AudioError(NO_AUDIO)
    flac = folder / "audio.flac"
    info = extract_audio(source, flac, rate, max_seconds=get_settings().audio_max_minutes * 60)
    return flac, info, peaks(envelope(flac, rate), PEAKS)


def _too_long() -> str:
    minutes = get_settings().audio_max_minutes
    unit = "minute" if minutes == 1 else "minutes"
    return f"That audio is longer than {minutes} {unit}, the longest a recording may be."


def _keep(
    flac: Path,
    info: AudioInfo,
    levels: list[float],
    name: str,
    source: str,
    actor: dict[str, Any],
    database_url: str | None,
) -> dict[str, Any]:
    """Store the FLAC, then list it; a recording that can't be listed takes its file along."""
    title = files.clean_name(name) or "Recording"
    stored = files.store(
        flac,
        purpose="recording" if source == "upload" else "speech",
        filename=f"{Path(title).stem[:240] or 'recording'}.flac",
        accept=FLAC,
        actor=actor,
        database_url=database_url,
        content_type="audio/flac",
    )
    recording_id = uid()
    try:
        with transaction(database_url) as db:
            db.execute(
                "INSERT INTO trans_recordings (id, name, file_id, source, duration_s,"
                " sample_rate, bytes, peaks, created_by, created_at)"
                " VALUES (?,?,?,?,?,?,?,?,?,?)",
                (
                    recording_id,
                    title,
                    stored["id"],
                    source,
                    info.duration_s,
                    info.sample_rate,
                    info.bytes,
                    dumps(levels),
                    actor["id"],
                    stamp(),
                ),
            )
            return get(db, recording_id)
    except BaseException:
        _forget(stored["id"], database_url)
        raise


def _forget(file_id: str, database_url: str | None) -> None:
    """Remove a stored file nothing lists. A failure leaves it, never hides the first one."""
    try:
        with transaction(database_url) as db:
            row = files.remove(db, file_id)
    except Exception:  # noqa: BLE001
        return
    files.discard(row)


def waveform(db: Connection, recording_id: str, buckets: int) -> dict[str, Any]:
    """The stored waveform in `buckets` bars (at most PEAKS), each the loudest of its group."""
    row = _row(db, recording_id)
    levels = [float(v) for v in loads(row["peaks"], [])]
    count = min(buckets, len(levels))
    edges = [i * len(levels) // count for i in range(count + 1)] if count else [0]
    return {
        "duration_s": float(row["duration_s"]),
        "peaks": [max(levels[a:b]) for a, b in zip(edges, edges[1:], strict=False)],
    }


def delete(db: Connection, actor: dict[str, Any], recording_id: str) -> dict[str, Any]:
    """The recording and its transcripts go, and their jobs still queued or running are
    cancelled. Returns its file's row: `files.discard` it once this has committed."""
    row = _row(db, recording_id)
    active = db.execute(
        "SELECT j.id FROM trans_transcripts t JOIN trans_jobs j ON j.id = t.job_id"
        " WHERE t.recording_id=? AND j.status IN ('queued','running')",
        (recording_id,),
    ).fetchall()
    for job in active:
        jobs.cancel(db, job["id"])
    db.execute("DELETE FROM trans_transcripts WHERE recording_id=?", (recording_id,))
    db.execute("DELETE FROM trans_recordings WHERE id=?", (recording_id,))
    audit.record(db, actor, f"recording:{recording_id}", "recording.deleted", {"name": row["name"]})
    return files.remove(db, row["file_id"])


# ── transcripts ──────────────────────────────────────────────────────────────


def _shown(row: dict[str, Any]) -> dict[str, Any]:
    """A transcript as people see it: one whose job was requeued reads as the job does,
    and one whose job stopped before finishing it (failed, interrupted, cancelled) reads
    `failed`, with why."""
    item = dict(row)
    job_status, job_error = item.pop("job_status"), item.pop("job_error")
    item["progress"] = loads(item.pop("job_progress"))
    stopped = item["status"] != "completed" and job_status in jobs.RERUNNABLE
    if item["status"] != "completed" and job_status in ("queued", "running"):
        item["status"], item["error"] = job_status, None
    elif stopped:
        item["status"], item["error"] = "failed", item["error"] or job_error
    item["job_status"] = job_status
    item["resumable"] = stopped
    return item


def start_transcription(
    db: Connection, actor: dict[str, Any], recording_id: str, body: TranscriptionCreate
) -> dict[str, Any]:
    """A transcript of the recording, queued with the job that makes it."""
    _row(db, recording_id)
    provider = providers.find_row(db, body.provider_id)
    if not provider["enabled"]:
        raise Conflict(f"Provider '{provider['name']}' is disabled.")
    if reason := media.why_not(provider["kind"], provider["base_url"], TRANSCRIBE):
        raise Unprocessable(reason)
    transcript_id = uid()
    job = jobs.enqueue(db, JOB_KIND, {"transcript_id": transcript_id}, actor["id"])
    db.execute(
        "INSERT INTO trans_transcripts (id, recording_id, provider_id, provider_name, model,"
        " language, status, job_id, created_by, created_at)"
        " VALUES (?,?,?,?,?,?,'queued',?,?,?)",
        (
            transcript_id,
            recording_id,
            provider["id"],
            provider["name"],
            body.model,
            body.language,
            job["id"],
            actor["id"],
            stamp(),
        ),
    )
    return transcript(db, transcript_id)


def resume(db: Connection, transcript_id: str) -> dict[str, Any]:
    """Carry on with a transcript whose job stopped part-way: the job runs again under its
    id and sends only the parts it hadn't finished."""
    row = db.execute(
        "SELECT t.status, t.job_id, j.status AS job_status FROM trans_transcripts t"
        " LEFT JOIN trans_jobs j ON j.id = t.job_id WHERE t.id=?",
        (transcript_id,),
    ).fetchone()
    if not row:
        raise NotFound("Transcript not found.")
    if row["status"] == "completed" or row["job_status"] not in jobs.RERUNNABLE:
        raise Conflict("Only a transcription whose job stopped part-way can be resumed.")
    jobs.requeue(db, row["job_id"])
    return transcript(db, transcript_id)


def list_transcripts(db: Connection, recording_id: str) -> list[dict[str, Any]]:
    """Newest first, each with the start of its text."""
    _row(db, recording_id)
    rows = db.execute(
        f"SELECT {TRANSCRIPT}, t.text FROM trans_transcripts t"
        " LEFT JOIN trans_jobs j ON j.id = t.job_id"
        " WHERE t.recording_id=? ORDER BY t.created_at DESC",
        (recording_id,),
    ).fetchall()
    out = []
    for row in rows:
        item = _shown(dict(row))
        item["text"] = (item["text"] or "")[:LISTED_TEXT]
        out.append(item)
    return out


def transcript(db: Connection, transcript_id: str) -> dict[str, Any]:
    row = db.execute(
        f"SELECT {TRANSCRIPT}, t.text, t.words, t.segments FROM trans_transcripts t"
        " LEFT JOIN trans_jobs j ON j.id = t.job_id WHERE t.id=?",
        (transcript_id,),
    ).fetchone()
    if not row:
        raise NotFound("Transcript not found.")
    item = _shown(dict(row))
    item["words"] = loads(item["words"], [])
    item["segments"] = loads(item["segments"], [])
    item["usage"] = calls.by_job(db, [item["job_id"]])[item["job_id"]] if item["job_id"] else None
    return item


# ── the worker's side ────────────────────────────────────────────────────────


def _update(db: Connection, ctx: JobContext, transcript_id: str, sets: str, values: tuple) -> None:
    """Change the transcript as the job holding the lease: nothing is written, and the job
    stops, once it isn't ours."""
    changed = db.execute(
        f"UPDATE trans_transcripts SET {sets} WHERE id=? AND EXISTS (SELECT 1 FROM trans_jobs"
        " WHERE id=? AND status='running' AND lease_token=?)",
        (*values, transcript_id, ctx.job_id, ctx.lease_token),
    ).rowcount
    if not changed:
        raise Cancelled("The job was cancelled or interrupted; nothing was saved.")


def _fail(ctx: JobContext, transcript_id: str, error: AppError) -> NoReturn:
    """Say why on the transcript, and fail the job with it (it can be requeued)."""
    with transaction(ctx.database_url) as db:
        message = str(error.detail)[:1000]
        _update(db, ctx, transcript_id, "status='failed', error=?", (message,))
    raise error


def run_transcription(payload: dict[str, Any], ctx: JobContext) -> Any:
    """The `audio.transcribe` job: every part of the recording not transcribed yet, one
    request each, then the transcript, written with the job's success."""
    transcript_id = payload["transcript_id"]
    with transaction(ctx.database_url) as db:
        row = db.execute("SELECT * FROM trans_transcripts WHERE id=?", (transcript_id,)).fetchone()
        if not row or row["status"] == "completed" or row["job_id"] != ctx.job_id:
            return ctx.finish(db, {"transcript_id": transcript_id, "skipped": True})
        recording = _row(db, row["recording_id"])
        stored = files.get(db, recording["file_id"])
        provider = db.execute(
            "SELECT * FROM master_providers WHERE id=?", (row["provider_id"],)
        ).fetchone()
        rates = None
        if provider:
            catalog = provider["catalog_id"] or default_catalog(
                provider["kind"], provider["base_url"]
            )
            rates = pricing.find_rates(db, catalog, row["model"])
        _update(db, ctx, transcript_id, "status='running', error=NULL", ())
    if not provider:
        _fail(ctx, transcript_id, Conflict("Its provider is gone."))
    provider = dict(provider)
    spec = providers.spec_for(provider, row["model"], temperature=None, max_tokens=None)
    record = runs.Recorder(
        provider=provider,
        model=row["model"],
        prompt_key=TRANSCRIBE_KEY,
        version=None,
        rates=rates,
        database_url=ctx.database_url,
        source="job",
        user_id=ctx.user_id,
        job_id=ctx.job_id,
        capability=TRANSCRIBE,
    )
    patience = runs.Patience(runs.MAX_WAIT_SECONDS)
    finished = {(p["start"], p["end"]): p for p in loads(row["parts"], [])}
    parts: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="transcribe-") as folder:
        planned = _plan(_local(stored, Path(folder)), recording, Path(folder))
        for index, ((start, end), path) in enumerate(planned):
            ctx.progress(index, len(planned), f"part {index + 1} of {len(planned)}")
            if (start, end) in finished:
                parts.append(finished[start, end])
                continue
            request = {
                "recording_id": recording["id"],
                "part": index + 1,
                "parts": len(planned),
                "start": start,
                "end": end,
                "language": row["language"],
            }
            try:
                heard, _ = runs.call_with_retries(
                    provider["id"],
                    spec,
                    partial(
                        media.transcribe, path=path, mime="audio/flac", language=row["language"]
                    ),
                    request=request,
                    record=record,
                    retries=2,
                    stop=ctx.lost,
                    patience=patience,
                )
            except ProviderError as failed:
                _fail(ctx, transcript_id, failed)
            record(heard.usage, heard.latency_ms, "ok", None, request, heard.text)
            parts.append(
                {
                    "start": start,
                    "end": end,
                    "text": heard.text,
                    "words": _shifted(heard.words, start),
                    "segments": _shifted(heard.segments, start),
                }
            )
            with transaction(ctx.database_url) as db:
                _update(db, ctx, transcript_id, "parts=?", (dumps(parts),))
    ctx.progress(len(planned), len(planned), "done")
    with transaction(ctx.database_url) as db:
        _update(
            db,
            ctx,
            transcript_id,
            "status='completed', text=?, words=?, segments=?, parts=?, error=NULL, finished_at=?",
            (
                " ".join(p["text"] for p in parts if p["text"]),
                dumps([w for p in parts for w in p["words"]]),
                dumps([s for p in parts for s in p["segments"]]),
                dumps([{"start": p["start"], "end": p["end"]} for p in parts]),
                stamp(),
            ),
        )
        return ctx.finish(db, {"transcript_id": transcript_id, "parts": len(parts)})


def _local(stored: dict[str, Any], folder: Path) -> Path:
    """The stored FLAC on disk: where it lies (local storage), else a copy in `folder`."""
    where = files.locate(stored)
    if isinstance(where, Path):
        return where
    copy = folder / "recording.flac"
    copy.write_bytes(files.read(stored))
    return copy


def _plan(
    source: Path, recording: dict[str, Any], folder: Path
) -> list[tuple[tuple[float, float], Path]]:
    """The parts to send: (start, end) in seconds, and the audio of each. The whole file
    when a request takes it; else cut at quiet moments into parts of at most
    CHUNK_SECONDS, and of about CHUNK_BYTES at most."""
    duration = float(recording["duration_s"])
    every = min(CHUNK_SECONDS, duration * CHUNK_BYTES / max(int(recording["bytes"]), 1))
    if duration <= every:
        return [((0.0, duration), source)]
    rate = int(recording["sample_rate"])
    cuts = quiet_cuts(envelope(source, rate), every)
    bounds = [0.0, *cuts, duration]
    spans = list(zip(bounds, bounds[1:], strict=False))
    return list(zip(spans, split(source, cuts, folder, rate), strict=True))


def _shifted(timed: list[dict[str, Any]], offset: float) -> list[dict[str, Any]]:
    return [
        {**item, "start": round(item["start"] + offset, 3), "end": round(item["end"] + offset, 3)}
        for item in timed
    ]


# ── speech ───────────────────────────────────────────────────────────────────


def speak(
    body: SpeechCreate,
    *,
    actor: dict[str, Any],
    database_url: str | None = None,
    source: str = "api",
    stop: runs.Stop = runs.never,
) -> dict[str, Any]:
    """`body.text` spoken, kept as a recording. The provider is called outside any
    transaction; `stop` ends the request early (one already sent finishes, and is kept)."""
    with transaction(database_url, write=False) as db:
        provider = providers.find_row(db, body.provider_id)
        if not provider["enabled"]:
            raise Conflict(f"Provider '{provider['name']}' is disabled.")
        if reason := media.why_not(provider["kind"], provider["base_url"], SPEECH):
            raise Unprocessable(reason)
        catalog = provider["catalog_id"] or default_catalog(provider["kind"], provider["base_url"])
        rates = pricing.find_rates(db, catalog, body.model)
    record = runs.Recorder(
        provider=provider,
        model=body.model,
        prompt_key=SPEECH_KEY,
        version=None,
        rates=rates,
        database_url=database_url,
        source=source,
        user_id=actor["id"],
        job_id=None,
        capability=SPEECH,
    )
    request = {"text": body.text, "voice": body.voice, "instructions": body.instructions}
    spoken, _ = runs.call_with_retries(
        provider["id"],
        providers.spec_for(provider, body.model, temperature=None, max_tokens=None),
        partial(media.speak, text=body.text, voice=body.voice, instructions=body.instructions),
        request=request,
        record=record,
        retries=2,
        stop=stop,
        patience=runs.Patience(runs.MAX_WAIT_SECONDS),
    )
    with tempfile.TemporaryDirectory(prefix="speech-") as folder:
        made = Path(folder) / "speech"
        made.write_bytes(spoken.audio)
        try:
            flac, info, levels = _decode(made, Path(folder), SPEECH_RATE)
        except TooLong:
            record(spoken.usage, spoken.latency_ms, "error", _too_long(), request)
            raise Unprocessable(_too_long()) from None
        except AudioError:
            record(spoken.usage, spoken.latency_ms, "error", UNREADABLE, request)
            raise ProviderError(UNREADABLE) from None
        record(spoken.usage, spoken.latency_ms, "ok", None, request)
        recording = _keep(flac, info, levels, _title(body.text), "speech", actor, database_url)
    return {
        "recording": recording,
        "usage": {key: value for key, value in asdict(spoken.usage).items() if value},
        "cost_usd": pricing.cost_usd(rates, spoken.usage),
        "latency_ms": spoken.latency_ms,
        "model": body.model,
        "provider": provider["name"],
        "call_ids": record.call_ids,
    }


def _title(text: str) -> str:
    words = " ".join(text.split())
    return words if len(words) <= 80 else words[:79].rstrip() + "…"
