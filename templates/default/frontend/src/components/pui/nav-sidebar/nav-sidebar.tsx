"use client";

import { command } from "../lib/keyboard";
import { ariaKeyshortcuts, formatShortcut, inputHints, isComposing } from "@ui-sdk/core";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type Ref } from "react";
import { Collapsible } from "@base-ui/react/collapsible";
import { IconChevronDown, IconLayoutSidebarLeftCollapse, IconSearch, IconX } from "@tabler/icons-react";
import { Badge } from "../badge/badge";
import { PuiLink } from "../lib/pui-provider";
import { SegmentedControl } from "../segmented-control/segmented-control";
import "../lib/pui-foundation.css";
import s from "./nav-sidebar.module.css";

export { NavSidebarSheet, type NavSidebarSheetProps } from "./sheet";
export { NavSidebarSwitcher, type NavSidebarSwitcherAction, type NavSidebarSwitcherItem, type NavSidebarSwitcherProps } from "./switcher";

/** A row that navigates. */
export interface NavSidebarLink {
  label: string;
  href: string;
  icon?: ReactNode;
  /** A number draws as a muted count; any other node draws as is (a pui Badge, a shortcut). */
  badge?: ReactNode;
  /** Draws the count as an accent pill, or a dot when there is no count; announces "unread". */
  unread?: boolean;
}

/** A row that folds open to its links, on a hairline trunk. One level deep. */
export interface NavSidebarFolder {
  label: string;
  icon?: ReactNode;
  children: NavSidebarLink[];
  /** Starts open. A folder that holds the current link opens whatever this says. */
  defaultOpen?: boolean;
}

export type NavSidebarItem = NavSidebarLink | NavSidebarFolder;

export interface NavSidebarGroup {
  /** With a title the group folds under it; without one it is a plain list. */
  title?: string;
  items: NavSidebarItem[];
  /** Starts open (default). A titled group that holds the current link opens whatever this says. */
  defaultOpen?: boolean;
}

export interface NavSidebarView {
  id: string;
  label: string;
  groups: NavSidebarGroup[];
}

export interface NavSidebarSearch {
  placeholder?: string;
  /** ⌘K / Ctrl+K focuses the field. Off by default, so an app's own command palette keeps the key. */
  hotkey?: boolean;
}

interface NavSidebarCommonProps {
  /** Accessible name of the `<nav>`. */
  label?: string;
  /** The href of the current page; that row gets aria-current="page". The app decides what matches. */
  current?: string;
  /** Adds a search field that filters every link in every view by label. */
  search?: NavSidebarSearch;
  /** Logo and app name, or a NavSidebarSwitcher. */
  header?: ReactNode;
  /** Links pinned above the footer, such as Settings and Help. */
  secondary?: NavSidebarLink[];
  /** The app's status widget, account menu. */
  footer?: ReactNode;
  /** Shows a "Hide sidebar" button in the header (the desktop column). */
  onHide?: () => void;
  hideButtonRef?: Ref<HTMLButtonElement>;
  /** Shows a "Close navigation" button instead (inside NavSidebarSheet). */
  onClose?: () => void;
  className?: string;
}

/** One list of groups, or several views of them behind a switch. */
type NavSidebarContent =
  | { groups: NavSidebarGroup[]; views?: never; defaultView?: never; onViewChange?: never }
  | {
      views: NavSidebarView[];
      groups?: never;
      /** The view shown first. Defaults to the view that holds the current link, else the first. */
      defaultView?: string;
      /** Called when the user picks a view. */
      onViewChange?: (id: string) => void;
    };

export type NavSidebarProps = NavSidebarCommonProps & NavSidebarContent;

const isFolder = (item: NavSidebarItem): item is NavSidebarFolder => "children" in item;
const linksOf = (groups: NavSidebarGroup[]) => groups.flatMap((g) => g.items.flatMap((item) => (isFolder(item) ? item.children : [item])));
const holds = (links: NavSidebarLink[], current: string | undefined) => current !== undefined && links.some((l) => l.href === current);

/** A search hit: the link, the icon it shows (a folder's own, for its links) and where it lives. */
type Hit = { link: NavSidebarLink; icon?: ReactNode; where?: string };

/** Every link in every view once, by href, in sidebar order. A link lives in its folder, else its group, else its view (when there are several). */
function searchIndex(views: NavSidebarView[]): Hit[] {
  const hits = new Map<string, Hit>();
  for (const view of views)
    for (const group of view.groups)
      for (const item of group.items) {
        const where = group.title ?? (views.length > 1 ? view.label : undefined);
        const found = isFolder(item) ? item.children.map((link) => ({ link, icon: link.icon ?? item.icon, where: item.label })) : [{ link: item, icon: item.icon, where }];
        for (const hit of found) if (!hits.has(hit.link.href)) hits.set(hit.link.href, hit);
      }
  return [...hits.values()];
}

