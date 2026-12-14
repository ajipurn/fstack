import { Button } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { TeamMembers, type Invite, type Member as Row, type RoleOption } from "pui/team-members";
import { useState } from "react";
import { APP_NAME } from "../../app/brand";
import { useSignedInAs } from "../../app/session";
import { ago } from "../../lib/format";
import type { IssuedKey, Member, Role } from "../../lib/types";
import { CopyButton, PageSkeleton } from "../../ui";
import { useInviteMembers, useIssueMemberKey, useMembers, useRemoveMember, useRoles, useSetMemberRole } from "./hooks";

// The least access: where the invite row starts, when the role is there.
const FIRST_ROLE = "viewer";
// The owner's key (APP_ACCESS_KEY) is no member: its row is the block's fixed Owner row.
const OWNER_ROW = "owner";

const option = (role: Role): RoleOption => ({
  value: role.id,
  label: role.name,
  description: `${role.permissions.length} ${role.permissions.length === 1 ? "permission" : "permissions"}`,
});

/** A pending member, as the block lists it: when its key went out. */
const invite = (member: Member): Invite => ({
  id: member.id,
  email: member.email,
  role: member.role_id,
  sent: member.key_created_at > member.created_at ? `New key ${ago(member.key_created_at)}` : `Invited ${ago(member.created_at)}`,
});

export function MembersPage() {
  const people = useMembers();
  const roles = useRoles();
  const me = useSignedInAs().member;
  const inviting = useInviteMembers();
  const setRole = useSetMemberRole();
  const remove = useRemoveMember();
  const issue = useIssueMemberKey();
  const [issued, setIssued] = useState<IssuedKey[] | null>(null);

  if (!people.data || !roles.data) return <PageSkeleton />;
  const owner: Row = { id: OWNER_ROW, name: "Owner", email: "APP_ACCESS_KEY: every permission", role: "", owner: true, you: !me };
  const members: Row[] = people.data.members.map((member) => ({
    id: member.id,
    name: member.name,
    email: member.email,
    role: member.role_id,
    active: `Active ${ago(member.last_seen_at)}`,
    you: member.id === me?.id,
  }));

  return (
    <>
      <TeamMembers
        workspace={APP_NAME}
        roles={roles.data.map(option)}
        defaultInviteRole={roles.data.some((role) => role.id === FIRST_ROLE) ? FIRST_ROLE : undefined}
        members={[owner, ...members]}
        invites={people.data.invites.map(invite)}
        inviteHint="Each address gets its own key, shown once. Nothing is emailed."
        onInvite={async (emails, role) => setIssued(await inviting.mutateAsync({ emails, role_id: role }))}
        onResend={async ({ id, email }) => {
          const { key } = await issue.mutateAsync(id);
          setIssued([{ id, email, key }]);
        }}
        onRoleChange={async (member, role) => {
          await setRole.mutateAsync({ id: member.id, role_id: role });
        }}
        onRemove={(member) => remove.mutateAsync(member.id)}
        onRevoke={(invited) => remove.mutateAsync(invited.id)}
      />
      <KeysDialog issued={issued} onClose={() => setIssued(null)} />
    </>
  );
}

/** Keys just issued, each shown this once. */
function KeysDialog({ issued, onClose }: { issued: IssuedKey[] | null; onClose: () => void }) {
  const one = issued?.length === 1;
  return (
    <Dialog open={!!issued} onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={one ? `Key for ${issued[0].email}` : `Keys for ${issued?.length ?? 0} people`}
        description={`Copy ${one ? "it" : "each"} now: it won’t be shown again, and nothing was emailed. Hand each person their key. They sign in with it, or send it as Authorization: Bearer <key>.`}
        width="34rem"
        footer={
          <Button size="sm" onClick={onClose}>
            Done
          </Button>
        }
      >
        <ul className="grid gap-3">
          {issued?.map(({ id, email, key }) => (
            <li key={id} className="grid gap-1">
              <span className="text-xs text-muted">{email}</span>
              <div className="flex items-center gap-2 rounded-(--control-r) bg-surface-2 py-1 pl-3 pr-1">
                <code className="mono min-w-0 flex-1 truncate text-xs" aria-label={`Key for ${email}`}>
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
