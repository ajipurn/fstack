import { play as cue, setEnabled, setVolume, unlock, type SoundName } from "cuelume";
import { useCallback, useSyncExternalStore } from "react";

const KEY = "fstack-starter:sound";
const EVENT = "app:sound";

/** Off until the viewer turns it on. */
function read(): boolean {
  try {
    return localStorage.getItem(KEY) === "on";
  } catch {
    return false;
  }
}

/** Some browsers only start audio inside a gesture, and a toast sounds after the click that
 *  caused it: every press starts it while sound is on (a no-op once it runs). */
function start() {
  if (read()) void unlock();
}

export function initSound() {
  setEnabled(read());
  setVolume(0.55);
  document.addEventListener("pointerdown", start, true);
  document.addEventListener("keydown", start, true);
}

/** Only toasts make a sound: `lib/notify.ts` is this function's one caller. */
export function play(name: SoundName) {
  if (read()) cue(name);
}

export function useSoundEnabled(): [boolean, () => void] {
  const enabled = useSyncExternalStore(
    (onChange) => {
      window.addEventListener(EVENT, onChange);
      return () => window.removeEventListener(EVENT, onChange);
    },
    read,
  );
  const toggle = useCallback(() => {
    const next = !read();
    try {
      localStorage.setItem(KEY, next ? "on" : "off");
    } catch {
      /* private mode */
    }
    setEnabled(next);
    if (next) void unlock();
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [enabled, toggle];
}
