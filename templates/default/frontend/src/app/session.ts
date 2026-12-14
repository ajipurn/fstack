import { useMutation, useQuery } from "@tanstack/react-query";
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
  return useQuery({ queryKey: keys.session, queryFn: fetchSession, staleTime: Infinity, retry: false });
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
  return useQuery({ queryKey: keys.session, queryFn: fetchSession, enabled: false, staleTime: Infinity }).data;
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

/** Who signed in: the role's name, or "Owner" for the owner's key (APP_ACCESS_KEY). */
export function useSignedInAs(): { name: string; owner: boolean } {
  const role = useSignedIn()?.role;
  return role ? { name: role.name, owner: false } : { name: "Owner", owner: true };
}

export function useSignOut() {
  return useMutation({
    mutationFn: () => post<void>("/auth/logout"),
    onSettled: clearSession,
  });
}
