import { MutationCache, QueryClient } from "@tanstack/react-query";
import { ApiError, errorMessage } from "./api";
import { notify } from "./notify";

export const keys = {
  session: ["session"] as const,
  health: ["health"] as const,
  settings: ["settings"] as const,
  agent: ["agent"] as const,
  runs: ["runs"] as const,
  run: (id: string) => ["runs", id] as const,
  usage: (days: number) => ["usage", days] as const,
  calls: (filters: Record<string, string>) => ["calls", filters] as const,
};

export const queryClient = new QueryClient({
  // Mutations surface their own errors unless they opt out with meta.silent.
  mutationCache: new MutationCache({
    onError: (error, _vars, _ctx, mutation) => {
      if (mutation.meta?.silent) return;
      if (error instanceof ApiError && error.status === 401) return;
      notify.error(errorMessage(error));
    },
  }),
  defaultOptions: {
    queries: {
      staleTime: 15_000,
      refetchOnWindowFocus: false,
      retry: (count, error) => !(error instanceof ApiError && error.status < 500) && count < 1,
    },
    mutations: { retry: false },
  },
});
