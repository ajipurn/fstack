/** Members' and roles' query/mutation hooks (Configure → Members, Configure → Roles). */
import { useMutation, useQuery } from "@tanstack/react-query";
import { del, get, post, put } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import type { Permission } from "../../lib/types";
import type { IssuedKey, Member, PermissionSpec, Role } from "./types";

const accessKeys = {
  members: ["members"] as const,
  roles: ["roles"] as const,
  // The API's registry: what the checklist offers, with each permission's area and title.
  permissions: ["permission-specs"] as const,
};

export const useMembers = () => useQuery({ queryKey: accessKeys.members, queryFn: () => get<Member[]>("/members") });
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

/** A member per name, each with their key, returned this once. Silent: the Add member
 *  dialog shows what failed under its name (409: a member has it already). */
export function useAddMembers() {
  return useMutation({
    meta: { silent: true },
    mutationFn: (body: { names: string[]; role_id: string }) => post<IssuedKey[]>("/members", body),
    onSuccess: refresh,
  });
}

/** Their sessions carry on; the role applies to their next request. */
export function useSetMemberRole() {
  return useMutation({
    mutationFn: ({ member, role_id }: { member: Member; role_id: string }) => put<Member>(`/members/${encodeURIComponent(member.id)}`, { role_id }),
    onSuccess: async (_, { member }) => {
      await refresh();
      notify.success(`Changed ${member.name}’s role`);
    },
  });
}

/** Their key stops working and their sessions end. */
export function useRemoveMember() {
  return useMutation({
    mutationFn: (member: Member) => del(`/members/${encodeURIComponent(member.id)}`),
    onSuccess: async (_, member) => {
      await refresh();
      notify.success(`Removed ${member.name}`);
    },
  });
}

/** A new key, `{ key }`, shown once. The old one stops working, and its sessions end. */
export function useIssueMemberKey() {
  return useMutation({
    mutationFn: (member: Member) => post<{ key: string }>(`/members/${encodeURIComponent(member.id)}/key`),
    onSuccess: refresh,
  });
}
