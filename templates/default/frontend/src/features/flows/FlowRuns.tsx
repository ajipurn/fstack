import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { ago, tokens, usd } from "../../lib/format";
import { Empty, Morph, Panel, SectionHeader, TablePager, useColumnWidths, usePager } from "../../ui";
import { useFlowRuns } from "./hooks";
import { RunStatusChip } from "./RunStatusChip";
import type { FlowRunSummary } from "./types";

const FLOW: DataTableColumn<FlowRunSummary> = {
  key: "flow",
  header: "Flow",
  className: "max-w-[14rem] truncate",
  cell: (run) => run.title ?? <span className="mono text-xs text-ink-2">{run.flow}</span>,
};

const COLUMNS: DataTableColumn<FlowRunSummary>[] = [
  {
    key: "input",
    header: "Input",
    pinned: true,
    rowHeader: true,
    className: "max-w-[28rem]",
    cell: (run) => (
      <div className="min-w-0">
        <div className="mono truncate text-xs">{run.preview}</div>
        <div className="mono truncate text-2xs text-faint">{run.id}</div>
      </div>
    ),
  },
  { key: "status", header: "Status", className: "w-0 whitespace-nowrap", cell: (run) => <RunStatusChip status={run.status} /> },
  { key: "model", header: "Model", className: "max-w-[14rem] truncate", cell: (run) => <span className="mono text-xs text-ink-2">{run.model}</span> },
  {
    key: "tokens",
    header: "Tokens",
    numeric: true,
    cell: (run) => <Morph>{tokens(run.usage.input_tokens + run.usage.output_tokens)}</Morph>,
  },
  {
    key: "cost",
    header: "Cost",
    numeric: true,
    cell: (run) => (run.usage.cost_usd === null ? <span className="text-muted">unpriced</span> : usd(run.usage.cost_usd, { precise: true })),
  },
  {
    key: "started",
    header: "Started",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (run) => <span className="text-muted">{ago(run.created_at)}</span>,
  },
];
const EVERY_FLOW = [COLUMNS[0], FLOW, ...COLUMNS.slice(1)];

/** Runs newest first, a page at a time from the server: one flow's (`flow`), or every flow's
 *  with a Flow column. A row opens its run. */
export function FlowRuns({ flow, title, empty }: { flow?: string; title: string; empty: ReactNode }) {
  const scope = flow ? "flow-runs" : "flows-runs";
  const pager = usePager(scope, flow);
  const widths = useColumnWidths(scope);
  const runs = useFlowRuns(flow ?? "", { limit: pager.pageSize, offset: pager.offset });
  const navigate = useNavigate();
  return (
    <section>
      <SectionHeader title={title} />
      <Panel footer={<TablePager label={`${title} pages`} pager={pager} total={runs.data?.total} />}>
        <DataTable
          {...widths}
          aria-label={title}
          columns={flow ? COLUMNS : EVERY_FLOW}
          rows={runs.data?.items}
          loading={runs.isPending}
          rowLabel={(run) => run.preview.slice(0, 80)}
          onRowAction={(run) => navigate(`/flows/${encodeURIComponent(run.flow)}/runs/${run.id}`)}
          empty={<Empty title="No runs yet">{empty}</Empty>}
        />
      </Panel>
    </section>
  );
}
