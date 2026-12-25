import { queryOptions, useMutation, useQuery } from "@tanstack/react-query";
import { useEffect } from "react";
import { ApiError, get, post, setCsrf, SIGNED_OUT } from "../lib/api";
import { keys, queryClient } from "../lib/query";
import type { Permission, Session } from "../lib/types";

async function fetchSession(): Promise<Session | null> {
  try {
    const session = await get<Session>("/auth/me");
    setCsrf(session.csrf_token);
    return session;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null;
    throw error;
  }
}

/** Who is signed in. `main.tsx` asks before the first render, while the page's chunk loads.
 *  Only the API can say that nobody is: until it answers, this asks again. */
export const sessionQuery = queryOptions({
  queryKey: keys.session,
  queryFn: fetchSession,
  staleTime: Infinity,
  retry: true,
  retryDelay: 2000,
});

export function clearSession() {
  setCsrf("");
  queryClient.setQueryData(keys.session, null);
  queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== "session" });
}

export function useSession() {
  useEffect(() => {
    window.addEventListener(SIGNED_OUT, clearSession);
    return () => window.removeEventListener(SIGNED_OUT, clearSession);
  }, []);
  return useQuery(sessionQuery);
}

/** Signs in. The shell opens once `enter` is called with the answer, so the sign-in page
 *  can finish what it shows first. */
export function useSignIn() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: { key: string }) => post<Session>("/auth/login", body),
    onSuccess: ({ csrf_token }) => setCsrf(csrf_token),
  });
}

export function enter(session: Session) {
  queryClient.setQueryData<Session>(keys.session, session);
}

/** The session the shell runs under, read without fetching: pages render only under one
 *  (Root's gate), and with none every `useCan` is false. */
function useSignedIn(): Session | null | undefined {
  return useQuery({ ...sessionQuery, enabled: false }).data;
}

const NONE: readonly Permission[] = [];

/** What the signed-in key may do: its role's permissions, every one for the owner's key. */
export function usePermissions(): readonly Permission[] {
  return useSignedIn()?.permissions ?? NONE;
}

/** Whether the signed-in key holds any one of `permissions` (with none: whether anyone is
 *  signed in). The dashboard hides what a role can't do by this; the API still decides, and
 *  a 403 shows as an error toast. */
export function useCan(...permissions: Permission[]): boolean {
  const session = useSignedIn();
  return !!session && (!permissions.length || permissions.some((p) => session.permissions.includes(p)));
}

/** Who signed in: the member and their role, both null for the owner's key (APP_ACCESS_KEY). */
export function useSignedInAs(): Pick<Session, "member" | "role"> {
  const session = useSignedIn();
  return { member: session?.member ?? null, role: session?.role ?? null };
}

export function useSignOut() {
  return useMutation({
    mutationFn: () => post<void>("/auth/logout"),
    onSettled: clearSession,
  });
}
