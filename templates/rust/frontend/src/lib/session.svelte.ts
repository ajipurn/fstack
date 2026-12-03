import { ApiError, get, post, setCsrf, SIGNED_OUT } from "./api";
import type { Session } from "./types";

/** Who is signed in: undefined while checking, null when signed out. */
export const session = $state<{ current: Session | null | undefined }>({ current: undefined });

function signedIn(value: Session) {
  setCsrf(value.csrf_token);
  session.current = value;
}

export function signedOut() {
  setCsrf("");
  session.current = null;
}

export async function loadSession() {
  try {
    signedIn(await get<Session>("/auth/me"));
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) signedOut();
    else throw error;
  }
}

export async function signIn(key: string) {
  signedIn(await post<Session>("/auth/login", { key }));
}

export async function signOut() {
  try {
    await post("/auth/logout");
  } finally {
    signedOut();
  }
}

export function watchSignOut(): () => void {
  window.addEventListener(SIGNED_OUT, signedOut);
  return () => window.removeEventListener(SIGNED_OUT, signedOut);
}
