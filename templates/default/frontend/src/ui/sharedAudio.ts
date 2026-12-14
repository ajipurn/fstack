/** The audio elements players share: one per source, so every player of it (and a transcript
 *  that follows it) shows the same position, and one recording plays at a time. */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";

/** Only one recording plays at a time across the page. */
let playing: HTMLAudioElement | null = null;

/**
 * One audio element per source, shared by every player drawn for it, so they show the same
 * position and either can play, pause or seek. The last player to go pauses it and lets it go.
 */
const shared = new Map<string, { el: HTMLAudioElement; views: number }>();

// The shared element lives outside React: oxlint's react(immutability) refuses a write to it
// in a component, not in a function it calls.
export function moveTo(el: HTMLAudioElement, seconds: number) {
  el.currentTime = seconds;
}

/** Plays `el`, pausing whichever recording played before it. */
export function playAlone(el: HTMLAudioElement): Promise<void> {
  if (playing && playing !== el) playing.pause();
  playing = el;
  return el.play();
}

export function useSharedAudio(src: string): HTMLAudioElement {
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

/** The index of the last of `starts` (seconds, ascending) at or before `seconds`; -1 before the first. */
export function cueAt(starts: readonly number[], seconds: number): number {
  let low = 0;
  let high = starts.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if (starts[mid] <= seconds) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/**
 * Which of `starts` the audio of `src` is in now (`cueAt`; -1 until it has played or moved),
 * for a transcript that follows its player: it reads the element the players of `src` share,
 * every frame while it plays and after a seek, and re-renders only when the index changes.
 */
export function useCue(src: string, starts: readonly number[]): number {
  const el = useSharedAudio(src);
  const subscribe = useCallback(
    (changed: () => void) => {
      let frame = 0;
      const tick = () => {
        changed();
        frame = requestAnimationFrame(tick);
      };
      const start = () => {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(tick);
      };
      const stop = () => {
        cancelAnimationFrame(frame);
        changed();
      };
      el.addEventListener("play", start);
      el.addEventListener("pause", stop);
      el.addEventListener("ended", stop);
      el.addEventListener("seeked", changed);
      if (!el.paused) start();
      return () => {
        cancelAnimationFrame(frame);
        el.removeEventListener("play", start);
        el.removeEventListener("pause", stop);
        el.removeEventListener("ended", stop);
        el.removeEventListener("seeked", changed);
      };
    },
    [el],
  );
  return useSyncExternalStore(subscribe, () => (el.paused && el.currentTime === 0 ? -1 : cueAt(starts, el.currentTime)));
}
