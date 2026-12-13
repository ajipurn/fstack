import { ArrowsRotateRight, ArrowUturnCcwLeft, TrashBin } from "@gravity-ui/icons";
import { Button, IconButton } from "pui/button";
import { SearchField } from "pui/search-field";
import { SegmentedControl } from "pui/segmented-control";
import { Select } from "pui/select";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { Tooltip } from "pui/tooltip";
import { useCallback, useDeferredValue, useMemo, useState } from "react";
import { ago, perMillion, tokens } from "../../lib/format";
import { useDeletePrices, useModels, useSyncPrices } from "../../lib/hooks";
import type { CatalogModel, PriceKey, UnitRates } from "../../lib/types";
import { Chip, Empty, PageHeader, Panel, SectionHeader, SelectionBar, TablePager, useLocalTable } from "../../ui";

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
    className: "max-w-[22rem]",
    sortValue: (m) => m.name,
    cell: (m) => (
      <>
        <div className="truncate font-medium">{m.name}</div>
        <div className="mono truncate text-xs text-muted">{m.model_id}</div>
      </>
    ),
  },
  {
    key: "catalog",
    header: "Catalog",
    sortValue: (m) => m.catalog_id,
    cell: (m) => (
      <div className="flex items-center gap-1.5">
        <span className="text-ink-2">{m.catalog_id}</span>
        {m.source === "manual" && <Chip tone="accent">manual</Chip>}
        {m.reasoning && <Chip>reasoning</Chip>}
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
  const { mutate: deleteRows } = useDeletePrices();
  const { mutate: restoreRows } = useDeletePrices(true);
  // Delete, or in the deleted view restore, these rows; they leave the selection when done.
  const act = useCallback(
    (keys: string[]) =>
      (deleted ? restoreRows : deleteRows)(keys.map(priceKey), {
        onSuccess: () => setSelected((ticked) => new Set([...ticked].filter((key) => !keys.includes(key)))),
      }),
    [deleted, deleteRows, restoreRows],
  );
  const columns = useMemo(() => [...COLUMNS, rowAction(deleted, act)], [deleted, act]);
  const list = useLocalTable(models.data?.models, columns, "models", `${catalog}|${deferred}|${view}`);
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
          <Button size="sm" variant="secondary" loading={sync.isPending} onClick={() => sync.mutate()}>
            <ArrowsRotateRight /> Sync from models.dev
          </Button>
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
      <Panel footer={<TablePager label="Models pages" pager={list.pager} total={list.total} />}>
        {/* While the first page loads, the table draws its own skeleton rows. */}
        {!models.isPending && !summary?.models && !deleted ? (
          <Empty
            icon={<ArrowsRotateRight />}
            title="No prices yet"
            action={
              <Button size="sm" loading={sync.isPending} onClick={() => sync.mutate()}>
                Sync now
              </Button>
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
            selectedKeys={selected}
            onSelectionChange={setSelected}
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
      <SelectionBar
        count={selected.size}
        noun="model"
        onClear={() => setSelected(new Set())}
        actions={[
          deleted
            ? { label: "Restore", icon: <ArrowUturnCcwLeft />, onClick: () => act([...selected]) }
            : { label: "Delete", icon: <TrashBin />, destructive: true, onClick: () => act([...selected]) },
        ]}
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
    className: "w-0",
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
