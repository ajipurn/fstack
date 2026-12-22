import { Button } from "@/components/pui/button/button";
import { ConfirmDialog, Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { Input } from "@/components/pui/input/input";
import { Select, type SelectOption } from "@/components/pui/select/select";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useMemo, useState } from "react";
import { useSignedInAs } from "../../app/session";
import { errorMessage } from "../../lib/api";
import { ago } from "../../lib/format";
import { Chip, CopyButton, Empty, PageHeader, Panel, TablePager, useLocalTable } from "../../ui";
import { Persons, Plus } from "../../ui/icons";
import { useAddMembers, useIssueMemberKey, useMembers, useRemoveMember, useRoles, useSetMemberRole } from "./hooks";
import { menuColumn } from "./rowMenu";
import type { IssuedKey, Member, Role } from "./types";

// The least access: what Add member starts on, when the role is there.
const FIRST_ROLE = "viewer";

/** A member as the table shows them: their role's name, and whether they are the one signed in. */
type Person = Member & { roleName: string; you: boolean };

const COLUMNS: DataTableColumn<Person>[] = [
  {
    key: "name",
    header: "Name",
    // It stays put while the other columns scroll sideways under it.
    pinned: true,
    sortValue: (person) => person.name,
    cell: (person) => (
      <div className="flex min-w-0 items-center gap-1.5">
        <span className="truncate font-medium">{person.name}</span>
        {person.you && <Chip tone="accent">you</Chip>}
      </div>
    ),
  },
  { key: "role", header: "Role", sortValue: (person) => person.roleName, cell: (person) => <Chip>{person.roleName}</Chip> },
  {
    key: "seen",
    header: "Last sign-in",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (person) => person.last_seen_at,
    firstSort: "desc",
    cell: (person) => <span className="text-muted">{ago(person.last_seen_at)}</span>,
  },
  {
    key: "key",
    header: "Key created",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (person) => person.key_created_at,
    firstSort: "desc",
    cell: (person) => <span className="text-muted">{ago(person.key_created_at)}</span>,
  },
];

const option = (role: Role): SelectOption => ({
  value: role.id,
  label: role.name,
  description: `${role.permissions.length} ${role.permissions.length === 1 ? "permission" : "permissions"}`,
});

/** A key just issued, shown this once; `replaced` when it took an old key's place. */
type Issued = IssuedKey & { replaced: boolean };

