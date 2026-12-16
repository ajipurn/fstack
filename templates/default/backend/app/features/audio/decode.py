"""Decoding audio with PyAV (FFmpeg bundled; no system ffmpeg needed).

A recording keeps only its audio, as mono FLAC: lossless, about half the size of WAV,
and taken by every provider that transcribes. Long files are read as a stream, never
whole into memory: `envelope` measures loudness block by block, and `split` cuts a
recording into parts in one pass.
"""

from collections.abc import Iterator, Sequence
from dataclasses import dataclass
from fractions import Fraction
from pathlib import Path
from typing import Any

import av
import numpy as np

RATE = 16_000
STEP_S = 0.01
PAUSE_S = 0.2
# The longest one decoded frame may last. The resampler turns a frame into one frame whole,
# so a file that claims a rate of 1 Hz would have one frame of 65535 samples come out as a
# billion. Real codecs' frames last well under this (FLAC's largest, 8 s at 8 kHz).
FRAME_MAX_S = 30


class AudioError(ValueError):
    """The file can't be used as audio (no audio stream, undecodable, empty)."""


class TooLong(AudioError):
    """The audio lasts longer than the caller allows."""


@dataclass(frozen=True)
class AudioInfo:
    duration_s: float
    sample_rate: int
    bytes: int


def _audio_stream(container: Any) -> Any:
    return next((s for s in container.streams if s.type == "audio"), None)


def declared_seconds(container: Any) -> float:
    """How long the container says its audio lasts: 0 when it doesn't say (a stream, a
    recording a browser made) or has no audio."""
    stream = _audio_stream(container)
    if stream is None:
        return 0.0
    if stream.duration and stream.time_base:
        return float(stream.duration * stream.time_base)
    return container.duration / av.time_base if container.duration else 0.0


def _resampled(container: Any, fmt: str, rate: int) -> Iterator[av.AudioFrame]:
    """The first audio stream as mono `fmt` at `rate`, the resampler's tail included."""
    stream = _audio_stream(container)
    if stream is None:
        raise AudioError("The file has no audio stream.")
    resampler = av.AudioResampler(format=fmt, layout="mono", rate=rate)
    for frame in container.decode(stream):
        if frame.samples > FRAME_MAX_S * frame.sample_rate:
            raise AudioError("The audio has a frame too long to resample.")
        yield from resampler.resample(frame)
    yield from resampler.resample(None)


def extract_audio(
    source: Path, dest: Path, rate: int = RATE, max_seconds: float | None = None
) -> AudioInfo:
    """Decode any audio or video file and write its audio as mono FLAC at `rate`. Audio
    longer than `max_seconds` raises TooLong: at once when the container says so, else
    as soon as decoding passes it."""
    samples = 0
    most = None if max_seconds is None else round(max_seconds * rate)
    try:
        with av.open(str(source)) as container:
            if max_seconds is not None and declared_seconds(container) > max_seconds:
                raise TooLong("The audio is too long.")
            with av.open(str(dest), "w", format="flac") as out:
                encoder = out.add_stream("flac", rate=rate, layout="mono")
                for frame in _resampled(container, "s16", rate):
                    samples += frame.samples
                    if most is not None and samples > most:
                        raise TooLong("The audio is too long.")
                    out.mux(encoder.encode(frame))
                out.mux(encoder.encode(None))
    except AudioError:
        dest.unlink(missing_ok=True)
        raise
    except (av.FFmpegError, OSError, ValueError) as exc:
        dest.unlink(missing_ok=True)
        raise AudioError("The file isn't readable audio or video.") from exc
    if samples == 0:
        dest.unlink(missing_ok=True)
        raise AudioError("The audio is empty.")
    return AudioInfo(round(samples / rate, 3), rate, dest.stat().st_size)


def _blocks(path: Path, fmt: str, rate: int) -> Iterator[np.ndarray]:
    try:
        with av.open(str(path)) as container:
            for frame in _resampled(container, fmt, rate):
                yield frame.to_ndarray().reshape(-1)
    except (av.FFmpegError, OSError) as exc:
        raise AudioError("The audio can't be decoded.") from exc


def load_pcm(path: Path, rate: int = RATE) -> np.ndarray:
    """Mono float32 samples in [-1, 1] at `rate`: the whole file, in memory."""
    chunks = list(_blocks(path, "flt", rate))
    if not chunks:
        raise AudioError("The audio is empty.")
    return np.concatenate(chunks).astype(np.float32)


