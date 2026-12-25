import { Button } from "@/components/pui/button/button";
import { useEffect } from "react";
import { useRouteError } from "react-router";
import { errorMessage } from "../lib/api";
import { Empty } from "../ui";

const AGAIN_MS = 5000;

// The errors of a page whose files didn't load: Vite tells them apart, in a build.
const unloaded = new WeakSet<Error>();
window.addEventListener("vite:preloadError", ({ payload }) => unloaded.add(payload));

/**
 * In the place of a page that failed. One whose files didn't load (the connection dropped, or
 * a new version replaced them) opens by itself: the dashboard loads again once its server
 * answers. Importing the page again isn't enough, as Vite asks for its stylesheet only once.
 */
export function PageError() {
  const error = useRouteError();
  const waiting = error instanceof Error && unloaded.has(error);

  useEffect(() => {
    if (!waiting) return;
    const leaving = new AbortController();
    const timer = setInterval(() => {
      fetch(window.location.href, { method: "HEAD", cache: "no-store", signal: leaving.signal }).then(
        (response) => response.ok && window.location.reload(),
        () => undefined, // still down
      );
    }, AGAIN_MS);
    return () => {
      clearInterval(timer);
      leaving.abort();
    };
  }, [waiting]);

  return (
    <Empty
      title="This page didn’t open"
      action={
        <Button size="sm" variant="secondary" onClick={() => window.location.reload()}>
          Reload
        </Button>
      }
    >
      {waiting ? "The connection dropped, or a new version is out. Trying again…" : errorMessage(error)}
    </Empty>
  );
}
