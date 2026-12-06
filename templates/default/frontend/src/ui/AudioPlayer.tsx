import { Pause, Play } from "@gravity-ui/icons";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type PointerEvent, type Ref } from "react";
import { clock } from "../lib/format";
import { Button } from "./Button";
import { cn } from "./cn";

export type PlayerHandle = {
  /** Moves the playhead to `seconds` and plays from there (unless `play` is false). */
  seek: (seconds: number, play?: boolean) => void;
};

/** Only one recording plays at a time across the page. */
let playing: HTMLAudioElement | null = null;

/**
 * One audio element per source, shared by every player drawn for it, so they show the same
 * position and either can play, pause or seek. The last player to go pauses it and lets it go.
 */
const shared = new Map<string, { el: HTMLAudioElement; views: number }>();

/** The shared element is external state, not React's: moving its playhead is a plain call. */
function moveTo(el: HTMLAudioElement, seconds: number) {
  el.currentTime = seconds;
}

function useSharedAudio(src: string): HTMLAudioElement {
  const el = useMemo(() => {
    const found = shared.get(src)?.el;
    if (found) return found;
    const created = new Audio();
    created.preload = "metadata";
    created.src = src;
    shared.set(src, { el: created, views: 0 });
    return created;
  }, [src]);
  useEffect(() => {
    const entry = shared.get(src) ?? { el, views: 0 };
    shared.set(src, entry);
    entry.views += 1;
    return () => {
      entry.views -= 1;
      if (entry.views > 0) return;
      el.pause();
      shared.delete(src);
      if (playing === el) playing = null;
    };
  }, [el, src]);
  return el;
}

const BAR = 2; // px
const GAP = 2; // px

/**
 * The waveform's bars as one SVG mask, drawn at the track's real pixel size so the rounded
 * bars stay crisp. One masked element then shows played / hovered / unplayed as a gradient,
 * so progress costs a single style write per frame: no per-bar DOM to restyle.
 */
function barMask(peaks: number[], width: number, height: number): string | null {
  const count = Math.floor((width + GAP) / (BAR + GAP));
  if (count < 2 || height <= 0 || !peaks.length) return null;
  const rects: string[] = [];
  for (let i = 0; i < count; i++) {
    // Each bar shows the loudest slice it covers, so short words don't vanish.
    const from = Math.floor((i * peaks.length) / count);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / count));
    let level = 0;
    for (let j = from; j < to; j++) level = Math.max(level, peaks[j] ?? 0);
    const h = Math.max(2, Math.round(level * height));
    rects.push(`<rect x="${i * (BAR + GAP)}" y="${(height - h) / 2}" width="${BAR}" height="${h}" rx="1"/>`);
  }
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${rects.join("")}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/**
 * A compact audio player: play/pause, a scrubber and the time. The scrubber is a native range
 * (keyboard, pointer capture and 1:1 dragging for free); while playing, its fill follows the
 * audio every frame by writing --p straight onto the elements that draw it, so nothing
 * re-renders 60 times a second. With `peaks` the track becomes a bar waveform (undefined =
 * plain track; null = waveform still loading, so the space is already reserved). Players of
 * the same `src` share one audio element and stay in step; `ref` seeks from outside (a
 * transcript's word).
 */
