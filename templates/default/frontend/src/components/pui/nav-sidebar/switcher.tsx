"use client";

import type { ReactNode } from "react";
import { IconCheck, IconPlus, IconSelector } from "@tabler/icons-react";
import { Menu, MenuContent, MenuGroup, MenuItem, MenuRadioGroup, MenuRadioItem, MenuSeparator, MenuTrigger } from "./menu";
import "../lib/pui-foundation.css";
import s from "./nav-sidebar.module.css";

export interface NavSidebarSwitcherItem {
  id: string;
  label: string;
  /** A second line in the menu, such as the member count. */
  description?: string;
  /** The workspace's logo; it fills a rounded square (20px on the trigger, 24px in the menu). */
  mark?: ReactNode;
}

/** An item under the workspaces, such as "Workspace settings". */
export interface NavSidebarSwitcherAction {
  label: string;
  /** A 16px glyph before the label. */
  icon?: ReactNode;
  onSelect: () => void;
}

export interface NavSidebarSwitcherProps {
  items: NavSidebarSwitcherItem[];
  /** The id of the current workspace. */
  value: string;
  onValueChange: (id: string) => void;
  /** Adds a "New workspace" item below the list. */
  onCreate?: () => void;
  /** A muted line at the top of the menu, over a rule, such as "Signed in as ada@example.com". Long text truncates. */
  menuHeader?: ReactNode;
  /** Items below the list (after "New workspace"), such as "Workspace settings". */
  actions?: NavSidebarSwitcherAction[];
}

/** The current workspace's mark and name, for the sidebar's `header`; opens the list to switch to another, or make one. */
export function NavSidebarSwitcher({ items, value, onValueChange, onCreate, menuHeader, actions = [] }: NavSidebarSwitcherProps) {
  const selected = items.find((item) => item.id === value) ?? items[0];
  if (!selected) return null;
  return (
    <Menu>
      <MenuTrigger aria-label={`${selected.label} workspace. Switch workspace`} className={s.switcher}>
        {selected.mark ? (
          <span aria-hidden className={s.switcherMark}>
            {selected.mark}
          </span>
        ) : null}
        <span className={s.switcherName}>{selected.label}</span>
        <IconSelector aria-hidden className={s.switcherChevron} />
      </MenuTrigger>
      <MenuContent align="start" sideOffset={6} className={s.menu}>
        {menuHeader ? (
          <>
            <div className={s.menuHeader}>{menuHeader}</div>
            <MenuSeparator className={s.menuSeparator} />
          </>
        ) : null}
        <MenuGroup aria-label="Workspaces">
          <p aria-hidden className={s.menuLabel}>
            Workspaces
          </p>
          <MenuRadioGroup value={selected.id} onValueChange={(id: unknown) => onValueChange(id as string)}>
            {items.map((item) => (
              <MenuRadioItem key={item.id} value={item.id} closeOnSelect className={`${s.menuItem} ${s.workspace}`}>
                {item.mark ? (
                  <span aria-hidden className={s.workspaceMark}>
                    {item.mark}
                  </span>
                ) : null}
                <span className={s.workspaceText}>
                  <span className={s.workspaceName}>{item.label}</span>
                  {item.description ? <span className={s.workspaceDescription}>{item.description}</span> : null}
                </span>
                <IconCheck aria-hidden className={s.workspaceCheck} />
              </MenuRadioItem>
            ))}
          </MenuRadioGroup>
        </MenuGroup>
        {onCreate || actions.length ? <MenuSeparator className={s.menuSeparator} /> : null}
        {onCreate ? (
          <MenuItem onSelect={() => onCreate()} className={s.menuItem}>
            <IconPlus aria-hidden />
            New workspace
          </MenuItem>
        ) : null}
        {actions.map((action) => (
          <MenuItem key={action.label} onSelect={() => action.onSelect()} className={s.menuItem}>
            {action.icon}
            {action.label}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
