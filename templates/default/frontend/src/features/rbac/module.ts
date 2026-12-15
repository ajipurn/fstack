import { IconUserShield, IconUsers } from "@tabler/icons-react";
import { createElement } from "react";
import type { Module } from "../../app/modules";
import { glyph } from "../../ui/icons";

const Users = glyph(IconUsers);
const UserShield = glyph(IconUserShield);

/** Members and roles' pages under Configure, after the core's, and what opens them: a role
 *  that may manage members and roles, which is as good as the owner's key. */
export default {
  configure: [
    { to: "members", label: "Members", icon: createElement(Users), lazy: async () => ({ Component: (await import("./MembersPage")).MembersPage }) },
    { to: "roles", label: "Roles", icon: createElement(UserShield), lazy: async () => ({ Component: (await import("./RolesPage")).RolesPage }) },
  ],
  access: { "/configure/members": ["roles.manage"], "/configure/roles": ["roles.manage"] },
} satisfies Module;
