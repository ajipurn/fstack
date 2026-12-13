import { ArrowsRotateRight, ArrowUturnCcwLeft, TrashBin } from "@gravity-ui/icons";
import { Button } from "pui/button";
import { ConfirmDialog } from "pui/dialog";
import { DataGrid, type DataGridColumn, type DataGridRow } from "pui/data-grid";
import { SegmentedControl } from "pui/segmented-control";
import { useEffect, useMemo, useState } from "react";
import { ago, perMillion } from "../../lib/format";
import { useDeletePrices, useModels, useSyncPrices } from "../../lib/hooks";
import type { CatalogModel, PriceKey, UnitRates } from "../../lib/types";
import { Card, Empty, PageHeader, SectionHeader } from "../../ui";

/** A row's id: catalog ids hold no "/", model ids may ("@cf/openai/gpt-oss-120b"). */
const keyOf = (m: PriceKey) => `${m.catalog_id}/${m.model_id}`;
const priceKey = (key: string): PriceKey => {
  const cut = key.indexOf("/");
  return { catalog_id: key.slice(0, cut), model_id: key.slice(cut + 1) };
};

/** A catalog model as a grid row: the plain values the grid sorts, filters, searches and
 *  exports. A price the catalog lacks stays empty, never $0. */
function gridRow(m: CatalogModel): DataGridRow {
  return {
    id: keyOf(m),
    name: m.name,
    model_id: m.model_id,
    catalog: m.catalog_id,
    input: m.input,
    output: m.output,
    cache_read: m.cache_read,
    units: unitLine(m.unit_rates) || null,
    context: m.context_limit,
    reasoning: m.reasoning ? "yes" : "no",
    source: m.source,
  };
}

/** Read-only columns (the grid would let a cell be typed in otherwise). Prices are USD per 1M
 *  tokens: three places, four for cache reads, which run to tenths of a cent. */
function gridColumns(catalogs: string[]): DataGridColumn[] {
  const columns: DataGridColumn[] = [
    { key: "name", label: "Model", pinned: true, width: 210 },
    { key: "model_id", label: "Id", width: 280 },
    { key: "catalog", label: "Catalog", type: "select", options: catalogs, width: 170 },
    { key: "input", label: "Input", type: "currency", decimals: 3, width: 116 },
    { key: "output", label: "Output", type: "currency", decimals: 3, width: 124 },
    { key: "cache_read", label: "Cache read", type: "currency", decimals: 4, width: 140 },
    { key: "units", label: "Audio & images", width: 170 },
    { key: "context", label: "Context", type: "number", width: 116 },
    { key: "reasoning", label: "Reasoning", type: "select", options: ["yes", "no"], width: 116 },
    { key: "source", label: "Source", type: "select", options: ["models.dev", "manual"], width: 124 },
  ];
  return columns.map((column) => ({ ...column, editable: false }));
}

/** The grid's height: what the window leaves under the page's header, at least 360px. */
function useGridHeight() {
  const measure = () => Math.max(360, window.innerHeight - 300);
  const [height, setHeight] = useState(measure);
  useEffect(() => {
    const resize = () => setHeight(measure());
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, []);
  return height;
}

export function ModelsPage() {
  // The catalog, or the models deleted from it (to restore).
  const [view, setView] = useState<"catalog" | "deleted">("catalog");
  const deleted = view === "deleted";
  const models = useModels("", "", deleted);
  const [selected, setSelected] = useState<string[]>([]);
  const remove = useDeletePrices();
  const { mutate: restoreRows } = useDeletePrices(true);
  // Ticked rows waiting on the delete confirmation.
  const [deleting, setDeleting] = useState<DataGridRow[]>([]);
  const sync = useSyncPrices();
  const summary = models.data?.summary;
  const rows = useMemo(() => (models.data?.models ?? []).map(gridRow), [models.data]);
  const columns = useMemo(() => gridColumns([...new Set(rows.map((row) => String(row.catalog)))].sort()), [rows]);
  const height = useGridHeight();
  const restore = (ticked: DataGridRow[]) =>
    restoreRows(
      ticked.map((row) => priceKey(row.id)),
      { onSuccess: () => setSelected([]) },
    );
  const switchView = (next: "catalog" | "deleted") => {
    setView(next);
    setSelected([]);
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
          (deleted || !!summary?.deleted) && (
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
          )
        }
      />
      {!models.isPending && !summary?.models && !deleted ? (
        <Card>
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
        </Card>
      ) : (
        // A fresh grid per view: its search, filters and sort belong to the list they were set on.
        // Rows to read and tick, with no spreadsheet cell selection (.grid-rows-only, pui.css).
        <div className="grid-rows-only">
          <DataGrid
            key={view}
            label={deleted ? "Deleted models" : "Models and prices"}
            columns={columns}
            rows={rows}
            loading={models.isPending}
            maxHeight={height}
            rowNumbers={false}
            selectionStats={false}
            totals={false}
            canDeleteRows={false}
            selectedRowIds={selected}
            onSelectedRowIdsChange={setSelected}
            bulkActions={[
              deleted
                ? { label: "Restore", icon: <ArrowUturnCcwLeft />, onAction: restore }
                : { label: "Delete", icon: <TrashBin />, tone: "danger", onAction: setDeleting },
            ]}
            exportFormats={["csv", "xlsx"]}
            exportFileName={deleted ? "deleted-model-prices" : "model-prices"}
            emptyMessage={deleted ? "No deleted models: a model deleted from the catalog waits here to be restored." : "No model matches."}
          />
        </div>
      )}
      <ConfirmDialog
        open={deleting.length > 0}
        onOpenChange={(open) => !open && setDeleting([])}
        title={deleting.length === 1 ? `Delete ${deleting[0].name}?` : `Delete ${deleting.length.toLocaleString()} models?`}
        description="No call is billed at a deleted model, so its calls are recorded as unpriced, and a sync keeps it deleted. It can be restored, prices and all, from Deleted."
        confirmLabel={deleting.length === 1 ? "Delete model" : "Delete models"}
        tone="danger"
        onConfirm={() => remove.mutateAsync(deleting.map((row) => priceKey(row.id))).then(() => setSelected([]))}
      />
    </>
  );
}

/** A model's audio and image-input prices, short: $0.006/min, $15/1M chars, image in $8. */
function unitLine(units: UnitRates): string {
  const parts: string[] = [];
  if (units.audio_minute !== undefined) parts.push(`${perMillion(units.audio_minute)}/min`);
  if (units.characters !== undefined) parts.push(`${perMillion(units.characters)}/1M chars`);
  if (units.input_audio !== undefined || units.output_audio !== undefined)
    parts.push(`audio in ${perMillion(units.input_audio)} · out ${perMillion(units.output_audio)}`);
  if (units.input_image !== undefined) parts.push(`image in ${perMillion(units.input_image)}`);
  return parts.join(" · ");
}
