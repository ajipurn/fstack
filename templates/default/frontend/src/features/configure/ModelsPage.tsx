import { ArrowsRotateRight, ArrowUturnCcwLeft, TrashBin } from "../../ui/icons";
import { Button, IconButton } from "@/components/pui/button/button";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { SearchField } from "@/components/pui/search-field/search-field";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { Select } from "@/components/pui/select/select";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useCallback, useDeferredValue, useMemo, useRef, useState } from "react";
import { useCan } from "../../app/session";
import { ago, perMillion, tokens } from "../../lib/format";
import { useDeletePrices, useModels, useSyncPrices } from "../../lib/hooks";
import type { CatalogModel, PriceKey, UnitRates } from "../../lib/types";
import { Chip, Empty, PageHeader, Panel, SectionHeader, SelectionBar, TablePager, useLocalTable, type Ticks } from "../../ui";

/** A row's key: catalog ids hold no "/", model ids may ("@cf/openai/gpt-oss-120b"). */
const keyOf = (m: PriceKey) => `${m.catalog_id}/${m.model_id}`;
const priceKey = (key: string): PriceKey => {
  const cut = key.indexOf("/");
  return { catalog_id: key.slice(0, cut), model_id: key.slice(cut + 1) };
};

const COLUMNS: DataTableColumn<CatalogModel>[] = [
  {
    key: "model",
    header: "Model",
    // It stays put while the prices scroll sideways under it.
    pinned: true,
    width: 260,
    sortValue: (m) => m.name,
    cell: (m) => (
      <>
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-medium">{m.name}</span>
          {m.reasoning && <Chip>reasoning</Chip>}
        </div>
        <div className="mono truncate text-xs text-muted" title={m.model_id}>
          {m.model_id}
        </div>
      </>
    ),
  },
  {
    key: "catalog",
    header: "Catalog",
    sortValue: (m) => m.catalog_id,
    cell: (m) => (
      <div className="flex items-center gap-1.5">
        <span className="whitespace-nowrap text-ink-2">{m.catalog_id}</span>
        {m.source === "manual" && <Chip tone="accent">manual</Chip>}
      </div>
    ),
  },
  { key: "input", header: "Input", numeric: true, sortValue: (m) => m.input, cell: (m) => perMillion(m.input) },
  { key: "output", header: "Output", numeric: true, sortValue: (m) => m.output, cell: (m) => perMillion(m.output) },
  { key: "cache", header: "Cache read", numeric: true, sortValue: (m) => m.cache_read, cell: (m) => <span className="text-ink-2">{perMillion(m.cache_read)}</span> },
  { key: "units", header: "Audio & images", numeric: true, cell: (m) => <span className="whitespace-nowrap text-xs text-ink-2">{unitLine(m.unit_rates)}</span> },
  {
    key: "context",
    header: "Context",
    numeric: true,
    firstSort: "desc",
    sortValue: (m) => m.context_limit,
    cell: (m) => <span className="text-ink-2">{m.context_limit ? tokens(m.context_limit) : "—"}</span>,
  },
];

