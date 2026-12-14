import { IconKey } from "@tabler/icons-react";
import { Button, IconButton } from "pui/button";
import { Checkbox } from "pui/checkbox";
import { ConfirmDialog, Dialog, DialogContent } from "pui/dialog";
import { DropdownMenu } from "pui/dropdown-menu";
import { Input } from "pui/input";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { useCallback, useMemo, useState, type SyntheticEvent } from "react";
import { ago } from "../../lib/format";
import type { Permission, PermissionSpec, Role } from "../../lib/types";
import { Chip, CopyButton, Empty, Field, PageHeader, Panel, TablePager, useLocalTable } from "../../ui";
import { Ellipsis, glyph, Plus } from "../../ui/icons";
import { useDeleteRole, useIssueRoleKey, usePermissionSpecs, useRevokeRoleKey, useRoles, useSaveRole } from "./hooks";

const Key = glyph(IconKey);
// A role that holds it can change any role, its own too: as good as the owner's key.
const MANAGES_ROLES: Permission = "roles.manage";

type Asking = { kind: "rotate" | "revoke" | "delete"; role: Role };

const COLUMNS: DataTableColumn<Role>[] = [
  { key: "name", header: "Role", sortValue: (role) => role.name, cell: (role) => <span className="font-medium">{role.name}</span> },
  {
    key: "permissions",
    header: "Permissions",
    numeric: true,
    sortValue: (role) => role.permissions.length,
    cell: (role) => role.permissions.length,
  },
  {
    key: "key",
    header: "Key",
    sortValue: (role) => role.key_created_at ?? "",
    cell: (role) =>
      role.has_key ? <Chip tone="ok">Issued {ago(role.key_created_at)}</Chip> : <Chip tone="neutral">No key</Chip>,
  },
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

/** The row's menu: edit, the key, delete. Shown while the row is hovered or focused. */
function actionColumn(act: (kind: Asking["kind"] | "edit" | "issue", role: Role) => void): DataTableColumn<Role> {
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
            role.has_key
              ? { label: "Issue a new key", onSelect: () => act("rotate", role) }
              : { label: "Issue key", onSelect: () => act("issue", role) },
            ...(role.has_key ? [{ label: "Revoke key", onSelect: () => act("revoke", role) }] : []),
            { label: "Delete", destructive: true, separatorBefore: true, onSelect: () => act("delete", role) },
          ]}
        />
      </span>
    ),
  };
}

export function RolesPage() {
  const roles = useRoles();
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const [issued, setIssued] = useState<{ role: Role; key: string } | null>(null);
  const issue = useIssueRoleKey();
  const revoke = useRevokeRoleKey();
  const remove = useDeleteRole();

  const { mutateAsync: issueAsync } = issue;
  const issueKey = useCallback((role: Role) => issueAsync(role).then(({ key }) => setIssued({ role, key })), [issueAsync]);
  const columns = useMemo(
    () => [
      ...COLUMNS,
      actionColumn((kind, role) => {
        if (kind === "edit") setEditing(role);
        else if (kind === "issue") void issueKey(role).catch(() => undefined);
        else setAsking({ kind, role });
      }),
    ],
    [issueKey],
  );
  const list = useLocalTable(roles.data, columns, "roles");
  const confirm = asking && CONFIRM[asking.kind](asking.role);

  return (
    <>
      <PageHeader
        title="Roles"
        description="What each key may do. A role’s key signs in to the dashboard and works as the API’s Bearer key. The owner’s key (APP_ACCESS_KEY) can do everything and isn’t listed here."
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
              icon={<Key />}
              title="No roles yet"
              action={
                <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
                  New role
                </Button>
              }
            >
              Give a role the permissions it needs, then issue its key to whoever should sign in with it.
            </Empty>
          }
        />
      </Panel>
      {editing && <RoleDialog role={editing === "new" ? null : editing} onClose={() => setEditing(null)} />}
      <ConfirmDialog
        size="sm"
        open={!!asking}
        onOpenChange={(open) => !open && setAsking(null)}
        title={confirm?.title ?? ""}
        description={confirm?.description}
        confirmLabel={confirm?.label}
        tone={asking?.kind === "rotate" ? "default" : "danger"}
        onConfirm={() => {
          if (!asking) return;
          if (asking.kind === "rotate") return issueKey(asking.role);
          return (asking.kind === "revoke" ? revoke : remove).mutateAsync(asking.role);
        }}
      />
      <KeyDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  );
}

const SIGNS_OUT = "Everyone signed in with its current key is signed out.";
const CONFIRM: Record<Asking["kind"], (role: Role) => { title: string; description: string; label: string }> = {
  rotate: (role) => ({
    title: `Issue a new key for ${role.name}?`,
    description: `Its current key stops working. ${SIGNS_OUT}`,
    label: "Issue new key",
  }),
  revoke: (role) => ({
    title: `Revoke ${role.name}’s key?`,
    description: `Nobody can sign in as ${role.name} until you issue a new key. ${SIGNS_OUT}`,
    label: "Revoke key",
  }),
  delete: (role) => ({
    title: `Delete ${role.name}?`,
    description: `Its key stops working. ${SIGNS_OUT}`,
    label: "Delete role",
  }),
};

/** A new key, shown this once. */
function KeyDialog({ issued, onClose }: { issued: { role: Role; key: string } | null; onClose: () => void }) {
  return (
    <Dialog open={!!issued} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={`${issued?.role.name ?? "Role"}’s key`}
        description="Copy it now: it won’t be shown again. Sign in with it, or send it as Authorization: Bearer <key>."
        footer={
          <Button size="sm" onClick={onClose}>
            Done
          </Button>
        }
      >
        <div className="flex items-center gap-2 rounded-(--control-r) bg-surface-2 py-1 pl-3 pr-1">
          <code className="mono min-w-0 flex-1 truncate text-xs" aria-label="Key">
            {issued?.key}
          </code>
          <CopyButton text={issued?.key ?? ""} label="Copy" size="sm" />
        </div>
      </DialogContent>
    </Dialog>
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
        description={role ? "Changes apply to its next request: nobody signs out." : "It gets no key yet: issue one from its menu."}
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
                    description={spec.permission === MANAGES_ROLES ? "It can change any role, its own too: as good as the owner’s key." : undefined}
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
