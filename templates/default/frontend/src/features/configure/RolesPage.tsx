import { IconUserShield } from "@tabler/icons-react";
import { Button, IconButton } from "pui/button";
import { Checkbox } from "pui/checkbox";
import { ConfirmDialog, Dialog, DialogContent } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { Input } from "pui/input";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { useMemo, useState, type SyntheticEvent } from "react";
import { ago } from "../../lib/format";
import type { Permission, PermissionSpec, Role } from "../../lib/types";
import { Empty, Field, PageHeader, Panel, TablePager, useLocalTable } from "../../ui";
import { Ellipsis, glyph, Plus } from "../../ui/icons";
import { useDeleteRole, usePermissionSpecs, useRoles, useSaveRole } from "./hooks";

const UserShield = glyph(IconUserShield);
// A member whose role holds it can change anyone's role and every role, their own too: as
// good as the owner's key.
const MANAGES_ROLES: Permission = "roles.manage";

const COLUMNS: DataTableColumn<Role>[] = [
  { key: "name", header: "Role", sortValue: (role) => role.name, cell: (role) => <span className="font-medium">{role.name}</span> },
  {
    key: "permissions",
    header: "Permissions",
    numeric: true,
    sortValue: (role) => role.permissions.length,
    cell: (role) => role.permissions.length,
  },
  { key: "members", header: "Members", numeric: true, sortValue: (role) => role.members, cell: (role) => role.members },
  {
    key: "updated",
    header: "Updated",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (role) => role.updated_at,
    firstSort: "desc",
    cell: (role) => <span className="text-muted">{ago(role.updated_at)}</span>,
  },
];

/** The menu's items render in a portal, yet their clicks and keys still bubble to the row
 *  through React, where the table would open the row too: they stop here. */
function keepFromRow(event: SyntheticEvent) {
  if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation();
}

/** The row's menu: edit, delete. Shown while the row is hovered or focused. */
function actionColumn(act: (kind: "edit" | "delete", role: Role) => void): DataTableColumn<Role> {
  return {
    key: "action",
    header: <span className="sr-only">Actions</span>,
    className: "col-action",
    width: 44,
    minWidth: 44,
    resizable: false,
    cell: (role) => (
      <span className="contents" onClick={keepFromRow} onKeyDown={keepFromRow}>
        <DropdownMenu
          trigger={
            <IconButton size="xs" variant="ghost" className="row-reveal" aria-label={`${role.name} actions`}>
              <Ellipsis />
            </IconButton>
          }
          items={[
            { label: "Edit role", onSelect: () => act("edit", role) },
            {
              label: "Delete",
              destructive: true,
              separatorBefore: true,
              // The API refuses it too (409).
              disabled: role.members > 0,
              description: role.members > 0 ? "Move its members to another role first" : undefined,
              onSelect: () => act("delete", role),
            },
          ]}
        />
      </span>
    ),
  };
}

export function RolesPage() {
  const roles = useRoles();
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [deleting, setDeleting] = useState<Role | null>(null);
  const remove = useDeleteRole();

  const columns = useMemo(() => [...COLUMNS, actionColumn((kind, role) => (kind === "edit" ? setEditing : setDeleting)(role))], []);
  const list = useLocalTable(roles.data, columns, "roles");

  return (
    <>
      <PageHeader
        title="Roles"
        description="What each member may do. Give people a role on the Members page. The owner’s key (APP_ACCESS_KEY) can do everything and has no role."
        actions={
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus /> New role
          </Button>
        }
      />
      <Panel footer={<TablePager label="Roles pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Roles"
          {...list.table}
          loading={roles.isPending}
          rowLabel={(role) => role.name}
          onRowAction={(role) => setEditing(role)}
          empty={
            <Empty
              icon={<UserShield />}
              title="No roles yet"
              action={
                <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
                  New role
                </Button>
              }
            >
              Give a role the permissions it needs, then give it to people on the Members page.
            </Empty>
          }
        />
      </Panel>
      {editing && <RoleDialog role={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        size="sm"
        open={!!deleting}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete ${deleting?.name ?? "role"}?`}
        description="Nobody holds it, so nobody is signed out. Its permissions go with it."
        confirmLabel="Delete role"
        tone="danger"
        onConfirm={() => (deleting ? remove.mutateAsync(deleting) : undefined)}
      />
    </>
  );
}

/** The registry's permissions by area, in its order. */
function byArea(specs: PermissionSpec[]): [string, PermissionSpec[]][] {
  const areas = new Map<string, PermissionSpec[]>();
  for (const spec of specs) areas.set(spec.area, [...(areas.get(spec.area) ?? []), spec]);
  return [...areas];
}

function RoleDialog({ role, onClose }: { role: Role | null; onClose: () => void }) {
  const specs = usePermissionSpecs();
  const save = useSaveRole();
  const [name, setName] = useState(role?.name ?? "");
  const [held, setHeld] = useState<ReadonlySet<Permission>>(new Set(role?.permissions));
  const toggle = (permission: Permission, on: boolean) =>
    setHeld((was) => {
      const next = new Set(was);
      if (on) next.add(permission);
      else next.delete(permission);
      return next;
    });

  function submit() {
    if (!name.trim()) return;
    const permissions = (specs.data ?? []).map((spec) => spec.permission).filter((p) => held.has(p));
    save.mutate({ id: role?.id, name: name.trim(), permissions }, { onSuccess: onClose });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={role ? `Edit ${role.name}` : "New role"}
        description={role ? "Changes apply to its members’ next request: nobody signs out." : "Then give it to people on the Members page."}
        width="34rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" disabled={!name.trim() || !specs.data} loading={save.isPending} onClick={submit}>
              {role ? "Save role" : "Create role"}
            </Button>
          </>
        }
      >
        <div className="grid gap-x-3 gap-y-4 items-start">
          <Input size="sm" label="Name" autoFocus value={name} maxLength={160} onChange={(e) => setName(e.target.value)} />
          {byArea(specs.data ?? []).map(([area, entries]) => (
            <Field key={area} label={area}>
              <div className="grid gap-2">
                {entries.map((spec) => (
                  <Checkbox
                    key={spec.permission}
                    size="sm"
                    label={spec.title}
                    description={spec.permission === MANAGES_ROLES ? "It can change anyone’s role and every role, its own too: as good as the owner’s key." : undefined}
                    checked={held.has(spec.permission)}
                    onCheckedChange={(on) => toggle(spec.permission, on)}
                  />
                ))}
              </div>
            </Field>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  );
}