export function ModelsPage() {
  const [query, setQuery] = useState("");
  const [catalog, setCatalog] = useState("");
  // The catalog, or the models deleted from it (to restore).
  const [view, setView] = useState<"catalog" | "deleted">("catalog");
  const deleted = view === "deleted";
  const deferred = useDeferredValue(query);
  const models = useModels(catalog, deferred, deleted);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The selection toolbar centres on the table, not on Configure's page beside its menu.
  const table = useRef<HTMLDivElement>(null);
  const remove = useDeletePrices();
  const { mutate: restoreRows } = useDeletePrices(true);
  // Rows waiting on the delete confirmation.
  const [deleting, setDeleting] = useState<string[]>([]);
  const unticked = (keys: string[]) => setSelected((ticked) => new Set([...ticked].filter((key) => !keys.includes(key))));
  // Restore at once; a delete asks first (no call is billed at a deleted model).
  const act = useCallback(
    (keys: string[]) => (deleted ? restoreRows(keys.map(priceKey), { onSuccess: () => unticked(keys) }) : setDeleting(keys)),
    [deleted, restoreRows],
  );
  // Syncing, deleting and restoring need models.manage; without it the catalog is to read.
  const canManage = useCan("models.manage");
  const columns = useMemo(() => (canManage ? [...COLUMNS, rowAction(deleted, act)] : COLUMNS), [deleted, act, canManage]);
  const list = useLocalTable(models.data?.models, columns, "models", `${catalog}|${deferred}|${view}`);
  const ticks: Ticks<CatalogModel> = canManage ? { selectedKeys: selected, onSelectionChange: setSelected } : {};
  const sync = useSyncPrices();
  const summary = models.data?.summary;
  const switchView = (next: "catalog" | "deleted") => {
    setView(next);
    setSelected(new Set());
  };

  return (
    <>
      <PageHeader
        title="Models & pricing"
        description={
          <>
            USD per 1M tokens (and per minute or character for audio) from <a className="text-ink underline decoration-line-3 underline-offset-2" href="https://models.dev" target="_blank" rel="noreferrer">models.dev</a>.
            Each call stores the rate it was billed at, so refreshing never rewrites history.
          </>
        }
        actions={
          canManage && (
            <Button size="sm" variant="secondary" loading={sync.isPending} onClick={() => sync.mutate()}>
              <ArrowsRotateRight /> Sync from models.dev
            </Button>
          )
        }
      />
      <SectionHeader
        title="Catalog"
        meta={
          summary
            ? deleted
              ? `${summary.deleted.toLocaleString()} deleted · no call is billed at them, and a sync keeps them deleted`
              : `${summary.models.toLocaleString()} models · ${summary.catalogs} catalogs · updated ${ago(summary.updated_at)}`
            : undefined
        }
        actions={
          <>
            {(deleted || !!summary?.deleted) && (
              <SegmentedControl
                size="sm"
                label="Show"
                value={view}
                onValueChange={switchView}
                options={[
                  { value: "catalog", label: "Catalog" },
                  { value: "deleted", label: `Deleted · ${summary?.deleted ?? 0}` },
                ]}
              />
            )}
            <div className="w-44">
              <Select
                size="sm"
                label="Catalog"
                hideLabel
                value={catalog || "__all"}
                onValueChange={(v) => setCatalog(v === "__all" ? "" : v)}
                options={[
                  { value: "__all", label: "All catalogs" },
                  ...(models.data?.catalogs ?? []).map((c) => ({ value: c.catalog_id, label: c.catalog_id, description: `${c.models} models` })),
                ]}
              />
            </div>
            <div className="w-56">
              <SearchField size="sm" label="Search models" hideLabel placeholder="Search models" value={query} onValueChange={setQuery} />
            </div>
          </>
        }
      />
      <div ref={table}>
        <Panel footer={<TablePager label="Models pages" pager={list.pager} total={list.total} />}>
          {/* While the first page loads, the table draws its own skeleton rows. */}
          {!models.isPending && !summary?.models && !deleted ? (
            <Empty
              icon={<ArrowsRotateRight />}
              title="No prices yet"
              action={
                canManage && (
                  <Button size="sm" loading={sync.isPending} onClick={() => sync.mutate()}>
                    Sync now
                  </Button>
                )
              }
            >
              Pull the public price list once; calls on unknown models are recorded as “unpriced”.
            </Empty>
          ) : (
            <DataTable
              aria-label="Models and prices"
              {...list.table}
              rowKey={keyOf}
              rowLabel={(m) => m.name}
              loading={models.isPending || models.isPlaceholderData}
              {...ticks}
              empty={
                deleted ? (
                  <Empty title="No deleted models">A model deleted from the catalog waits here to be restored.</Empty>
                ) : (
                  <Empty title="No matches">No model in this catalog matches the search.</Empty>
                )
              }
            />
          )}
        </Panel>
      </div>
      <SelectionBar
        anchor={table}
        count={selected.size}
        noun="model"
        onClear={() => setSelected(new Set())}
        actions={[
          deleted
            ? { label: "Restore", icon: <ArrowUturnCcwLeft />, onClick: () => act([...selected]) }
            : { label: "Delete", icon: <TrashBin />, destructive: true, onClick: () => act([...selected]) },
        ]}
      />
      <ConfirmDialog
        size="sm"
        open={deleting.length > 0}
        onOpenChange={(open) => !open && setDeleting([])}
        title={
          deleting.length === 1
            ? `Delete ${models.data?.models.find((m) => keyOf(m) === deleting[0])?.name ?? "this model"}?`
            : `Delete ${deleting.length.toLocaleString()} models?`
        }
        description="No call is billed at a deleted model, so its calls are recorded as unpriced, and a sync keeps it deleted. It can be restored, prices and all, from Deleted."
        confirmLabel={deleting.length === 1 ? "Delete model" : "Delete models"}
        tone="danger"
        onConfirm={() => remove.mutateAsync(deleting.map(priceKey)).then(() => unticked(deleting))}
      />
    </>
  );
}

/** The row's own Delete (Restore in the deleted view), shown while the row is hovered or
 *  focused (`.row-reveal`, styles/pui.css). */
function rowAction(deleted: boolean, act: (keys: string[]) => void): DataTableColumn<CatalogModel> {
  const verb = deleted ? "Restore" : "Delete";
  return {
    key: "action",
    header: <span className="sr-only">Actions</span>,
    className: "col-action",
    width: 44,
    minWidth: 44,
    resizable: false,
    cell: (m) => (
      <Tooltip content={verb}>
        <IconButton
          size="xs"
          variant={deleted ? "ghost" : "ghost-danger"}
          className="row-reveal"
          aria-label={`${verb} ${m.name}`}
          onClick={() => act([keyOf(m)])}
        >
          {deleted ? <ArrowUturnCcwLeft /> : <TrashBin />}
        </IconButton>
      </Tooltip>
    ),
  };
}

/** A model's audio and image-input prices, short: $0.006/min, $15/1M chars, image in $8. */
function unitLine(units: UnitRates): string {
  const parts: string[] = [];
  if (units.audio_minute !== undefined) parts.push(`${perMillion(units.audio_minute)}/min`);
  if (units.characters !== undefined) parts.push(`${perMillion(units.characters)}/1M chars`);
  if (units.input_audio !== undefined || units.output_audio !== undefined)
    parts.push(`audio in ${perMillion(units.input_audio)} · out ${perMillion(units.output_audio)}`);
  if (units.input_image !== undefined) parts.push(`image in ${perMillion(units.input_image)}`);
  return parts.join(" · ") || "—";
}