/** A fold's open state: its default, opened again whenever the current link moves into it. */
function useFold(defaultOpen: boolean, holdsCurrent: boolean) {
  const [open, setOpen] = useState(defaultOpen || holdsCurrent);
  const [held, setHeld] = useState(holdsCurrent);
  if (held !== holdsCurrent) {
    setHeld(holdsCurrent);
    if (holdsCurrent) setOpen(true);
  }
  return [open, setOpen] as const;
}

const noSubscribe = () => () => {};
const hotkeyLabel = () => formatShortcut("mod+k");

export function NavSidebar(props: NavSidebarProps) {
  const { label = "Main", current, search, header, secondary, footer, onHide, hideButtonRef, onClose, className } = props;
  const views: NavSidebarView[] = props.views ?? [{ id: "main", label: "", groups: props.groups ?? [] }];
  const viewOf = (href: string | undefined) => views.find((v) => holds(linksOf(v.groups), href))?.id;

  // The view follows the current link: when it moves into another view, that view shows.
  const [view, setView] = useState(() => props.defaultView ?? viewOf(current) ?? views[0]?.id);
  const [followed, setFollowed] = useState(current);
  if (followed !== current) {
    setFollowed(current);
    const next = viewOf(current);
    if (next) setView(next);
  }
  const shown = views.find((v) => v.id === view) ?? views[0];

  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const q = query.trim().toLowerCase();
  const hits = q ? searchIndex(views).filter((hit) => hit.link.label.toLowerCase().includes(q)) : [];
  const kbd = useSyncExternalStore(noSubscribe, hotkeyLabel, () => "⌘K");
  const hotkey = Boolean(search?.hotkey);

  // ⌘K / Ctrl+K jumps to the search field, when this copy of the sidebar is on screen and focusable.
  useEffect(() => {
    if (!hotkey) return;
    const onKey = (e: KeyboardEvent) => {
      const field = input.current;
      if (!command(e, "k") || !field?.offsetParent) return;
      field.focus();
      if (document.activeElement !== field) return;
      e.preventDefault();
      field.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [hotkey]);

  const clear = () => {
    setQuery("");
    input.current?.focus();
  };

  const button = onClose ? (
    <button type="button" aria-label="Close navigation" onClick={onClose} className={s.iconButton}>
      <IconX aria-hidden />
    </button>
  ) : onHide ? (
    <button ref={hideButtonRef} type="button" aria-label="Hide sidebar" onClick={onHide} className={`${s.iconButton} ${s.hide}`}>
      <IconLayoutSidebarLeftCollapse aria-hidden />
    </button>
  ) : null;

  return (
    <nav aria-label={label} className={className ? `${s.sidebar} ${className}` : s.sidebar}>
      {header || button ? (
        <div className={s.head}>
          {header}
          {button}
        </div>
      ) : null}

      {search ? (
        <div className={s.search}>
          <IconSearch aria-hidden className={s.searchIcon} />
          <input
            ref={input}
            type="search"
            aria-keyshortcuts={hotkey ? ariaKeyshortcuts("meta+k ctrl+k") : undefined}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (isComposing(e)) return;
              if (e.key !== "Escape") return;
              // Escape clears the field first, then leaves it; it never reaches a sheet around the sidebar while there is a query.
              if (query) {
                e.stopPropagation();
                setQuery("");
              } else e.currentTarget.blur();
            }}
            placeholder={search.placeholder ?? "Search"}
            aria-label="Search the sidebar"
            {...inputHints("search")}
            spellCheck={false}
            className={s.searchInput}
          />
          {query ? (
            <button type="button" aria-label="Clear search" onClick={clear} className={`${s.iconButton} ${s.searchClear}`}>
              <IconX aria-hidden />
            </button>
          ) : hotkey ? (
            <kbd dir="ltr" className={s.searchKbd}>
              {kbd}
            </kbd>
          ) : null}
        </div>
      ) : null}

      {q ? (
        // Results replace the views while you type; they update in place, without motion.
        <div className={s.scroll}>
          <p role="status" className={s.resultsStatus}>
            {hits.length === 0 ? `No matches for “${query.trim()}”` : hits.length === 1 ? "1 result" : `${hits.length} results`}
          </p>
          {hits.length > 0 ? (
            <ul className={s.links}>
              {hits.map((hit) => (
                <li key={hit.link.href}>
                  <Row link={hit.link} icon={hit.icon} where={hit.where} current={current} />
                </li>
              ))}
            </ul>
          ) : (
            <button type="button" onClick={clear} className={s.resultsClear}>
              Clear search
            </button>
          )}
        </div>
      ) : (
        <>
          {views.length > 1 && shown ? (
            <div className={s.views}>
              <SegmentedControl
                label="Sidebar view"
                size="sm"
                fullWidth
                value={shown.id}
                onValueChange={(id) => {
                  setView(id);
                  props.onViewChange?.(id);
                }}
                options={views.map((v) => ({ value: v.id, label: v.label }))}
              />
            </div>
          ) : null}
          {/* Views switch instantly; the sliding pill is the cue. */}
          <div className={s.scroll}>
            {shown?.groups.map((group, i) => (
              <Group key={`${shown.id}:${group.title ?? i}`} group={group} current={current} />
            ))}
          </div>
        </>
      )}

      {secondary?.length || footer ? (
        <div className={s.foot}>
          {secondary?.length ? <Links links={secondary} current={current} /> : null}
          {footer ? <div>{footer}</div> : null}
        </div>
      ) : null}
    </nav>
  );
}