def envelope(path: Path, rate: int = RATE, step_s: float = STEP_S) -> np.ndarray:
    """Loudness (RMS) of each `step_s` of the file, read as a stream. The RMS of a run of
    these values is the RMS of the samples they cover, so `peaks` takes them as it takes
    samples."""
    size = max(1, round(rate * step_s))
    levels: list[np.ndarray] = []
    carry = np.zeros(0, dtype=np.float64)
    for block in _blocks(path, "flt", rate):
        samples = np.concatenate([carry, block.astype(np.float64)])
        whole = samples.size - samples.size % size
        if whole:
            levels.append(np.sqrt(np.mean(np.square(samples[:whole].reshape(-1, size)), axis=1)))
        carry = samples[whole:]
    if carry.size:
        levels.append(np.sqrt(np.mean(np.square(carry), keepdims=True)))
    return np.concatenate(levels) if levels else np.zeros(0)


def peaks(pcm: np.ndarray, buckets: int) -> list[float]:
    """Loudness per time slice for a bar waveform: the RMS of each of `buckets` equal
    slices (a slice shorter than one value repeats its neighbour's), scaled so the loud
    end of the recording (99th percentile) reaches 1, and gently compressed so quiet
    speech still shows. Values in [0, 1]."""
    if buckets < 1 or pcm.size == 0:
        return []
    edges = np.linspace(0, pcm.size, buckets + 1).astype(int)
    starts = np.minimum(edges[:-1], pcm.size - 1)
    ends = np.maximum(edges[1:], starts + 1)
    energy = np.concatenate([[0.0], np.cumsum(np.square(pcm.astype(np.float64)))])
    rms = np.sqrt(np.maximum(energy[ends] - energy[starts], 0) / (ends - starts))
    top = float(np.percentile(rms, 99))
    if top <= 0:
        return [0.0] * buckets
    scaled = np.clip(rms / top, 0, 1) ** 0.7
    return [round(float(v), 3) for v in scaled]


def quiet_cuts(levels: np.ndarray, every_s: float, step_s: float = STEP_S) -> list[float]:
    """Where to cut a recording (its `envelope`) into parts of at most `every_s` seconds:
    at the quietest pause in the last quarter (30 s at most) before each mark, so a cut
    falls between words rather than through one."""
    window = max(1, round(PAUSE_S / step_s))
    quiet = np.convolve(np.square(levels), np.ones(window) / window, mode="same")
    search = max(1, round(min(30.0, every_s / 4) / step_s))
    cuts: list[float] = []
    last = 0
    while (levels.size - last) * step_s > every_s:
        mark = last + max(1, int(every_s / step_s))
        low = max(last + 1, mark - search)
        cut = low + int(np.argmin(quiet[low : mark + 1]))
        cuts.append(round(cut * step_s, 3))
        last = cut
    return cuts


class _FlacWriter:
    def __init__(self, path: Path, rate: int) -> None:
        self.rate = rate
        self.written = 0
        self.out: Any = av.open(str(path), "w", format="flac")
        self.encoder = self.out.add_stream("flac", rate=rate, layout="mono")

    def write(self, samples: np.ndarray) -> None:
        frame = av.AudioFrame.from_ndarray(samples.reshape(1, -1), format="s16", layout="mono")
        frame.sample_rate = self.rate
        frame.pts = self.written
        frame.time_base = Fraction(1, self.rate)
        self.written += samples.size
        self.out.mux(self.encoder.encode(frame))

    def close(self) -> None:
        self.out.mux(self.encoder.encode(None))
        self.out.close()


def split(source: Path, cuts: Sequence[float], folder: Path, rate: int) -> list[Path]:
    """The recording cut at `cuts` (seconds, ascending, inside it) into mono FLAC files in
    `folder`, in one pass over its audio."""
    paths = [folder / f"part-{i:04d}.flac" for i in range(len(cuts) + 1)]
    ends = [round(cut * rate) for cut in cuts]
    part = position = 0
    writer = _FlacWriter(paths[0], rate)
    try:
        for block in _blocks(source, "s16", rate):
            while block.size:
                if part < len(ends) and position >= ends[part]:
                    writer.close()
                    part += 1
                    writer = _FlacWriter(paths[part], rate)
                    continue
                take = block.size if part == len(ends) else min(block.size, ends[part] - position)
                writer.write(block[:take])
                block = block[take:]
                position += take
    finally:
        writer.close()
    if part < len(ends):
        raise AudioError("The audio ends before its last cut.")
    return paths
