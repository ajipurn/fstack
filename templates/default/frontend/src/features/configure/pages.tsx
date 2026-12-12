import { LayoutSideContentLeft, PlugConnection, TagDollar } from "@gravity-ui/icons";
import { MODULE_CONFIGURE } from "../../app/modules";

const PAGES = [
  { to: "providers", label: "Providers", icon: <PlugConnection /> },
  { to: "models", label: "Models & pricing", icon: <TagDollar /> },
  { to: "layout", label: "Layout", icon: <LayoutSideContentLeft /> },
];

/** Configure's pages, modules' too (app/modules.ts): its own list and the sidebar's
 *  Configure space read this, and the router reads the same modules, so an item and its
 *  route can't drift apart. `to` is relative to /configure. */
export const CONFIGURE_PAGES = [...PAGES, ...MODULE_CONFIGURE];
