/** The Playground's query/mutation hooks. One place for its keys, endpoints and cache updates. */
import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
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

/** One Playground turn: the whole conversation goes each time. Like `useRun`: silent (the
 * page shows the error), `stop()` aborts the request, which stops the turn on the server. */
export function usePlaygroundChat() {
  const controller = useRef<AbortController | null>(null);
  const mutation = useMutation({
    meta: { silent: true },
    mutationFn: (body: PlaygroundChat) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      return post<PlaygroundReply>("/playground/chat", body, current.signal);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
    },
  });
  const stop = useCallback(() => controller.current?.abort(), []);
  const stopped = mutation.error instanceof DOMException && mutation.error.name === "AbortError";
  return { ...mutation, stop, stopped };
}