export function MembersPage() {
  const members = useMembers();
  const roles = useRoles();
  const me = useSignedInAs().member;
  const [editing, setEditing] = useState<Person | "new" | null>(null);
  // The member New key asks about: their old key keeps working until the owner confirms.
  const [rekeying, setRekeying] = useState<Person | null>(null);
  const [removing, setRemoving] = useState<Person | null>(null);
  const [issued, setIssued] = useState<Issued | null>(null);
  const issue = useIssueMemberKey();
  const remove = useRemoveMember();

  const people = useMemo(() => {
    if (!members.data || !roles.data) return undefined;
    const roleNames = new Map(roles.data.map((role) => [role.id, role.name]));
    return members.data.map((member): Person => ({ ...member, roleName: roleNames.get(member.role_id) ?? member.role_id, you: member.id === me?.id }));
  }, [members.data, roles.data, me?.id]);
  const columns = useMemo(
    () => [
      ...COLUMNS,
      menuColumn<Person>(
        (person) => person.name,
        (person) => [
          { label: "Change role", onSelect: () => setEditing(person) },
          {
            label: "New key",
            // A key of your own ends this session before the new one could show: someone else
            // gives it.
            disabled: person.you,
            description: person.you ? "It would sign you out before you saw it" : undefined,
            onSelect: () => setRekeying(person),
          },
          { label: "Remove", destructive: true, separatorBefore: true, onSelect: () => setRemoving(person) },
        ],
      ),
    ],
    [],
  );
  const list = useLocalTable(people, columns, "members");

  return (
    <>
      <PageHeader
        title="Members"
        description="Who may sign in, each with a key of their own and a role from the Roles page. The owner signs in with APP_ACCESS_KEY and has every permission."
        actions={
          <Button size="sm" onClick={() => setEditing("new")}>
            <Plus /> Add member
          </Button>
        }
      />
      <Panel footer={<TablePager label="Members pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Members"
          {...list.table}
          loading={members.isPending || roles.isPending}
          rowLabel={(person) => person.name}
          onRowAction={(person) => setEditing(person)}
          empty={
            <Empty
              icon={<Persons />}
              title="No members yet"
              action={
                <Button size="sm" variant="secondary" onClick={() => setEditing("new")}>
                  Add member
                </Button>
              }
            >
              Add people by name and give each a role. Each gets a key of their own, shown once.
            </Empty>
          }
        />
      </Panel>
      {editing && (
        <MemberDialog
          member={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
          onAdded={(key) => setIssued({ ...key, replaced: false })}
        />
      )}
      <ConfirmDialog
        size="sm"
        open={!!rekeying}
        onOpenChange={(open) => !open && setRekeying(null)}
        title={`Give ${rekeying?.name ?? "them"} a new key?`}
        description="Their current key stops working right away, and the sessions it opened end. The new key is shown once."
        confirmLabel="New key"
        tone="danger"
        onConfirm={async () => {
          if (!rekeying) return;
          const { key } = await issue.mutateAsync(rekeying);
          setRekeying(null);
          setIssued({ id: rekeying.id, name: rekeying.name, key, replaced: true });
        }}
      />
      <ConfirmDialog
        size="sm"
        open={!!removing}
        onOpenChange={(open) => !open && setRemoving(null)}
        title={`Remove ${removing?.name ?? "member"}?`}
        description={removing?.you ? "Your key stops working, and you are signed out." : "Their key stops working, and the sessions it opened end."}
        confirmLabel="Remove member"
        tone="danger"
        onConfirm={() => (removing ? remove.mutateAsync(removing) : undefined)}
      />
      {issued && <KeyDialog issued={issued} onClose={() => setIssued(null)} />}
    </>
  );
}

/** Add member (`member` null): a name and a role, then their key. Change role: the role alone. */
function MemberDialog({ member, onClose, onAdded }: { member: Person | null; onClose: () => void; onAdded: (key: IssuedKey) => void }) {
  const roles = useRoles();
  const add = useAddMembers();
  const setRole = useSetMemberRole();
  const [name, setName] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const roleId = picked ?? member?.role_id ?? (roles.data?.some((role) => role.id === FIRST_ROLE) ? FIRST_ROLE : "");
  const ready = member ? roleId !== member.role_id : !!name.trim() && !!roleId;

  function submit() {
    if (!ready) return;
    if (member) setRole.mutate({ member, role_id: roleId }, { onSuccess: onClose });
    else
      add.mutate(
        { names: [name.trim()], role_id: roleId },
        {
          onSuccess: ([key]) => {
            onClose();
            onAdded(key);
          },
        },
      );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={member ? `Change ${member.name}’s role` : "Add member"}
        description={member ? "It applies to their next request: nobody signs out." : "They sign in with a key of their own, shown once."}
        width="34rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" disabled={!ready} loading={add.isPending || setRole.isPending} onClick={submit}>
              {member ? "Change role" : "Add member"}
            </Button>
          </>
        }
      >
        <div className="grid gap-x-3 gap-y-4 items-start">
          {!member && (
            <Input
              size="sm"
              label="Name"
              autoFocus
              value={name}
              maxLength={160}
              // A name a member has already (409), or whatever else stopped it.
              error={add.error ? errorMessage(add.error) : undefined}
              onChange={(e) => {
                setName(e.target.value);
                add.reset();
              }}
            />
          )}
          <Select size="sm" label="Role" value={roleId} onValueChange={setPicked} options={(roles.data ?? []).map(option)} />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A key just issued, shown this once. */
function KeyDialog({ issued, onClose }: { issued: Issued; onClose: () => void }) {
  const replaced = issued.replaced ? ` ${issued.name}’s old key no longer works, and the sessions it opened have ended.` : "";
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={`Key for ${issued.name}`}
        description={`Copy it now: it won’t be shown again. Hand it to them: they sign in with it alone, or send it as Authorization: Bearer <key>.${replaced}`}
        width="34rem"
        footer={
          <Button size="sm" onClick={onClose}>
            Done
          </Button>
        }
      >
        <div className="flex items-center gap-2 rounded-(--control-r) bg-surface-2 py-1 pl-3 pr-1">
          <code className="mono min-w-0 flex-1 truncate text-xs" aria-label={`Key for ${issued.name}`}>
            {issued.key}
          </code>
          <CopyButton text={issued.key} label="Copy" size="sm" />
        </div>
      </DialogContent>
    </Dialog>
  );
}
