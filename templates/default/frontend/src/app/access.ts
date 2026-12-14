import type { Permission } from "../lib/types";
import { MODULE_ACCESS } from "./modules";

/**
 * What a page needs, by its path: any one of these permissions. A path under a listed one
 * needs the same ("/agents/42" as "/agents"); a page not listed opens for every signed-in
 * key. The navigation hides what a role can't open, and the shell shows "Your role can't
 * open this page" in its place. Modules list their own pages' needs in `access`.
 */
export const PAGE_ACCESS: Record<string, Permission[]> = {
  "/": ["usage.view"], // Overview shows Usage's figures and calls
  "/playground": ["playground.use"],
  "/agents": ["agents.view"],
  "/audio": ["audio.view"],
  "/prompts": ["prompts.view"],
  "/usage": ["usage.view"],
  "/configure/providers": ["providers.view"],
  "/configure/members": ["roles.manage"],
  "/configure/roles": ["roles.manage"],
  ...MODULE_ACCESS,
};

/** The permissions `path` needs (any one of them), from its longest listed start. */
export function pageNeeds(path: string, access: Record<string, Permission[]> = PAGE_ACCESS): Permission[] {
  const under = (to: string) => path === to || (to !== "/" && path.startsWith(`${to}/`));
  const at = Object.keys(access)
    .filter(under)
    .sort((a, b) => b.length - a.length)[0];
  return at === undefined ? [] : access[at];
}

/** Whether a key holding `held` may open `path`. */
export function canOpen(path: string, held: readonly Permission[], access?: Record<string, Permission[]>): boolean {
  const needs = pageNeeds(path, access);
  return !needs.length || needs.some((p) => held.includes(p));
}
