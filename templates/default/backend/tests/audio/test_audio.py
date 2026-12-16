import io
import json
import re
import socket
import threading
import wave
from collections.abc import Iterator
from pathlib import Path
from types import SimpleNamespace

import av
import httpx
import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.core.config import get_settings
from app.db.session import transaction
from app.features.audio import decode, service
from app.features.audio.decode import load_pcm
from app.llm import media
from app.llm.backends import ModelSpec, Usage
from app.llm.client import CallFailed
from app.workers import worker
from tests.conftest import ACCESS_KEY, add_provider

PNG = b"\x89PNG\r\n\x1a\n" + b"\x00" * 200


def tone(seconds: float, rate: int = 22050, quiet: tuple[tuple[float, float], ...] = ()) -> bytes:
    """WAV bytes: a 440 Hz tone, silent over each (start, end) in `quiet`."""
    t = np.arange(int(seconds * rate)) / rate
    samples = 0.5 * np.sin(2 * np.pi * 440 * t)
    for start, end in quiet:
        samples[int(start * rate) : int(end * rate)] = 0
    buffer = io.BytesIO()
    with wave.open(buffer, "wb") as out:
        out.setnchannels(1)
        out.setsampwidth(2)
        out.setframerate(rate)
        out.writeframes((samples * 32767).astype("<i2").tobytes())
    return buffer.getvalue()


def stored() -> list[Path]:
    root = Path(get_settings().data_dir)
    return [p for p in root.rglob("*") if p.is_file()] if root.exists() else []


def form(request: httpx.Request) -> dict:
    """A multipart request's fields (a repeated one as a list), the file's bytes as bytes."""
    boundary = request.headers["content-type"].split("boundary=")[1].encode()
    fields: dict[str, list] = {}
    for part in request.content.split(b"--" + boundary)[1:-1]:
        head, _, body = part[2:-2].partition(b"\r\n\r\n")
        name = re.search(rb'name="([^"]+)"', head).group(1).decode()  # type: ignore[union-attr]
        fields.setdefault(name, []).append(body if b"filename=" in head else body.decode())
    return {name: values[0] if len(values) == 1 else values for name, values in fields.items()}


