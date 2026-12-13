import { SegmentedControl } from "pui/segmented-control";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { useMemo, useState } from "react";
import { clock, count, ms, percent, tokens, usd } from "../../lib/format";
import type { Capability, UsageRow, UsageSummary } from "../../lib/types";
import { Empty, Panel, SectionHeader, TablePager, useLocalTable } from "../../ui";
import { CAPABILITIES } from "./usage";

type Group = "model" | "provider" | "prompt" | "capability";
/** One group's requests, named for the table. */
type Row = UsageRow & { key: string; label: string; sub?: string };

const GROUPS: { value: Group; label: string }[] = [
  { value: "model", label: "Model" },
  { value: "provider", label: "Provider" },
  { value: "prompt", label: "Prompt" },
  { value: "capability", label: "Capability" },
];

const ROWS: Record<Group, (data: UsageSummary) => Row[]> = {
  model: (data) => data.by_model.map((r) => ({ ...r, key: `${r.provider_name}/${r.model}`, label: r.model, sub: r.provider_name })),
  provider: (data) =>
    data.by_provider.map((r) => ({ ...r, key: `${r.provider_id}/${r.provider_name}`, label: r.provider_name || "Unnamed provider" })),
  prompt: (data) => data.by_prompt.map((r) => ({ ...r, key: r.prompt_key, label: r.prompt_key })),
  capability: (data) =>
    data.by_capability.map((r) => ({ ...r, key: r.capability, label: CAPABILITIES.find((c) => c.value === r.capability)?.label ?? r.capability })),
};

/** What the requests were measured in: tokens, or what transcription heard and speech said. */
type Unit = "tokens" | "audio" | "characters";
const unitOf = (capability: Capability | ""): Unit =>
  capability === "transcribe" ? "audio" : capability === "speech" ? "characters" : "tokens";

const UNIT_COLUMN: Record<Unit, DataTableColumn<Row>> = {
  tokens: { key: "tokens", header: "Tokens", numeric: true, firstSort: "desc", sortValue: (r) => r.tokens, cell: (r) => tokens(r.tokens) },
  audio: { key: "audio", header: "Audio", numeric: true, firstSort: "desc", sortValue: (r) => r.audio_seconds, cell: (r) => clock(r.audio_seconds) },
  characters: { key: "characters", header: "Characters", numeric: true, firstSort: "desc", sortValue: (r) => r.characters, cell: (r) => count(r.characters) },
};

function columnsOf(group: Group, unit: Unit): DataTableColumn<Row>[] {
  return [
    {
      key: "name",
      header: GROUPS.find((g) => g.value === group)!.label,
      className: "max-w-[22rem]",
      pinned: true,
      sortValue: (r) => r.label,
      cell: (r) => (
        <div className="min-w-0">
          <div className={group === "model" || group === "prompt" ? "mono truncate text-xs" : "truncate font-medium"}>{r.label}</div>
          {r.sub && <div className="truncate text-xs text-muted">{r.sub}</div>}
        </div>
      ),
    },
    { key: "calls", header: "Requests", numeric: true, firstSort: "desc", sortValue: (r) => r.calls, cell: (r) => count(r.calls) },
    {
      key: "errors",
      header: "Errors",
      numeric: true,
      firstSort: "desc",
      sortValue: (r) => r.errors,
      cell: (r) =>
        r.errors ? (
          <span className="text-danger">
            {count(r.errors)} <span className="text-xs">· {percent(r.errors / r.calls)}</span>
          </span>
        ) : (
          <span className="text-muted">0</span>
        ),
    },
    UNIT_COLUMN[unit],
    { key: "cost", header: "Cost", numeric: true, firstSort: "desc", sortValue: (r) => r.cost_usd, cell: (r) => usd(r.cost_usd) },
    {
      key: "latency",
      header: "Avg latency",
      numeric: true,
      firstSort: "desc",
      sortValue: (r) => r.avg_latency_ms,
      cell: (r) => <span className="text-ink-2">{ms(r.avg_latency_ms)}</span>,
    },
  ];
}

/** The window's requests by model, provider, prompt or capability, priciest first. */
export function Breakdown({ data, capability }: { data: UsageSummary | undefined; capability: Capability | "" }) {
  const unit = unitOf(capability);
  const [group, setGroup] = useState<Group>("model");
  const rows = useMemo(() => (data ? ROWS[group](data) : undefined), [data, group]);
  const columns = useMemo(() => columnsOf(group, unit), [group, unit]);
  const list = useLocalTable(rows, columns, "usage-breakdown", group);
  return (
    <section>
      <SectionHeader
        title="Breakdown"
        actions={
          <SegmentedControl
            size="sm"
            label="Group by"
            value={group}
            onValueChange={(v) => setGroup(GROUPS.find((g) => g.value === v)?.value ?? "model")}
            options={GROUPS}
          />
        }
      />
      <Panel footer={<TablePager label="Breakdown pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label={`Requests by ${group}`}
          {...list.table}
          rowKey={(r) => r.key}
          rowLabel={(r) => r.label}
          loading={!data}
          empty={<Empty title="Nothing in this range">No request in these days matches the filters.</Empty>}
        />
      </Panel>
    </section>
  );
}
