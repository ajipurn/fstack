import { IconUserShield, IconUsers } from "@tabler/icons-react";
import { glyph, Palette, PlugConnection, TagDollar } from "../../ui/icons";
import { MODULE_CONFIGURE } from "../../app/modules";

const UserShield = glyph(IconUserShield);
const Users = glyph(IconUsers);

const PAGES = [
  { to: "providers", label: "Providers", icon: <PlugConnection /> },
  { to: "models", label: "Models & pricing", icon: <TagDollar /> },
  { to: "appearance", label: "Appearance", icon: <Palette /> },
  { to: "members", label: "Members", icon: <Users /> },
  { to: "roles", label: "Roles", icon: <UserShield /> },
];

/** Configure's pages, modules' too (app/modules.ts): its own list and the sidebar's
 *  Configure space read this, and the router reads the same modules, so an item and its
 *  route can't drift apart. `to` is relative to /configure. Each shows to the roles that can
 *  open it (app/access.ts). */
export const CONFIGURE_PAGES = [...PAGES, ...MODULE_CONFIGURE];