function Group({ group, current }: { group: NavSidebarGroup; current?: string }) {
  const list = (
    <ul className={s.links}>
      {group.items.map((item) => (
        <li key={isFolder(item) ? `folder:${item.label}` : item.href}>{isFolder(item) ? <Folder folder={item} current={current} /> : <Row link={item} current={current} />}</li>
      ))}
    </ul>
  );
  return group.title ? (
    <Section title={group.title} defaultOpen={group.defaultOpen ?? true} holdsCurrent={holds(linksOf([group]), current)}>
      {list}
    </Section>
  ) : (
    <div className={s.group}>{list}</div>
  );
}

/** A titled group that folds under its title. */
function Section({ title, defaultOpen, holdsCurrent, children }: { title: string; defaultOpen: boolean; holdsCurrent: boolean; children: ReactNode }) {
  const [open, setOpen] = useFold(defaultOpen, holdsCurrent);
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} className={s.group}>
      <Collapsible.Trigger className={s.sectionTrigger}>
        {title}
        <IconChevronDown aria-hidden className={s.chevron} />
      </Collapsible.Trigger>
      <Collapsible.Panel className={s.fold}>{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** A row that folds open to its links, which hang off a hairline trunk dropping from its icon. */
function Folder({ folder, current }: { folder: NavSidebarFolder; current?: string }) {
  const [open, setOpen] = useFold(folder.defaultOpen ?? false, holds(folder.children, current));
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen}>
      <Collapsible.Trigger className={s.row}>
        {folder.icon ? (
          <span aria-hidden className={s.icon}>
            {folder.icon}
          </span>
        ) : null}
        <span className={s.label}>{folder.label}</span>
        <span aria-hidden className={s.chevronBox}>
          <IconChevronDown aria-hidden="true" className={s.chevron} />
        </span>
      </Collapsible.Trigger>
      <Collapsible.Panel className={s.fold}>
        <ul className={s.tree}>
          {folder.children.map((link) => (
            <li key={link.href} className={s.treeItem}>
              <Row link={link} current={current} />
            </li>
          ))}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function Links({ links, current }: { links: NavSidebarLink[]; current?: string }) {
  return (
    <ul className={s.links}>
      {links.map((link) => (
        <li key={link.href}>
          <Row link={link} current={current} />
        </li>
      ))}
    </ul>
  );
}

/** A link through the app's router link, with its badge, unread mark, or (in search results) where it lives. */
function Row({ link, icon = link.icon, where, current }: { link: NavSidebarLink; icon?: ReactNode; where?: string; current?: string }) {
  const count = typeof link.badge === "number";
  return (
    <PuiLink href={link.href} aria-current={link.href === current ? "page" : undefined} className={s.row}>
      {icon ? (
        <span aria-hidden className={s.icon}>
          {icon}
        </span>
      ) : null}
      <span className={s.label}>{link.label}</span>
      {link.unread && count ? (
        <>
          <Badge size="sm" pill className={s.unread}>
            {link.badge}
          </Badge>
          <span className={s.srOnly}> unread</span>
        </>
      ) : (
        <>
          {count ? <span className={s.count}>{link.badge}</span> : link.badge != null && link.badge !== false ? <span className={s.trail}>{link.badge}</span> : where ? <span className={s.meta}>{where}</span> : null}
          {link.unread ? (
            <span className={s.dot}>
              <span className={s.srOnly}>Unread</span>
            </span>
          ) : null}
        </>
      )}
    </PuiLink>
  );
}
