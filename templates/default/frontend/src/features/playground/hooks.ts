/** The Playground's queries and requests. One place for its keys, endpoints and cache updates. */
import { useQuery } from "@tanstack/react-query";
import { get, postLines } from "../../lib/api";
import { queryClient } from "../../lib/query";
import type { PlaygroundChat, PlaygroundEvent, PlaygroundTool } from "./types";

const playgroundKeys = {
  playgroundTools: ["playground-tools"] as const,
};

// ── reads ───────────────────────────────────────────────────────────────────

export const usePlaygroundTools = () =>
  useQuery({ queryKey: playgroundKeys.playgroundTools, queryFn: () => get<PlaygroundTool[]>("/playground/tools"), staleTime: Infinity });

// ── writes ──────────────────────────────────────────────────────────────────

/** One Playground turn, streamed: the whole conversation goes each time, and its answer
 * comes back as it is written (`PlaygroundEvent`s, `done` last). Aborting `signal` stops the
 * turn on the server; Usage reloads either way, since what was sent is recorded. */
export async function* playgroundStream(body: PlaygroundChat, signal: AbortSignal): AsyncGenerator<PlaygroundEvent> {
  try {
    yield* postLines<PlaygroundEvent>("/playground/chat/stream", body, signal);
  } finally {
    void queryClient.invalidateQueries({ queryKey: ["usage"] });
    void queryClient.invalidateQueries({ queryKey: ["calls"] });
  }
}
