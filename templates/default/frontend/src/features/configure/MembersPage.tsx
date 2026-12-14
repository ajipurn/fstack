import { Button } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { TeamMembers, type Member as Row, type RoleOption } from "pui/team-members";
import { useState } from "react";
import { APP_NAME } from "../../app/brand";
import { useSignedInAs } from "../../app/session";
import { ago } from "../../lib/format";
import type { IssuedKey, Role } from "../../lib/types";
import { CopyButton, PageSkeleton } from "../../ui";
import { useAddMembers, useIssueMemberKey, useMembers, useRemoveMember, useRoles, useSetMemberRole } from "./hooks";

// The least access: where the add row starts, when the role is there.
const FIRST_ROLE = "viewer";
// The owner's key (APP_ACCESS_KEY) is no member: its row is the block's fixed Owner row.
const OWNER_ROW = "owner";

const option = (role: Role): RoleOption => ({
  value: role.id,
  label: role.name,
  description: `${role.permissions.length} ${role.permissions.length === 1 ? "permission" : "permissions"}`,
});

/** Keys just issued, each shown this once; `replaced` when one took an old key's place. */
type Issued = { keys: IssuedKey[]; replaced: boolean };

export function MembersPage() {
  const people = useMembers();
  const roles = useRoles();
  const me = useSignedInAs().member;
  const adding = useAddMembers();
  const setRole = useSetMemberRole();
  const remove = useRemoveMember();
  const issue = useIssueMemberKey();
  const [issued, setIssued] = useState<Issued | null>(null);

  if (!people.data || !roles.data) return <PageSkeleton />;
  const owner: Row<"add"> = { id: OWNER_ROW, name: "Owner", detail: "APP_ACCESS_KEY: every permission", role: "", owner: true, you: !me };
  const members: Row<"add">[] = people.data.map((member) => ({
    id: member.id,
    name: member.name,
    role: member.role_id,
    active: member.last_seen_at ? `Signed in ${ago(member.last_seen_at)}` : "Never signed in",
    you: member.id === me?.id,
  }));

  return (
    <>
      <TeamMembers
        mode="add"
        workspace={APP_NAME}
        roles={roles.data.map(option)}
        defaultInviteRole={roles.data.some((role) => role.id === FIRST_ROLE) ? FIRST_ROLE : undefined}
        members={[owner, ...members]}
        inviteHint="Each person gets their own key, shown once."
        onAdd={async (names, role) => setIssued({ keys: await adding.mutateAsync({ names, role_id: role }), replaced: false })}
        onRoleChange={async (member, role) => {
          await setRole.mutateAsync({ id: member.id, role_id: role });
        }}
        onRemove={(member) => remove.mutateAsync(member.id)}
        memberAction={{
          label: "New key",
          onAction: async ({ id, name }) => {
            const { key } = await issue.mutateAsync(id);
            setIssued({ keys: [{ id, name, key }], replaced: true });
          },
        }}
      />
      <KeysDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  );
}

/** Keys just issued, each shown this once. */
function KeysDialog({ issued, onClose }: { issued: Issued | null; onClose: () => void }) {
  const keys = issued?.keys ?? [];
  const one = keys.length === 1;
  const replaced = issued?.replaced ? ` ${keys[0].name}’s old key no longer works, and the sessions it opened have ended.` : "";
  return (
    <Dialog open={!!issued} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={one ? `Key for ${keys[0].name}` : `Keys for ${keys.length} people`}
        description={`Copy ${one ? "it" : "each"} now: it won’t be shown again. Hand each person their key: they sign in with it alone, or send it as Authorization: Bearer <key>.${replaced}`}
        width="34rem"
        footer={
          <Button size="sm" onClick={onClose}>
            Done
          </Button>
        }
      >
        <ul className="grid gap-3">
          {keys.map(({ id, name, key }) => (
            <li key={id} className="grid gap-1">
              <span className="text-xs text-muted">{name}</span>
              <div className="flex items-center gap-2 rounded-(--control-r) bg-surface-2 py-1 pl-3 pr-1">
                <code className="mono min-w-0 flex-1 truncate text-xs" aria-label={`Key for ${name}`}>
                  {key}
                </code>
                <CopyButton text={key} label="Copy" size="sm" />
              </div>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
