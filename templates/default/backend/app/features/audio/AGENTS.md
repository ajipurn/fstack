# Audio: backend

Audio keeps recordings, transcribes them and makes speech. These are its own rules; the
project's are in `../../../../AGENTS.md`, and the page's notes in
`frontend/src/features/audio/AGENTS.md`.

## Where it lives

- `routes.py`: `/api/audio`, the recordings, transcriptions and speech.
- `uploads.py`: `POST /api/uploads/recordings`, the one route that takes a large body
  (up to `APP_AUDIO_MAX_MB`).
- `service.py`: what the routes and the job do. `decode.py`: PyAV. `lanes.py`: the
  threads an upload's decode and speech run on.
- `tables.py`: `trans_recordings` and `trans_transcripts`, made by revision 0015
  (`backend/alembic/versions/audio/`), which adopts them in a database that has them.
- `handlers.py`: the `audio.transcribe` job. `permissions.py`: `AudioPermission`,
  `audio.view` and `audio.edit`. `schemas.py`: the request bodies.
- Tests in `backend/tests/audio/`. It needs `av` and `numpy` (`backend/pyproject.toml`);
  nothing outside these folders and `frontend/src/features/audio/` imports it.

## Rules

- Audio is decoded only by `decode.py` (PyAV), and only after `services/files.sniff` names
  an audio or video type: FFmpeg's playlist formats can open other files.
- A recording keeps only its audio, as mono FLAC (`files.store`, purpose `recording` or
  `speech`), with its waveform worked out once. Decoding takes a while, so it holds no
  transaction. Audio longer than `APP_AUDIO_MAX_MINUTES` is refused before anything is
  stored.
- The routes run an upload's decode and speech on `lanes.py`'s threads, never
  `asyncio.to_thread` (the playground, runs and Flows wait on those), one piece of a
  person's at a time on each: their next waits until it ends.
- Transcription and speech go through `app/llm/media.py`, the core's, which says which
  providers can (`media.why_not`). Each request is a row in `trans_llm_calls` under a
  reserved key, `:audio.transcribe` or `:audio.speech`.
- A transcription is an `audio.transcribe` job. A recording longer than one request takes
  (`CHUNK_SECONDS`, `CHUNK_BYTES`) is cut at quiet moments and sent in parts. Every write
  to a transcript is fenced by the job's lease (`_update`): each part goes into `parts`
  as it is done, so a requeued job carries on after the parts it finished.
- Speech is made while the request waits, and kept as a recording. Closing the request
  stops it: no new provider request or retry starts.
- Deleting a recording takes its transcripts, cancels their jobs still queued or running,
  and removes its file's bytes once that has committed.
