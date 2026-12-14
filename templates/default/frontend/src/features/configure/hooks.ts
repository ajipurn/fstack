/** Roles' query/mutation hooks (Configure → Roles). */
import { useMutation, useQuery } from "@tanstack/react-query";
import { del, get, post, put } from "../../lib/api";
import { notify } from "../../lib/notify";
import { keys, queryClient } from "../../lib/query";
import type { Permission, PermissionSpec, Role } from "../../lib/types";

const roleKeys = {
  roles: ["roles"] as const,
  // The API's registry: what the checklist offers, with each permission's area and title.
  permissions: ["permission-specs"] as const,
};

export const useRoles = () => useQuery({ queryKey: roleKeys.roles, queryFn: () => get<Role[]>("/roles") });
export const usePermissionSpecs = () =>
  useQuery({ queryKey: roleKeys.permissions, queryFn: () => get<PermissionSpec[]>("/roles/permissions"), staleTime: Infinity });

/** After any change: the list, and the session, whose own role may be the one that changed
 *  (its permissions, or its key: then it is signed out). */
function refresh() {
  void queryClient.invalidateQueries({ queryKey: roleKeys.roles });
  void queryClient.invalidateQueries({ queryKey: keys.session });
}

export type RoleInput = { id?: string; name: string; permissions: Permission[] };

export function useSaveRole() {
  return useMutation({
    mutationFn: ({ id, ...body }: RoleInput) => (id ? put<Role>(`/roles/${encodeURIComponent(id)}`, body) : post<Role>("/roles", body)),
    onSuccess: (role, vars) => {
      refresh();
      notify.success(vars.id ? `Saved ${role.name}` : `Added ${role.name}`);
    },
  });
}

export function useDeleteRole() {
  return useMutation({
    mutationFn: (role: Role) => del(`/roles/${encodeURIComponent(role.id)}`),
    onSuccess: (_, role) => {
      refresh();
      notify.success(`Deleted ${role.name}`);
    },
  });
}

/** A new key for the role, `{ key }`, shown once. One it had stops working. */
export function useIssueRoleKey() {
  return useMutation({
    mutationFn: (role: Role) => post<{ key: string }>(`/roles/${encodeURIComponent(role.id)}/key`),
    onSuccess: refresh,
  });
}

export function useRevokeRoleKey() {
  return useMutation({
    mutationFn: (role: Role) => del(`/roles/${encodeURIComponent(role.id)}/key`),
    onSuccess: (_, role) => {
      refresh();
      notify.success(`Revoked ${role.name}’s key`);
    },
  });
}
