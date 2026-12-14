/** Members' and roles' query/mutation hooks (Configure → Members, Configure → Roles). */
import { useMutation, useQuery } from "@tanstack/react-query";
import { del, get, post, put } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import type { IssuedKey, Member, Members, Permission, PermissionSpec, Role } from "../../lib/types";

const accessKeys = {
  members: ["members"] as const,
  roles: ["roles"] as const,
  // The API's registry: what the checklist offers, with each permission's area and title.
  permissions: ["permission-specs"] as const,
};

export const useMembers = () => useQuery({ queryKey: accessKeys.members, queryFn: () => get<Members>("/members") });
export const useRoles = () => useQuery({ queryKey: accessKeys.roles, queryFn: () => get<Role[]>("/roles") });
export const usePermissionSpecs = () =>
  useQuery({ queryKey: accessKeys.permissions, queryFn: () => get<PermissionSpec[]>("/roles/permissions"), staleTime: Infinity });

/** After any change: the lists (a role counts its members), and the session, whose own
 *  member or role may be the one that changed (a new key or a removal signs it out). Settles
 *  once they are fetched again, so the Members page's rows move when the action settles. */
function refresh() {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: accessKeys.members }),
    queryClient.invalidateQueries({ queryKey: accessKeys.roles }),
    queryClient.invalidateQueries({ queryKey: keys.session }),
  ]);
}

export type RoleInput = { id?: string; name: string; permissions: Permission[] };

export function useSaveRole() {
  return useMutation({
    mutationFn: ({ id, ...body }: RoleInput) => (id ? put<Role>(`/roles/${encodeURIComponent(id)}`, body) : post<Role>("/roles", body)),
    onSuccess: (role, vars) => {
      void refresh();
      notify.success(vars.id ? `Saved ${role.name}` : `Added ${role.name}`);
    },
  });
}

export function useDeleteRole() {
  return useMutation({
    mutationFn: (role: Role) => del(`/roles/${encodeURIComponent(role.id)}`),
    onSuccess: (_, role) => {
      void refresh();
      notify.success(`Deleted ${role.name}`);
    },
  });
}

// The Members page's block says what happened, and what failed, in its own status line: these
// stay out of the toasts (meta.silent).

/** An invite per address, each with its key, returned this once. */
export function useInviteMembers() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: { emails: string[]; role_id: string }) => post<IssuedKey[]>("/members/invite", body),
    onSuccess: refresh,
  });
}

export function useSetMemberRole() {
  return useMutation({
    meta: { silent: true },
    mutationFn: ({ id, role_id }: { id: string; role_id: string }) => put<Member>(`/members/${encodeURIComponent(id)}`, { role_id }),
    onSuccess: refresh,
  });
}

/** A member or an invite: their key stops working and their sessions end. */
export function useRemoveMember() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (id: string) => del(`/members/${encodeURIComponent(id)}`),
    onSuccess: refresh,
  });
}

/** A new key, `{ key }`, shown once. The old one stops working, and its sessions end. */
export function useIssueMemberKey() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (id: string) => post<{ key: string }>(`/members/${encodeURIComponent(id)}/key`),
    onSuccess: refresh,
  });
}
