import { useRef, useState } from "react";

/**
 * State an app may own: `value` when it is passed (controlled), otherwise the hook's own, starting at `initial`.
 * The setter is stable; it updates the hook's own copy only while uncontrolled and always reports to `onChange`.
 */
export function useControllable<T>(value: T | undefined, initial: T | (() => T), onChange?: (next: T) => void) {
  const [own, setOwn] = useState<T>(initial);
  const controlled = value !== undefined;
  const latest = useRef({ controlled, onChange });
  latest.current = { controlled, onChange };
  const set = useRef((next: T) => {
    if (!latest.current.controlled) setOwn(next);
    latest.current.onChange?.(next);
  }).current;
  return [controlled ? value : own, set] as const;
}
