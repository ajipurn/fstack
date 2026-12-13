/** The Playground's queries and requests. One place for its keys, endpoints and cache updates. */
import { useQuery } from "@tanstack/react-query";
import { get, post } from "../../lib/api";
import { queryClient } from "../../lib/query";
import type { PlaygroundChat, PlaygroundReply, PlaygroundTool } from "./types";

const playgroundKeys = {
  playgroundTools: ["playground-tools"] as const,
};

// ── reads ───────────────────────────────────────────────────────────────────

export const usePlaygroundTools = () =>
  useQuery({ queryKey: playgroundKeys.playgroundTools, queryFn: () => get<PlaygroundTool[]>("/playground/tools"), staleTime: Infinity });

// ── writes ──────────────────────────────────────────────────────────────────

/** One Playground turn: the whole conversation goes each time. Aborting `signal` stops the
 * turn on the server; a request already sent still lands in Usage, so Usage reloads either way. */
export async function playgroundTurn(body: PlaygroundChat, signal: AbortSignal): Promise<PlaygroundReply> {
  try {
    return await post<PlaygroundReply>("/playground/chat", body, signal);
  } finally {
    void queryClient.invalidateQueries({ queryKey: ["usage"] });
    void queryClient.invalidateQueries({ queryKey: ["calls"] });
  }
}
