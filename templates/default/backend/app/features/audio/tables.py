"""Audio's tables, on the one metadata (app/db/tables.py). Revision 0015
(alembic/versions/audio/) makes them."""

import sqlalchemy as sa

from app.db.tables import MYSQL, large_text, metadata, ts

# A recording: the audio of an upload (or of speech a model made), kept as mono FLAC in
# trans_stored_files, with its loudness for a waveform worked out once.
recordings = sa.Table(
    "trans_recordings",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("name", sa.String(255), nullable=False, server_default=""),
    sa.Column("file_id", sa.String(80), nullable=False),  # the FLAC (trans_stored_files)
    sa.Column("source", sa.String(20), nullable=False),
    sa.Column("duration_s", sa.Double(), nullable=False),
    sa.Column("sample_rate", sa.Integer(), nullable=False),
    sa.Column("bytes", sa.BigInteger(), nullable=False),
    sa.Column("peaks", large_text(), nullable=False),  # JSON: 1000 loudness values, 0–1
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    sa.Index("ix_recordings_created_at", "created_at"),
    sa.CheckConstraint("source IN ('upload','speech')", name="valid_source"),
    **MYSQL,
)

# A transcription of a recording, made by an `audio.transcribe` job. A long recording is
# sent in parts; `parts` keeps the ones done, so a requeued job carries on after them.
transcripts = sa.Table(
    "trans_transcripts",
    metadata,
    sa.Column("id", sa.String(80), primary_key=True),
    sa.Column("recording_id", sa.String(80), nullable=False),
    sa.Column("provider_id", sa.String(80), nullable=False),
    sa.Column("provider_name", sa.String(160), nullable=False, server_default=""),
    sa.Column("model", sa.String(200), nullable=False),
    sa.Column("language", sa.String(20), nullable=True),  # asked for; NULL = the model tells
    sa.Column("status", sa.String(20), nullable=False),
    sa.Column("text", large_text(), nullable=True),
    sa.Column("words", large_text(), nullable=True),  # JSON [{text, start, end}], seconds
    sa.Column("segments", large_text(), nullable=True),  # JSON [{text, start, end}]
    sa.Column("parts", large_text(), nullable=True),  # JSON: the parts transcribed so far
    sa.Column("error", sa.String(1000), nullable=True),
    sa.Column("job_id", sa.String(80), nullable=True),
    sa.Column("created_by", sa.String(80), nullable=True),
    ts("created_at"),
    ts("finished_at", nullable=True),
    sa.Index("ix_transcripts_recording_id", "recording_id", "created_at"),
    sa.CheckConstraint("status IN ('queued','running','completed','failed')", name="valid_status"),
    **MYSQL,
)