class FakeAudio:
    """Answers OpenAI's audio endpoints through httpx.MockTransport. Transcription n (from
    1) says "part n", 0.1 s into what it was sent."""

    def __init__(self) -> None:
        self.transcriptions: list[dict] = []
        self.speeches: list[dict] = []
        self.failures: dict[int, int] = {}  # transcription n → the status it answers with
        self.seconds = 90.0
        self.speech = tone(1.0, rate=24000)

    def handler(self, request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/audio/speech"):
            self.speeches.append(json.loads(request.content))
            return httpx.Response(200, content=self.speech, headers={"content-type": "audio/wav"})
        fields = form(request)
        self.transcriptions.append(fields)
        n = len(self.transcriptions)
        if n in self.failures:
            error = {"error": {"message": "simulated failure", "type": "test"}}
            return httpx.Response(self.failures[n], json=error)
        if fields["response_format"] == "json":
            usage = {
                "type": "tokens",
                "input_tokens": 120,
                "output_tokens": 8,
                "total_tokens": 128,
                "input_token_details": {"audio_tokens": 100, "text_tokens": 20},
            }
            return httpx.Response(200, json={"text": f" part {n} ", "usage": usage})
        return httpx.Response(
            200,
            json={
                "text": f" part {n}",
                "language": "english",
                "duration": self.seconds,
                "words": [
                    {"word": "part", "start": 0.1, "end": 0.3},
                    {"word": str(n), "start": 0.3, "end": 0.5},
                ],
                "segments": [{"id": 0, "start": 0.0, "end": 0.5, "text": f" part {n}"}],
                "usage": {"type": "duration", "seconds": self.seconds},
            },
        )


@pytest.fixture()
def fake_audio(monkeypatch: pytest.MonkeyPatch) -> FakeAudio:
    fake = FakeAudio()
    original = media._openai

    def patched(spec: ModelSpec):
        transport = httpx.MockTransport(fake.handler)
        return original(spec).with_options(http_client=httpx.Client(transport=transport))

    monkeypatch.setattr(media, "_openai", patched)
    return fake


@pytest.fixture()
def any_client(any_database: str) -> Iterator[TestClient]:
    """A signed-in client on SQLite, and on MySQL too when TEST_DATABASE_URL is set."""
    from app.main import create_app

    with TestClient(create_app(any_database)) as test_client:
        response = test_client.post("/api/auth/login", json={"key": ACCESS_KEY})
        test_client.headers["X-CSRF-Token"] = response.json()["csrf_token"]
        yield test_client


def upload(client: TestClient, data: bytes, name: str = "Interview.wav") -> httpx.Response:
    return client.post(f"/api/uploads/recordings?name={name}", content=data)


def transcribe(client: TestClient, recording: dict, provider: dict, **body) -> dict:
    response = client.post(
        f"/api/audio/recordings/{recording['id']}/transcriptions",
        json={"provider_id": provider["id"], "model": "whisper-1", **body},
    )
    assert response.status_code == 201, response.text
    return response.json()


def transcript(client: TestClient, item: dict) -> dict:
    return client.get(f"/api/audio/transcriptions/{item['id']}").json()


def received(fake: FakeAudio, tmp_path: Path) -> list[float]:
    """The seconds of audio in each transcription request."""
    seconds = []
    for n, fields in enumerate(fake.transcriptions):
        path = tmp_path / f"sent-{n}.flac"
        path.write_bytes(fields["file"])
        seconds.append(load_pcm(path).size / 16000)
    return seconds


def test_an_upload_is_kept_as_flac_with_its_waveform(client: TestClient) -> None:
    response = upload(client, tone(2.0, quiet=((1.0, 2.0),)))
    assert response.status_code == 201, response.text
    item = response.json()
    assert item["name"] == "Interview.wav" and item["source"] == "upload"
    assert item["duration_s"] == pytest.approx(2.0, abs=0.01)
    assert item["sample_rate"] == 16000 and item["transcripts"] == 0
    assert item["url"] == f"/api/files/{item['file_id']}"

    served = client.get(item["url"])
    assert served.status_code == 200
    assert served.headers["content-type"] == "audio/flac"
    assert served.content[:4] == b"fLaC" and len(served.content) == item["bytes"]
    part = client.get(item["url"], headers={"Range": "bytes=0-3"})
    assert part.status_code == 206 and part.content == b"fLaC"

    full = client.get(f"/api/audio/recordings/{item['id']}/waveform?buckets=1000")
    assert full.status_code == 200 and "immutable" in full.headers["cache-control"]
    levels = full.json()["peaks"]
    assert len(levels) == 1000 and all(0 <= v <= 1 for v in levels)
    assert min(levels[:490]) > 0.9 and max(levels[510:]) < 0.05  # the tone, then silence
    bars = client.get(f"/api/audio/recordings/{item['id']}/waveform?buckets=20").json()
    assert len(bars["peaks"]) == 20 and bars["duration_s"] == item["duration_s"]
    assert min(bars["peaks"][:10]) > 0.9 and max(bars["peaks"][11:]) < 0.05
    for buckets in (8, 2000):
        wrong = client.get(f"/api/audio/recordings/{item['id']}/waveform?buckets={buckets}")
        assert wrong.status_code == 422
    assert client.get("/api/audio/recordings/gone/waveform").status_code == 404

    assert client.get(f"/api/audio/recordings/{item['id']}").json() == item
    assert client.get("/api/audio/recordings").json() == [item]


def test_a_file_without_audio_is_refused_and_nothing_is_kept(client: TestClient) -> None:
    for body in (PNG, b"hello, world", b"", b"fLaC" + b"\x00" * 64, tone(0)):
        refused = upload(client, body, name="nothing.wav")
        assert refused.status_code == 422, body[:8]
        assert refused.json()["detail"] == "That file has no audio."
    assert stored() == []
    assert client.get("/api/audio/recordings").json() == []


def test_an_upload_may_be_larger_than_a_json_body_up_to_its_own_limit(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The recordings upload takes up to APP_AUDIO_MAX_MB; Audio's JSON routes keep the
    1 MiB every JSON route has."""
    from app.main import MAX_BODY_BYTES

    wav = tone(30.0)
    assert len(wav) > MAX_BODY_BYTES
    assert upload(client, wav).status_code == 201
    speech = {"provider_id": "x", "model": "tts", "voice": "alloy", "text": "x" * len(wav)}
    assert client.post("/api/audio/speech", json=speech).status_code == 413
    monkeypatch.setenv("APP_AUDIO_MAX_MB", "1")
    get_settings.cache_clear()
    refused = upload(client, wav)
    assert refused.status_code == 413
    assert refused.json() == {"detail": "The file is larger than 1 MB."}


def limit_minutes(monkeypatch: pytest.MonkeyPatch, minutes: int) -> None:
    monkeypatch.setenv("APP_AUDIO_MAX_MINUTES", str(minutes))
    get_settings.cache_clear()


def counting_decodes(monkeypatch: pytest.MonkeyPatch) -> list[int]:
    """The samples of every frame decoded from now on."""
    decoded: list[int] = []
    original = decode._resampled

    def counted(container, fmt: str, rate: int):
        for frame in original(container, fmt, rate):
            decoded.append(frame.samples)
            yield frame

    monkeypatch.setattr(decode, "_resampled", counted)
    return decoded


def test_audio_longer_than_the_limit_is_refused_before_anything_is_stored(
    client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    limit_minutes(monkeypatch, 1)
    decoded = counting_decodes(monkeypatch)
    refused = upload(client, tone(61.0, rate=8000))
    assert refused.status_code == 422
    assert refused.json()["detail"] == (
        "That audio is longer than 1 minute, the longest a recording may be."
    )
    assert decoded == []  # the WAV header says how long it is: nothing was decoded
    assert stored() == [] and client.get("/api/audio/recordings").json() == []
    kept = upload(client, tone(59.0, rate=8000))
    assert kept.status_code == 201, kept.text


def test_decoding_stops_once_past_the_limit_when_the_container_does_not_say(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    source, dest = tmp_path / "long.wav", tmp_path / "out.flac"
    source.write_bytes(tone(5.0, rate=8000))
    monkeypatch.setattr(decode, "declared_seconds", lambda container: 0.0)
    decoded = counting_decodes(monkeypatch)
    with pytest.raises(decode.TooLong):
        decode.extract_audio(source, dest, max_seconds=1.0)
    assert not dest.exists()
    assert 16000 < sum(decoded) < 2 * 16000


def test_a_frame_too_long_to_resample_is_refused_before_the_resampler_sees_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A file may claim a rate of 1 Hz: one frame of 65535 samples would then be resampled
    whole into a billion samples, before the length check runs."""

    def frame(samples: int, rate: int) -> av.AudioFrame:
        made = av.AudioFrame.from_ndarray(
            np.zeros((1, samples), dtype=np.int16), format="s16", layout="mono"
        )
        made.sample_rate = rate
        return made

    seen: list = []

    class Resampler:
        def __init__(self, **options) -> None:
            pass

        def resample(self, frame):
            seen.append(frame)
            return []

    monkeypatch.setattr(decode.av, "AudioResampler", Resampler)
    ordinary, huge = frame(4096, 8000), frame(65535, 1)
    container = SimpleNamespace(
        streams=[SimpleNamespace(type="audio")], decode=lambda stream: iter([ordinary, huge])
    )
    with pytest.raises(decode.AudioError):
        list(decode._resampled(container, "s16", 16000))
    assert len(seen) == 1 and seen[0] is ordinary


def test_deleting_a_recording_takes_its_file_and_transcripts(
    any_client: TestClient, fake_audio: FakeAudio, any_database: str
) -> None:
    client, database = any_client, any_database
    provider = add_provider(client)
    item = upload(client, tone(1.0)).json()
    done = transcribe(client, item, provider)
    assert worker.process_one(database)
    queued = transcribe(client, item, provider)
    assert client.get(f"/api/audio/recordings/{item['id']}").json()["transcripts"] == 2
    assert len(stored()) == 1

    assert client.delete(f"/api/audio/recordings/{item['id']}").status_code == 204
    assert stored() == []
    assert client.get(item["url"]).status_code == 404
    for gone in (done, queued):
        assert client.get(f"/api/audio/transcriptions/{gone['id']}").status_code == 404
    assert client.get(f"/api/jobs/{queued['job_id']}").json()["status"] == "cancelled"
    assert not worker.process_one(database)  # its job never runs
    assert len(fake_audio.transcriptions) == 1
    assert client.get("/api/audio/recordings").json() == []
    assert client.delete(f"/api/audio/recordings/{item['id']}").status_code == 404


def test_a_transcription_keeps_its_words_and_costs_by_the_minute(
    client: TestClient, fake_audio: FakeAudio, database: str
) -> None:
    provider = add_provider(client)
    price = {"catalog_id": "openai", "model_id": "whisper-1", "units": {"audio_minute": 0.006}}
    assert client.put("/api/models/manual", json=price).status_code == 200
    item = upload(client, tone(2.0)).json()
    queued = transcribe(client, item, provider, language="en")
    assert queued["status"] == "queued" and queued["provider_name"] == "OpenAI"

    assert worker.process_one(database)
    done = transcript(client, queued)
    assert done["status"] == "completed" and done["text"] == "part 1"
    assert done["words"] == [
        {"text": "part", "start": 0.1, "end": 0.3},
        {"text": "1", "start": 0.3, "end": 0.5},
    ]
    assert done["segments"] == [{"text": "part 1", "start": 0.0, "end": 0.5}]
    assert done["usage"]["cost_usd"] == pytest.approx(0.009)
    [sent] = fake_audio.transcriptions
    assert sent["model"] == "whisper-1" and sent["language"] == "en"
    assert sent["response_format"] == "verbose_json"
    assert sent["timestamp_granularities[]"] == ["word", "segment"]
    assert sent["file"][:4] == b"fLaC"

    [call] = client.get("/api/usage/calls?capability=transcribe").json()
    assert call["prompt_key"] == ":audio.transcribe" and call["source"] == "job"
    assert call["audio_seconds"] == 90 and call["cost_usd"] == pytest.approx(0.009)
    [listed] = client.get(f"/api/audio/recordings/{item['id']}/transcriptions").json()
    assert listed["status"] == "completed" and listed["text"] == "part 1"
    assert "words" not in listed


def test_a_model_without_word_times_bills_its_tokens(
    client: TestClient, fake_audio: FakeAudio, database: str
) -> None:
    provider = add_provider(client)
    item = upload(client, tone(1.0)).json()
    queued = transcribe(client, item, provider, model="gpt-4o-mini-transcribe")
    worker.process_one(database)
    done = transcript(client, queued)
    assert done["status"] == "completed" and done["text"] == "part 1"
    assert done["words"] == [] and done["segments"] == []
    [sent] = fake_audio.transcriptions
    assert sent["response_format"] == "json" and "timestamp_granularities[]" not in sent
    with transaction(database) as db:
        call = db.execute(
            "SELECT input_tokens, output_tokens, usage_detail, audio_seconds FROM trans_llm_calls"
        ).fetchone()
    assert dict(call) == {
        "input_tokens": 120,
        "output_tokens": 8,
        "usage_detail": '{"input_audio_tokens":100}',
        "audio_seconds": 0,
    }


def test_a_long_recording_is_sent_in_parts_cut_in_its_pauses(
    client: TestClient,
    fake_audio: FakeAudio,
    database: str,
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
) -> None:
    monkeypatch.setattr(service, "CHUNK_SECONDS", 1.0)
    provider = add_provider(client)
    item = upload(client, tone(2.5, quiet=((0.7, 1.0), (1.6, 1.9)))).json()
    queued = transcribe(client, item, provider)
    worker.process_one(database)
    done = transcript(client, queued)
    assert done["status"] == "completed" and done["text"] == "part 1 part 2 part 3"
    assert done["progress"] == {"done": 3, "total": 3, "message": "done"}

    # Each part's first word is 0.1 s into it; the cuts fall in the pauses.
    first, second, third = (w["start"] - 0.1 for w in done["words"] if w["text"] == "part")
    assert first == pytest.approx(0) and 0.7 < second < 1.0 and 1.6 < third < 1.9
    assert [s["start"] for s in done["segments"]] == pytest.approx([first, second, third])
    lengths = received(fake_audio, tmp_path)
    assert lengths == pytest.approx([second, third - second, 2.5 - third], abs=0.002)


def test_a_requeued_transcription_skips_the_parts_it_finished(
    any_client: TestClient,
    fake_audio: FakeAudio,
    any_database: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, database = any_client, any_database
    monkeypatch.setattr(service, "CHUNK_SECONDS", 1.0)
    provider = add_provider(client)
    item = upload(client, tone(2.5, quiet=((0.7, 1.0), (1.6, 1.9)))).json()
    fake_audio.failures = {2: 400}
    queued = transcribe(client, item, provider)
    worker.process_one(database)
    failed = transcript(client, queued)
    assert failed["status"] == "failed" and "simulated failure" in failed["error"]
    assert failed["job_status"] == "failed" and len(fake_audio.transcriptions) == 2

    requeued = client.post(f"/api/jobs/{queued['job_id']}/requeue")
    assert requeued.status_code == 202, requeued.text
    again = transcript(client, queued)
    assert again["status"] == "queued" and again["error"] is None
    worker.process_one(database)
    done = transcript(client, queued)
    # Part 1 came from the first run; parts 2 and 3 were the third and fourth requests.
    assert done["status"] == "completed" and done["text"] == "part 1 part 3 part 4"
    assert len(fake_audio.transcriptions) == 4
    assert done["usage"]["calls"] == 4 and done["usage"]["errors"] == 1


def test_a_stopped_transcription_resumes_after_the_parts_it_finished(
    any_client: TestClient,
    fake_audio: FakeAudio,
    any_database: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, database = any_client, any_database
    monkeypatch.setattr(service, "CHUNK_SECONDS", 1.0)
    provider = add_provider(client)
    item = upload(client, tone(2.5, quiet=((0.7, 1.0), (1.6, 1.9)))).json()
    fake_audio.failures = {2: 400}
    queued = transcribe(client, item, provider)
    assert queued["resumable"] is False
    waiting = client.post(f"/api/audio/transcriptions/{queued['id']}/resume")
    assert waiting.status_code == 409
    worker.process_one(database)
    failed = transcript(client, queued)
    assert failed["status"] == "failed" and failed["resumable"] is True

    resumed = client.post(f"/api/audio/transcriptions/{queued['id']}/resume")
    assert resumed.status_code == 200, resumed.text
    assert resumed.json()["status"] == "queued" and resumed.json()["resumable"] is False
    assert resumed.json()["job_id"] == queued["job_id"]
    worker.process_one(database)
    done = transcript(client, queued)
    assert done["status"] == "completed" and done["text"] == "part 1 part 3 part 4"
    assert len(fake_audio.transcriptions) == 4 and done["resumable"] is False
    finished = client.post(f"/api/audio/transcriptions/{queued['id']}/resume")
    assert finished.status_code == 409
    assert client.post("/api/audio/transcriptions/gone/resume").status_code == 404


def test_a_cancelled_transcription_can_be_resumed(
    client: TestClient, fake_audio: FakeAudio, database: str
) -> None:
    provider = add_provider(client)
    queued = transcribe(client, upload(client, tone(1.0)).json(), provider)
    assert client.post(f"/api/jobs/{queued['job_id']}/cancel").status_code == 200
    cancelled = transcript(client, queued)
    assert cancelled["status"] == "failed" and cancelled["resumable"] is True
    resumed = client.post(f"/api/audio/transcriptions/{queued['id']}/resume")
    assert resumed.status_code == 200 and resumed.json()["status"] == "queued"
    worker.process_one(database)
    assert transcript(client, queued)["text"] == "part 1"


def test_only_the_lease_holder_writes_a_transcript(
    client: TestClient, fake_audio: FakeAudio, database: str
) -> None:
    from app.core.exceptions import Cancelled
    from app.workers.handlers import JobContext

    provider = add_provider(client)
    queued = transcribe(client, upload(client, tone(1.0)).json(), provider)
    stale = JobContext(queued["job_id"], database, None, lambda: False, lease_token="not-mine")
    with pytest.raises(Cancelled):
        service.run_transcription({"transcript_id": queued["id"]}, stale)
    assert transcript(client, queued)["status"] == "queued"
    assert fake_audio.transcriptions == []
    job = client.post("/api/jobs", json={"kind": "audio.transcribe", "payload": {"x": 1}})
    assert job.status_code == 422


def test_speech_is_kept_as_a_recording_and_billed_by_the_character(
    client: TestClient, fake_audio: FakeAudio
) -> None:
    provider = add_provider(client)
    price = {"catalog_id": "openai", "model_id": "tts-test", "units": {"characters": 15}}
    assert client.put("/api/models/manual", json=price).status_code == 200
    text = "Hello there, this is a test of speech."
    response = client.post(
        "/api/audio/speech",
        json={
            "provider_id": provider["id"],
            "model": "tts-test",
            "text": text,
            "voice": "alloy",
            "instructions": "Cheerful.",
        },
    )
    assert response.status_code == 201, response.text
    made = response.json()
    recording = made["recording"]
    assert recording["source"] == "speech" and recording["name"] == text
    assert recording["sample_rate"] == 24000
    assert recording["duration_s"] == pytest.approx(1.0, abs=0.01)
    assert made["usage"] == {"characters": len(text)}
    assert made["cost_usd"] == pytest.approx(len(text) * 15 / 1_000_000)
    assert fake_audio.speeches == [
        {
            "input": text,
            "model": "tts-test",
            "voice": "alloy",
            "instructions": "Cheerful.",
            "response_format": "wav",
        }
    ]
    [call] = client.get("/api/usage/calls?capability=speech").json()
    assert call["prompt_key"] == ":audio.speech" and call["source"] == "dashboard"
    assert call["characters"] == len(text) and call["id"] in made["call_ids"]
    assert client.get(recording["url"]).content[:4] == b"fLaC"
    assert [r["id"] for r in client.get("/api/audio/recordings").json()] == [recording["id"]]


def test_speech_that_cannot_be_decoded_is_recorded_as_an_error(
    client: TestClient, fake_audio: FakeAudio
) -> None:
    provider = add_provider(client)
    fake_audio.speech = b"RIFF\x00\x00\x00\x00WAVEnot really"
    body = {"provider_id": provider["id"], "model": "tts-test", "text": "Hi", "voice": "alloy"}
    response = client.post("/api/audio/speech", json=body)
    assert response.status_code == 502
    [call] = client.get("/api/usage/calls?capability=speech").json()
    assert call["status"] == "error" and call["characters"] == 2
    assert stored() == []


def test_speech_longer_than_the_limit_is_refused_and_recorded(
    client: TestClient, fake_audio: FakeAudio, monkeypatch: pytest.MonkeyPatch
) -> None:
    provider = add_provider(client)
    limit_minutes(monkeypatch, 1)
    fake_audio.speech = tone(61.0, rate=8000)
    body = {"provider_id": provider["id"], "model": "tts-test", "text": "Hi", "voice": "alloy"}
    response = client.post("/api/audio/speech", json=body)
    assert response.status_code == 422
    assert "longer than 1 minute," in response.json()["detail"]
    [call] = client.get("/api/usage/calls?capability=speech").json()
    assert call["status"] == "error" and call["characters"] == 2
    assert stored() == [] and client.get("/api/audio/recordings").json() == []


def test_providers_that_cannot_hear_or_speak_are_refused(client: TestClient) -> None:
    anthropic = add_provider(
        client, name="Anthropic", kind="anthropic", base_url="", catalog_id="anthropic"
    )
    item = upload(client, tone(1.0)).json()
    heard = client.post(
        f"/api/audio/recordings/{item['id']}/transcriptions",
        json={"provider_id": anthropic["id"], "model": "claude-test"},
    )
    assert heard.status_code == 422
    assert heard.json()["detail"] == "Anthropic providers can't transcribe audio here yet."
    spoken = client.post(
        "/api/audio/speech",
        json={"provider_id": anthropic["id"], "model": "claude-test", "text": "Hi", "voice": "x"},
    )
    assert spoken.status_code == 422
    assert spoken.json()["detail"] == "Anthropic providers can't speak text here yet."
    assert client.get(f"/api/audio/recordings/{item['id']}/transcriptions").json() == []
    assert client.get("/api/jobs").json()["jobs"] == []

    openai = add_provider(client)
    for wrong in ({"language": "english!"}, {"model": ""}):
        body = {"provider_id": openai["id"], "model": "whisper-1", **wrong}
        assert (
            client.post(f"/api/audio/recordings/{item['id']}/transcriptions", json=body).status_code
            == 422
        )
    body = {"provider_id": openai["id"], "model": "tts", "text": "x" * 4097, "voice": "alloy"}
    assert client.post("/api/audio/speech", json=body).status_code == 422
    missing = {"provider_id": openai["id"], "model": "whisper-1"}
    assert client.post("/api/audio/recordings/gone/transcriptions", json=missing).status_code == 404


def test_gemini_hears_and_speaks_through_generate_content(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    from google.genai import errors, types

    pcm = (np.sin(np.arange(2400) / 4) * 8000).astype("<i2").tobytes()
    answers: list = [
        types.GenerateContentResponse(
            candidates=[types.Candidate(content=types.Content(parts=[types.Part(text=" Hello ")]))],
            usage_metadata=types.GenerateContentResponseUsageMetadata(
                prompt_token_count=60,
                candidates_token_count=4,
                prompt_tokens_details=[
                    types.ModalityTokenCount(modality="AUDIO", token_count=50),
                    types.ModalityTokenCount(modality="TEXT", token_count=10),
                ],
            ),
        ),
        types.GenerateContentResponse(
            candidates=[
                types.Candidate(
                    content=types.Content(
                        parts=[
                            types.Part(
                                inline_data=types.Blob(
                                    data=pcm, mime_type="audio/L16;codec=pcm;rate=24000"
                                )
                            )
                        ]
                    )
                )
            ],
            usage_metadata=types.GenerateContentResponseUsageMetadata(
                prompt_token_count=8,
                candidates_token_count=100,
                candidates_tokens_details=[
                    types.ModalityTokenCount(modality="AUDIO", token_count=100)
                ],
            ),
        ),
        errors.ClientError(429, {"error": {"code": 429, "message": "Slow down."}}),
    ]
    asked: list[dict] = []

    def generate_content(**request):
        asked.append(request)
        answer = answers.pop(0)
        if isinstance(answer, Exception):
            raise answer
        return answer

    client = SimpleNamespace(models=SimpleNamespace(generate_content=generate_content))
    monkeypatch.setattr(media, "_google", lambda spec: client)
    spec = ModelSpec("google", "chat", "gemini-test", "", "", {"api_key": "k"}, None, None, 30)
    clip = tmp_path / "clip.flac"
    clip.write_bytes(b"fLaC")

    heard = media.transcribe(spec, clip, "audio/flac", "pt")
    assert heard.text == "Hello" and heard.words == [] and heard.segments == []
    assert heard.usage == Usage(input_tokens=60, output_tokens=4, input_audio_tokens=50)
    part, ask = asked[0]["contents"]
    assert part.inline_data.mime_type == "audio/flac" and ask.endswith("The speech is in pt.")

    spoken = media.speak(spec, "Hi there", "Kore", "Say it warmly")
    assert asked[1]["contents"] == "Say it warmly: Hi there"
    voice = asked[1]["config"].speech_config.voice_config.prebuilt_voice_config
    assert voice.voice_name == "Kore"
    assert spoken.mime == "audio/wav"
    with wave.open(io.BytesIO(spoken.audio)) as played:
        assert (played.getframerate(), played.getnframes()) == (24000, 2400)
    assert spoken.usage == Usage(input_tokens=8, output_tokens=100, output_audio_tokens=100)

    with pytest.raises(CallFailed) as failed:
        media.transcribe(spec, clip, "audio/flac", None)
    assert failed.value.rate_limited and failed.value.retryable
    assert "rate-limited" in failed.value.message


def test_recordings_page_with_an_offset_and_say_how_many(client: TestClient, database: str) -> None:
    made = [upload(client, tone(1.0), name=f"Clip {n}.wav").json() for n in range(3)]
    with transaction(database) as db:
        for n, rec in enumerate(made):
            stamp_at = f"2026-01-0{n + 1}T10:00:00.000+00:00"
            db.execute("UPDATE trans_recordings SET created_at=? WHERE id=?", (stamp_at, rec["id"]))
    page = client.get("/api/audio/recordings?limit=1&offset=2")
    assert [r["id"] for r in page.json()] == [made[0]["id"]]
    assert page.headers["X-Total-Count"] == "3"


def test_uploads_and_speech_run_on_audios_own_threads(
    client: TestClient, fake_audio: FakeAudio, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Not on asyncio's default executor, which the playground, runs and Flows wait on."""
    connects: list[object] = []

    def offline(*args, **kwargs):
        connects.append(args)
        raise OSError("No network in this test.")

    monkeypatch.setattr(socket.socket, "connect", offline)
    monkeypatch.setattr(socket, "getaddrinfo", offline)
    threads: list[str] = []

    def watch(name: str) -> None:
        original = getattr(service, name)

        def watched(*args, **kwargs):
            threads.append(threading.current_thread().name.rsplit("_", 1)[0])
            return original(*args, **kwargs)

        monkeypatch.setattr(service, name, watched)

    watch("ingest")
    watch("speak")
    assert upload(client, tone(1.0)).status_code == 201
    provider = add_provider(client, base_url="http://192.0.2.1/v1")
    body = {"provider_id": provider["id"], "model": "tts-test", "text": "Hi", "voice": "alloy"}
    response = client.post("/api/audio/speech", json=body)
    assert response.status_code == 201, response.text
    assert threads == ["audio-decode", "audio-speech"]
    assert connects == []