export function AudioPlayer({
  src,
  duration,
  peaks,
  label = "audio",
  ref,
}: {
  src: string;
  /** Seconds, until the audio's own length is known. */
  duration: number;
  peaks?: number[] | null;
  /** What plays, for the buttons' names ("Play {label}"). */
  label?: string;
  ref?: Ref<PlayerHandle>;
}) {
  const el = useSharedAudio(src);
  const range = useRef<HTMLInputElement>(null);
  const track = useRef<HTMLDivElement>(null);
  const wave = useRef<HTMLDivElement>(null);
  const hoverTime = useRef<HTMLSpanElement>(null);
  const scrubbing = useRef(false);
  const [total, setTotal] = useState(() => (Number.isFinite(el.duration) && el.duration > 0 ? el.duration : duration));
  const [time, setTime] = useState(() => el.currentTime);
  const [isPlaying, setPlaying] = useState(() => !el.paused);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const tall = peaks !== undefined;
  const mask = useMemo(() => (peaks ? barMask(peaks, size.width, size.height) : null), [peaks, size]);

  const show = useCallback(
    (seconds: number) => {
      const p = String(total ? Math.min(1, seconds / total) : 0);
      const input = range.current;
      if (input) {
        input.value = String(seconds);
        input.style.setProperty("--p", p);
      }
      wave.current?.style.setProperty("--p", p);
    },
    [total],
  );

  function play() {
    if (playing && playing !== el) playing.pause();
    playing = el;
    void el.play().catch(() => setPlaying(false));
  }

  useImperativeHandle(ref, () => ({
    seek(seconds, andPlay = true) {
      moveTo(el, Math.max(0, Math.min(seconds, total)));
      show(el.currentTime);
      setTime(el.currentTime);
      if (andPlay) play();
    },
  }));

  // The shared element's events keep every player of it in step: play state, length, and the
  // position after a seek made from another player.
  useEffect(() => {
    const sync = () => {
      show(el.currentTime);
      setTime(el.currentTime);
    };
    const onPlay = () => setPlaying(true);
    const onPause = () => setPlaying(false);
    const onEnded = () => {
      onPause();
      show(total);
    };
    const onMeta = () => {
      if (Number.isFinite(el.duration) && el.duration > 0) setTotal(el.duration);
    };
    el.addEventListener("play", onPlay);
    el.addEventListener("pause", onPause);
    el.addEventListener("ended", onEnded);
    el.addEventListener("loadedmetadata", onMeta);
    el.addEventListener("seeked", sync);
    onMeta();
    sync();
    return () => {
      el.removeEventListener("play", onPlay);
      el.removeEventListener("pause", onPause);
      el.removeEventListener("ended", onEnded);
      el.removeEventListener("loadedmetadata", onMeta);
      el.removeEventListener("seeked", sync);
    };
  }, [el, show, total]);

  useEffect(() => {
    if (!isPlaying) return;
    let frame = 0;
    let second = -1;
    const tick = () => {
      if (!scrubbing.current) {
        show(el.currentTime);
        const now = Math.floor(el.currentTime);
        if (now !== second) {
          second = now;
          setTime(el.currentTime);
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [el, isPlaying, show]);

  // The bars are drawn for the track's real size; redraw when it changes.
  useEffect(() => {
    const node = track.current;
    if (!node || !tall) return;
    const observer = new ResizeObserver(([entry]) => {
      const width = Math.round(entry.contentRect.width);
      const height = Math.round(entry.contentRect.height);
      setSize((s) => (s.width === width && s.height === height ? s : { width, height }));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [tall]);

  // A waveform that arrives mid-playback starts at the current position.
  useEffect(() => {
    if (mask) show(el.currentTime);
  }, [el, mask, show]);

  // Hovering the waveform previews where a click would land.
  function hover(event: PointerEvent<HTMLDivElement>) {
    const node = track.current;
    if (!node || !mask || event.pointerType !== "mouse") return;
    const box = node.getBoundingClientRect();
    const at = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
    node.style.setProperty("--h", String(at));
    node.dataset.hover = "";
    if (hoverTime.current) hoverTime.current.textContent = clock(at * total);
  }
  function leave() {
    const node = track.current;
    if (!node) return;
    node.style.setProperty("--h", "0");
    delete node.dataset.hover;
  }

  return (
    <div className="flex items-center gap-2.5">
      <Button size="sm" variant="soft" icon aria-label={isPlaying ? `Pause ${label}` : `Play ${label}`} onPress={() => (isPlaying ? el.pause() : play())}>
        {isPlaying ? <Pause /> : <Play />}
      </Button>
      <div
        ref={track}
        className={cn("scrubber", tall && "scrubber-tall")}
        data-wave={mask ? "" : undefined}
        onPointerMove={hover}
        onPointerLeave={leave}
      >
        {mask && <div ref={wave} className="wave" style={{ maskImage: mask, WebkitMaskImage: mask }} aria-hidden="true" />}
        <input
          ref={range}
          type="range"
          min={0}
          max={total}
          step={0.01}
          defaultValue={0}
          aria-label={`Seek ${label}`}
          aria-valuetext={`${clock(time)} of ${clock(total)}`}
          onPointerDown={() => (scrubbing.current = true)}
          onPointerUp={() => (scrubbing.current = false)}
          onPointerCancel={() => (scrubbing.current = false)}
          onChange={(e) => {
            const seconds = Number(e.currentTarget.value);
            moveTo(el, seconds);
            show(seconds);
            setTime(seconds);
          }}
        />
        {mask && (
          <span className="wave-cursor" aria-hidden="true">
            <span ref={hoverTime} />
          </span>
        )}
      </div>
      <span className="player-time">
        {clock(time)} / {clock(total)}
      </span>
    </div>
  );
}
