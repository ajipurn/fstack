import { IconButton } from "@/components/pui/button/button";
import { DropdownMenu, type DropdownEntry } from "@/components/pui/dropdown-menu/dropdown-menu";
import type { DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import type { SyntheticEvent } from "react";
import { Ellipsis } from "../../ui/icons";

/** The menu's items render in a portal, yet their clicks and keys still bubble to the row
 *  through React, where the table would open the row too: they stop here. */
function keepFromRow(event: SyntheticEvent) {
  if (!event.currentTarget.contains(event.target as Node)) event.stopPropagation();
}

/** A table's last column: each row's menu of `items`, shown while the row is hovered or
 *  focused (`.row-reveal`, styles/pui.css). Configure's Roles and Members share it. */
export function menuColumn<T>(name: (row: T) => string, items: (row: T) => DropdownEntry[]): DataTableColumn<T> {
  return {
    key: "action",
    header: <span className="sr-only">Actions</span>,
    className: "col-action",
    width: 44,
    minWidth: 44,
    resizable: false,
    cell: (row) => (
      <span className="contents" onClick={keepFromRow} onKeyDown={keepFromRow}>
        <DropdownMenu
          trigger={
            <IconButton size="xs" variant="ghost" className="row-reveal" aria-label={`${name(row)} actions`}>
              <Ellipsis />
            </IconButton>
          }
          items={items(row)}
        />
      </span>
    ),
  };
}
