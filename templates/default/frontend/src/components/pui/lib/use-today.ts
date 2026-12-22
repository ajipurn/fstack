import { useEffect, useState } from "react";

/** Local midnight, available after hydration. Recalculate on wake and zone changes. */
export function useToday() {
  const [today, setToday] = useState<Date>();
  useEffect(() => {
    let timer: number;
    function sync() {
      window.clearTimeout(timer);
      const midnight = new Date();
      midnight.setHours(0, 0, 0, 0);
      setToday((current) => current?.getTime() === midnight.getTime() ? current : midnight);
      const tomorrow = new Date(midnight);
      tomorrow.setDate(tomorrow.getDate() + 1);
      timer = window.setTimeout(sync, Math.max(1, tomorrow.getTime() - Date.now()));
    }
    sync();
    window.addEventListener("focus", sync);
    document.addEventListener("visibilitychange", sync);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener("focus", sync);
      document.removeEventListener("visibilitychange", sync);
    };
  }, []);
  return today;
}
