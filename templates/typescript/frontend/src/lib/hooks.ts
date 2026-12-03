import { useMutation, useQuery } from "@tanstack/react-query";
import { useCallback, useRef } from "react";
import { get, post } from "./api";
import { keys, queryClient } from "./query";
import type { Health, LlmCall, LlmCallDetail, Prompt, Provider, RunInput, RunResult, UsageSummary } from "./types";

export const useHealth = () => useQuery({ queryKey: keys.health, queryFn: () => get<Health>("/health") });
export const useProviders = () => useQuery({ queryKey: keys.providers, queryFn: () => get<Provider[]>("/providers") });
export const usePrompts = () => useQuery({ queryKey: keys.prompts, queryFn: () => get<Prompt[]>("/prompts") });
export const useUsage = (days: number) =>
  useQuery({ queryKey: keys.usage(days), queryFn: () => get<UsageSummary>(`/usage/summary?days=${days}`), placeholderData: (previous) => previous });

export const useCalls = (filters: { prompt?: string; status?: string; limit?: number }) => {
  const params = new URLSearchParams({ limit: String(filters.limit ?? 50) });
  if (filters.prompt) params.set("prompt", filters.prompt);
  if (filters.status) params.set("status", filters.status);
  return useQuery({
    queryKey: keys.calls(Object.fromEntries(params)),
    queryFn: () => get<LlmCall[]>(`/usage/calls?${params}`),
    placeholderData: (previous) => previous,
  });
};

export const useCall = (id: string | null) =>
  useQuery({ queryKey: keys.call(id ?? ""), queryFn: () => get<LlmCallDetail>(`/usage/calls/${id}`), enabled: !!id });

export function useRun() {
  const controller = useRef<AbortController | null>(null);
  const last = useRef<RunInput | null>(null);
  const mutation = useMutation({
    meta: { silent: true },
    mutationFn: (body: RunInput) => {
      controller.current?.abort();
      const current = new AbortController();
      controller.current = current;
      last.current = body;
      return post<RunResult>("/runs", body, current.signal);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["usage"] });
      void queryClient.invalidateQueries({ queryKey: ["calls"] });
    },
  });
  const { mutate } = mutation;
  const stop = useCallback(() => controller.current?.abort(), []);
  const retry = useCallback(() => {
    if (last.current) mutate(last.current);
  }, [mutate]);
  const stopped = mutation.error instanceof DOMException && mutation.error.name === "AbortError";
  return { ...mutation, stop, retry, stopped };
}
