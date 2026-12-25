# Frontend conventions

The dashboard's rules. The project-wide ones are in `../AGENTS.md`.

## UI and UX

PUI (`src/components/pui`) is the dashboard’s primary UI library. Start with the installed PUI components
and the shared compositions in `src/ui`. Match the interaction patterns on similar pages,
including keyboard navigation, focus, loading, empty and error states. Use custom markup
only for patterns those components do not cover, and use the shared theme tokens for them.
Check that focus indicators stay visible inside dialogs and scrolling containers.

## Implementation conventions

- Server state lives in TanStack Query. `lib/hooks.ts` owns the keys + endpoints that core
  pages or more than one feature use, and a feature's or module's own
  `features/<m>/hooks.ts` owns the rest. No global stores.
- Controls and overlays come from pui, a shadcn registry whose components are copied into
  `src/components/pui/` (`@/components/pui/<name>/<name>`, and `blocks/<name>/<name>` for
  the bigger ones; each file's types are its props, and usage is in
  https://github.com/ajipurn/pui under `docs/`). Leave those files as they came, so updates
  merge: what the dashboard changes goes in `styles/pui.css` or a composition in `src/ui`.
  One that isn't there yet comes with `npx shadcn@latest add "ajipurn/pui/<name>#v0.5.6"`
  (README, pui components). They are: Button, IconButton, ButtonLink and buttonClass
  (`button`), Input, Textarea, Select, SearchField, Combobox, Checkbox, Switch,
  SegmentedControl, NumberField (`allowEmpty` for a number that may be unset),
  ElasticSlider and RulerSlider (`hideLabel` in a row that names them), PasswordField (a key or secret, with show and hide), Dialog and ConfirmDialog (`dialog`), Drawer, Tooltip,
  DropdownMenu, UserMenu (the account menu, `AccountMenu` in `app/AppShell.tsx`), Tabs, Disclosure (`accordion`), Progress, FileDropzone and FileButton
  (`file-dropzone`), DataTable (`sortable-data-table`), Pagination (`pagination`, through `TablePager`), NavSidebar (the sidebar
  layout's panel beside `app/RailSidebar.tsx`'s rail, fed by `app/sidebar.ts`; its hover
  and current row glide, `app/SidebarGlide.tsx`),
  PromptStudio (a prompt's page, fed by `features/prompts/studio.ts`), AiChat (the
  Playground's conversation; `useChatAttach` in `lib/hooks.ts` is its `onAttach`), ModelPicker (a text
  model's pick, through `ui/CatalogModelPicker`, fed by `ui/catalogModels.tsx`; `pill` for the
  pill alone, as Prompt studio's header shows it; `effort` and `onEffortChange` give a
  reasoning model its Effort row, null for the model's own),
  MetricExplorer (Overview's figures, fed by `features/overview/metrics.ts`), and the rest:
  Breadcrumb, GenerationStats, DateRangePicker (Usage's range). Import each from its own path; its
  CSS comes with it. Pages compose them; don't
  restyle them inside features (`styles/pui.css` holds how a few sit in the dashboard's
  pages). Buttons take `onClick`, `disabled` and `loading`; pui's default variant is
  `primary`, so say `variant="secondary"` for the plain ones. A router link that looks like
  a button is a `ButtonLink href` (`PuiProvider` in `app/Root.tsx` sends it, and
  Breadcrumb's links, through React Router). Fields label themselves:
  `<Input label description error>`,
  `hideLabel` when the label shouldn't show; `Field` only names a control that has no label
  of its own (a SegmentedControl, a row of Checkboxes). pui draws with the dashboard's tokens
  (the `--pui-*` block at the end of `styles/tokens.css`). Always give it real data: several
  pui components play a demo when `status` or `data` is missing.
- The app's own compositions (`src/ui/index.ts`): Panel, Card, PageHeader, SectionHeader,
  Field, Chip, Dot, Kbd, Empty, Skeleton and its shapes (pui's SkeletonMorph: `Skeleton`
  for one piece, `lines` or a block, that morphs into its `children`; `PageSkeleton`,
  `PanelSkeleton`, `DetailSkeleton`, `ChartSkeleton` for a page, a panel, a drawer's rows and
  a chart; a table loads with DataTable's own `loading` rows, never a block), Spinner, Stat,
  BarChart, Meter, CodeBlock,
  CopyButton, Morph, AudioPlayer (with `useCue` from `ui/sharedAudio.ts` for the word playing
  in a transcript of its audio), ScrollArea, CatalogModelPicker (pui's ModelPicker over the
  text models of one provider or several, grouped by provider, with their catalog names,
  context and billed prices from `/providers/{id}/models`, and any typed id, which runs on
  the chosen provider; its value is a `ModelRef`, `{ provider, model }`), ModelPicker (pui's Combobox over a plain list
  of model ids: a prompt's test run), TablePager (pui's Pagination at a
  table's foot, with `usePager` and `useLocalTable`), SelectionBar (pui's SelectionToolbar,
  `inverted`, floating at the window's foot while rows are ticked), SaveBar.
- A page loads only what it uses. `sideEffects` in `package.json` says that importing a module
  of ours does nothing by itself, so the build drops what a page doesn't use from
  `src/ui/index.ts`. A module imported only for what it does (`import "./x"`) has to be
  listed there, or the build leaves it out; stylesheets and `src/main.tsx` are.
  pui's CSS for `src/ui` stays in the first load, before `src/styles` (`kitCss` in
  `vite.config.ts`).
- Providers uses a compact connection list with a shared Panel, PUI menus and a TablePager
  when there are multiple pages. Keep each connection keyboard accessible.
- Other lists are a `DataTable` (a grid: arrow keys, Enter opens a row) with `columns` (`key`,
  `header`, `cell`) and `rows`: `sortValue` sorts in the browser, `sortable` leaves it to
  the server; `loading` draws skeleton rows, `empty` an `<Empty>` (shown alone when there
  are no rows), `onRowAction` opens a row. Ticks are `selectedKeys` + `onSelectionChange`, a
  Set of ids that outlives paging (shift-click or Shift+↑/↓ for a range), with a
  `SelectionBar` for what to do with them (`anchor`, a ref to the table's wrapper, centres it
  on a table that shares its page with a menu, as Configure's do). A delete asks first
  (`ConfirmDialog`). The checkboxes, and a row's own action (an xs
  IconButton with `className="row-reveal"`), show while the row is hovered or focused, and
  every checkbox once one is ticked (`styles/pui.css`). That action's column is
  `className: "col-action"` with `width: 44, minWidth: 44, resizable: false`. Columns resize
  by dragging a header's edge, kept per table in the browser (`useColumnWidths(scope)`,
  spread on the DataTable; `useLocalTable` includes it). A table wider than its panel
  scrolls sideways: give its key column `pinned: true` and it stays put, with the
  checkboxes before it. Column labels stay on one line. Rows that open or tick can't be drag-selected, so
  values people copy belong in the row's detail (`CopyButton`). Every table is a
  `DataTable` (no plain `<table>` markup), paged with pui's `Pagination` in its panel's
  foot: `<Panel footer={<TablePager label pager total />}>`. A log that grows (requests,
  jobs) pages on the server: `usePager(scope, filters)` gives
  `limit`/`offset` for the hook, which reads the page and `X-Total-Count` with `getPage`
  (`lib/api.ts`; `/jobs` has `total` in its body); a new `filters` value goes back to page
  1. A short table the browser holds whole (prompts, a feature's short lists) is
  `useLocalTable(rows, COLUMNS, scope)`: spread its `table` on the DataTable, so the
  headers sort the whole list, not one page. Rows per page are kept per `scope`
  (`usePageSize`), and a page past the end moves to the last one. A form with unsaved edits
  ends with a `SaveBar`. Helpers in `lib/`: `neighbours` (a
  detail view's previous/next), `pageSize`, `download` (`downloadFile`, `saveBlob`,
  `filenameFrom`; `getFile` in `lib/api.ts` for the bytes).
- Sound: only toasts make one. `lib/notify.ts` plays it with each toast (success, error,
  info), off until the viewer turns sound on in the account menu; nothing else calls
  `play` from `lib/sound.ts`.
- Styling: tokens in `styles/tokens.css`, kit classes in `styles/kit.css`, Tailwind utilities
  for layout. A feature's own pages are styled in its folder (`features/<f>/<f>.css`, which
  its `module.ts` imports), so a project without the feature carries none of it; such a
  sheet may load before `styles/index.css`, so one that puts rules in Tailwind's layers names
  them first (`@layer theme, base, components, utilities;`). Neutral, dense and flat, like
  a tool: neutral surfaces, one accent, hairline rings, no loud gradients. A panel or card
  is one surface with a hairline ring and no shadow; a panel's head and foot are split off
  by hairlines. A table's panel is Clerk-style
  (`styles/pui.css`): a gray frame holding the column headers and its foot (the
  pagination: range at one end, pager at the other) around an inset card of 60px rows. It
  has no head: the table's title and controls go in a `SectionHeader` above it
  (`ui/tablePanels.test.ts` checks).
  The Playground is a `studio`: a 20rem panel (`ModelSettings`: the model, parameters and
  tools; `PromptEditor`: system message, example turns, variables) beside its AiChat, which
  fill the window once the content area is wide enough for both (`styles/layout.css`, a
  container query on `.app-content`) and scroll inside, with Compare in the header. Comparing,
  it is two AiChats (`composer={false}`, each with its own model) over one `ChatComposer`
  that sends to both (`AiChatHandle.send`).
- Icons are Tabler's, as pui's are, from `ui/icons.tsx`: the theme's icon stroke
  (`--pui-icon-stroke`), 16px unless CSS sizes them. An icon it doesn't list is
  `glyph(IconName)` in the file that needs it, so `fstack update` never merges into the list.
- Motion: 120–280 ms, `--ease-out`, interruptible transitions; everything respects
  `prefers-reduced-motion`. Numbers that change use `<Morph>`.
- Everything is at the workspace's scale (`--pui-scale`, 100% unless Configure →
  Appearance says otherwise): pui's type, spacing and controls, and the app's text sizes and
  Tailwind spacing, which multiply by it.
  Text sizes before it: 13px body, 12px secondary, 20px page titles (`text-2xs` 11 …
  `text-xl` 20). Never a size that skips the scale.
- Sizes are pui's at the workspace's density and rounding (`--pui-row-adjust` and
  `--pui-rounding` in `styles/tokens.css`; by default pui's default density and large
  corners): xs 24 / sm 32 / md 40 / lg 48 px at the default 100% scale, each with pui's
  text, padding and radius (12px control corners, 18px panels). The app's
  own control-like pieces (nav items, crumbs, the status icon, the account avatar) take the
  same scale from `styles/tokens.css` (`--control-h-*`,
  `--control-r-sm`, `--control-r`), and panels, cards and bars pui's panel radius
  (`--panel-r`); never a size of their own. Every button names its size, never pui's md
  default (`ui/buttonSizes.test.ts` checks): sm, the sidebar's row height, for page-header
  actions, panel and section heads, toolbars, dialogs, empty states and forms; xs for panel
  feet and inline row actions. A button that deletes is pui's danger variant: `danger` with
  its label, `ghost-danger` as an icon-only row action (`ui/deleteButtons.test.ts` checks);
  its ConfirmDialog is `tone="danger"`. Selects, inputs and SegmentedControls take the same
  `size` as the buttons beside them. Form grids are `gap-x-3 gap-y-4 items-start`.
- The navigation's tabs are `TABS` in `app/AppShell.tsx`, with modules' tabs right after the
  Playground (`app/modules.ts`). A module's `home` is the page the dashboard opens on instead of
  Overview: its tab comes first, and Overview moves to `/overview`. A module's `hide` takes core
  pages out of the navigation; their paths still open, except Overview's (`app/home.ts`). A
  project sets both in a `module.ts` of its own, never in `TABS` or `app/router.tsx`. A tab's `useBranch`, a React hook, feeds its sidebar row
  (`Branch` in `app/sidebar.ts`): `count` is its badge, and `items`, even none yet, fold it
  open to "All …" (the page), the items, then `add`. Overview counts the running jobs, and
  Prompts folds open to each prompt and New prompt. The shell calls every tab's hook on every
  render, whatever the role can open, so a hook gates what it fetches with `useCan`
  (`usePrompts(useCan("prompts.view"))`).
- An outage ends without a reload. A query that polls stops for the API's 404, never for any
  error (`isGone` in a feature's `hooks.ts`). Only a 401 means signed out: until the API
  answers, `Root` waits. `app/PageError.tsx` stands in for a page that failed, inside the
  shell, and loads the dashboard again if the page's files were what was missing.
- The app's name lives in `src/app/brand.ts`. The logo (`BrandMark`) and the favicon
  (`vite.config.ts`) are drawn from `APP_NAME` and the accent: never hard-code either.
- Workspace-wide preferences are `services/settings.py` keys with a default, read with
  `useSettings()`; Configure → Appearance edits them: the navigation (on top by default)
  and pui's theme options, the accent (the project's own, or one of pui's), density, corners
  and scale, and the time zone. `app/look.ts` puts the theme on `<html>` as `data-accent`, `data-density`,
  `data-radius` and `data-scale` (index.html too, from the remembered settings, before the
  first paint), and `styles/tokens.css` turns those into tokens. Anything accent-coloured
  reads `--accent` (or `--accent-main`), never `--accent-base`, which is only the project's
  own colour.
- Times are the workspace's time zone (`timezone`, Asia/Jakarta by default), never the browser's:
  `dateTime` and `dayIn` in `lib/format.ts` show in it (`useLook` sets it while the shell
  renders), and a range of days ends on its today (`zoneToday` in `features/usage/usage.ts`).
  The server counts Usage's and Overview's days from its midnights.
