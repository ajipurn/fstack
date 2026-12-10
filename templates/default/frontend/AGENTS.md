# Frontend conventions

The dashboard's rules. The project-wide ones are in `../AGENTS.md`.

- Server state lives in TanStack Query. `lib/hooks.ts` owns the keys + endpoints that core
  pages or more than one feature use, and a feature's or module's own
  `features/<m>/hooks.ts` owns the rest. No global stores.
- UI primitives come from `src/ui` (react-aria-components, OverlayScrollbars, torph,
  notch-toast). Pages compose them; don't restyle primitives inside features. Buttons take
  `onPress` and `isDisabled`; a Menu or Tooltip trigger must be a ui `Button`/`PlainButton`
  (or `Focusable`). Inside `<Field label>` an Input, Textarea, Select or ModelPicker is
  labelled automatically — no ids.
- pui (`pui/<component>`) adds components the kit lacks: Breadcrumb and AgentStatus on a
  run, GenerationStats in the Playground, DateRangePicker and Sunburst on Usage. Import each
  from its own path; its CSS comes with it. It draws with the dashboard's tokens (the
  `--pui-*` block at the end of `styles/tokens.css`) and its links go through React Router
  (`PuiProvider` in `app/Root.tsx`). Always give it real data: several pui components play a
  demo when `status` or `data` is missing. Tests load pui through Vite (`vite.config.ts`).
- The kit (`src/ui/index.ts`): Button, PlainButton, Input, Textarea, Select, ModelPicker,
  SearchField, Switch, Checkbox, Segmented, Radio, Dropzone, FileButton · Dialog,
  ConfirmDialog, Drawer, Menu,
  Tooltip · Panel, Card, PageHeader, SectionHeader, Tabs, Field, Disclosure, Chip, Dot, Kbd,
  Empty, Skeleton, Spinner, Progress, Stat, BarChart, Meter, CodeBlock, CopyButton, Morph,
  AudioPlayer, ScrollArea · Table, Pagination, ActionBar, SaveBar.
- Lists are a `Table` (react-aria grid: arrow keys, Enter opens a row) with `columns` and
  `rows`: `sortValue` sorts in the browser, `sortable` leaves it to the server; `loading`
  draws skeleton rows, `empty` an `<Empty>` (shown alone when there are no rows),
  `onRowAction` opens a row. Ticks are `selected` + `onSelectedChange`, a Set of ids that
  outlives paging (shift-click or Shift+↑/↓ for a range), with an `ActionBar` for what to
  do with them. Rows that open or tick can't be drag-selected, so values people copy belong
  in the row's detail (`CopyButton`). Plain `.table` markup (the Prompts list) is still fine
  for a short list that doesn't sort, page or tick, but only `Table` rows open from the
  keyboard. Paged lists keep their size with `usePageSize()` and put `Pagination` in the
  panel foot; it moves a page left past the end back to the last one. A form with unsaved
  edits ends with a `SaveBar`. Helpers in `lib/`: `sortRows`, `rangeSelect`, `neighbours` (a
  detail view's previous/next), `pageSize`, `download` (`downloadFile`, `saveBlob`,
  `filenameFrom`; `getFile` in `lib/api.ts` for the bytes).
- Interactive states are react-aria data attributes (`data-hovered`, `data-pressed`,
  `data-focus-visible`, `data-selected`, `data-disabled`); popovers, dialogs and tooltips
  animate from `data-entering` / to `data-exiting`. Style those, not `:hover`/`:focus`.
- Styling: tokens in `styles/tokens.css`, kit classes in `styles/kit.css`, Tailwind utilities
  for layout. Neutral surfaces, one accent, hairline rings — no loud gradients.
- Motion: 120–280 ms, `--ease-out`, interruptible transitions; everything respects
  `prefers-reduced-motion`. Numbers that change use `<Morph>`.
- Text sizes: 13px body, 12px secondary, 20px page titles (`text-2xs` 11 … `text-xl` 20).
- Sizes come from one scale (`styles/tokens.css`): xs 24 / sm 28 / md 32 / lg 36 px, each
  with its text (11/12/13/14) and icon (12/14/16/16) size. Page-header actions are md,
  panel heads, section heads and toolbars sm, panel feet xs. Selects and Segmented take
  the same `size` as the buttons beside them. Form grids are `gap-x-3 gap-y-4`.
- The app's name lives in `src/app/brand.ts`. The logo (`BrandMark`) and the favicon
  (`vite.config.ts`) are drawn from `APP_NAME` and the accent: never hard-code either.
- Workspace-wide preferences (the navigation layout today) are `services/settings.py`
  keys with a default, read with `useSettings()`; Configure → Layout edits them.
