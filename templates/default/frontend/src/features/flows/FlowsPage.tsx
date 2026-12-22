import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useNavigate } from "react-router";
import { ago } from "../../lib/format";
import { Empty, PageHeader, Panel, SectionHeader, TablePager, useLocalTable } from "../../ui";
import { FlowRuns } from "./FlowRuns";
import { useFlows } from "./hooks";
import type { FlowSummary } from "./types";

const COLUMNS: DataTableColumn<FlowSummary>[] = [
  {
    key: "title",
    header: "Flow",
    pinned: true,
    className: "max-w-[16rem]",
    sortValue: (flow) => flow.title,
    cell: (flow) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{flow.title}</div>
        <div className="mono truncate text-2xs text-faint">{flow.name}</div>
      </div>
    ),
  },
  { key: "about", header: "About", className: "max-w-[28rem] truncate", cell: (flow) => <span className="text-ink-2">{flow.about}</span> },
  {
    key: "prompts",
    header: "Prompts",
    className: "max-w-[16rem] truncate",
    cell: (flow) => <span className="mono text-xs text-ink-2">{flow.prompts.join(", ")}</span>,
  },
  { key: "runs", header: "Runs", numeric: true, sortValue: (flow) => flow.runs, firstSort: "desc", cell: (flow) => flow.runs },
  {
    key: "last",
    header: "Last run",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (flow) => flow.last_run_at,
    firstSort: "desc",
    cell: (flow) => <span className="text-muted">{ago(flow.last_run_at)}</span>,
  },
];

/** The catalog of flows, and the latest runs of all of them. */
export function FlowsPage() {
  const flows = useFlows();
  const list = useLocalTable(flows.data, COLUMNS, "flows");
  const navigate = useNavigate();
  return (
    <>
      <PageHeader
        title="Flows"
        description="Steps that run prompts in order or side by side, each on the model you pick. The background worker carries each run on, and a run that stops part-way resumes from its last finished step."
      />
      <section className="mb-6">
        <SectionHeader title="Catalog" />
        <Panel footer={<TablePager label="Flows pages" pager={list.pager} total={list.total} />}>
          <DataTable
            aria-label="Flows"
            {...list.table}
            loading={flows.isPending}
            rowKey={(flow) => flow.name}
            rowLabel={(flow) => flow.title}
            onRowAction={(flow) => navigate(`/flows/${encodeURIComponent(flow.name)}`)}
            empty={
              <Empty title="No flows yet">
                A flow is code: add one under <span className="mono">backend/app/features/flows/</span>.
              </Empty>
            }
          />
        </Panel>
      </section>
      <FlowRuns title="Recent runs" empty="Open a flow and run it: each run lists here, newest first." />
    </>
  );
}
