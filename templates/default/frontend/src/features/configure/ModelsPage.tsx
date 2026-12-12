import { ArrowsRotateRight } from "@gravity-ui/icons";
import { Button } from "pui/button";
import { SearchField } from "pui/search-field";
import { Select } from "pui/select";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { useDeferredValue, useState } from "react";
import { ago, perMillion, tokens } from "../../lib/format";
import { useModels, useSyncPrices } from "../../lib/hooks";
import type { CatalogModel, UnitRates } from "../../lib/types";
import { Chip, Empty, PageHeader, Panel, SectionHeader, Skeleton, TablePager, useLocalTable } from "../../ui";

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
  const deferred = useDeferredValue(query);
  const models = useModels(catalog, deferred);
  const list = useLocalTable(models.data?.models, COLUMNS, "models", `${catalog}|${deferred}`);
  const sync = useSyncPrices();
  const summary = models.data?.summary;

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
        meta={summary ? `${summary.models.toLocaleString()} models · ${summary.catalogs} catalogs · updated ${ago(summary.updated_at)}` : undefined}
        actions={
          <>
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
        {models.isPending ? (
          <Skeleton className="m-4 h-48" />
        ) : !summary?.models ? (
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
            rowKey={(m) => `${m.catalog_id}/${m.model_id}`}
            rowLabel={(m) => m.name}
            loading={models.isPlaceholderData}
            empty={<Empty title="No matches">No model in this catalog matches the search.</Empty>}
          />
        )}
      </Panel>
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
  return parts.join(" · ") || "—";
}
