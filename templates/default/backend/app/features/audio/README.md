# Audio

**Audio** keeps recordings: upload audio or video files, or record from the microphone.
Each one is decoded to mono 16 kHz FLAC with PyAV (FFmpeg comes with it), with a waveform
computed once. Only audio and video types are decoded: FFmpeg's playlist formats could
read other files. **Transcribe** queues an `audio.transcribe` job, so run the worker. It
works on OpenAI and OpenAI-compatible endpoints and on Gemini. Whisper models give each
word's time, and a word in the transcript seeks the player. A recording over about 24 MB
or 10 minutes goes in parts, cut at quiet moments. A requeued job skips the parts it
finished, and **Resume** on a transcript does that. **Speech** speaks text in a voice and
keeps the result as a recording. A provider that can't transcribe or speak (Anthropic,
Bedrock, Workers AI) answers 422 with the reason.

An upload streams to `POST /api/uploads/recordings?name=…` as a raw body (`upload()` in
`frontend/src/lib/api.ts`), capped at `APP_AUDIO_MAX_MB` (500), and a recording lasts
`APP_AUDIO_MAX_MINUTES` (240) at most. The rest of its API is under `/api/audio`:
`recordings` (paged with `limit` and `offset`, `X-Total-Count` says how many), a
recording's `waveform` and `transcriptions`, `transcriptions/{id}` (and `/resume`), and
`speech`.

Roles: `audio.view` looks at recordings and transcripts, and `audio.edit` uploads,
transcribes, speaks and deletes them. Admin and Editor hold both, and Viewer `audio.view`.

Audio is a feature: its code is in `backend/app/features/audio/` and
`frontend/src/features/audio/`, its tables come from revision 0015
(`backend/alembic/versions/audio/`), and its tests are in `backend/tests/audio/`.
