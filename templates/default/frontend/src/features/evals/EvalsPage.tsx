import { IconClipboardCheck } from "@tabler/icons-react";
import { Button } from "@/components/pui/button/button";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { useNavigate } from "react-router";
import { useCan } from "../../app/session";
import { useCreating } from "../../lib/creating";
import { ago } from "../../lib/format";
import { Empty, PageHeader, Panel, TablePager, useLocalTable } from "../../ui";
import { glyph, Plus } from "../../ui/icons";
import { EvalDialog } from "./EvalDialog";
import { useEvals } from "./hooks";
import type { EvalSummary } from "./types";

const EvalIcon = glyph(IconClipboardCheck);

const COLUMNS: DataTableColumn<EvalSummary>[] = [
  {
    key: "name",
    header: "Eval",
    pinned: true,
    className: "max-w-[24rem]",
    sortValue: (item) => item.name,
    cell: (item) => (
      <div className="min-w-0">
        <div className="truncate font-medium">{item.name}</div>
        {item.description && <div className="truncate text-xs text-muted">{item.description}</div>}
      </div>
    ),
  },
  {
    key: "prompt",
    header: "Prompt",
    className: "max-w-[16rem] truncate",
    sortValue: (item) => item.prompt_name ?? item.prompt_key,
    cell: (item) => <span className="text-ink-2">{item.prompt_name ?? item.prompt_key}</span>,
  },
  { key: "cases", header: "Cases", numeric: true, sortValue: (item) => item.cases, firstSort: "desc", cell: (item) => item.cases },
  { key: "runs", header: "Runs", numeric: true, sortValue: (item) => item.runs, firstSort: "desc", cell: (item) => item.runs },
  {
    key: "last",
    header: "Last run",
    numeric: true,
    className: "whitespace-nowrap",
    sortValue: (item) => item.last_run_at,
    firstSort: "desc",
    cell: (item) => <span className="text-muted">{ago(item.last_run_at)}</span>,
  },
];

export function EvalsPage() {
  const evals = useEvals();
  const list = useLocalTable(evals.data, COLUMNS, "evals");
  const canEdit = useCan("evals.edit");
  const navigate = useNavigate();
  const [creating, setCreating] = useCreating();
  return (
    <>
      <PageHeader
        title="Evals"
        description="Try a prompt on the same cases each time: compare a new version, or another model, with the one you use before you switch."
        actions={
          canEdit && (
            <Button size="sm" onClick={() => setCreating(true)}>
              <Plus /> New eval
            </Button>
          )
        }
      />
      <Panel footer={<TablePager label="Evals pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Evals"
          {...list.table}
          loading={evals.isPending}
          rowLabel={(item) => item.name}
          onRowAction={(item) => navigate(`/evals/${item.id}`)}
          empty={
            <Empty
              icon={<EvalIcon />}
              title="No evals yet"
              action={
                canEdit && (
                  <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
                    New eval
                  </Button>
                )
              }
            >
              Collect inputs a prompt has to get right, say what makes an answer pass, then compare versions and models on them.
            </Empty>
          }
        />
      </Panel>
      {creating && canEdit && <EvalDialog item={null} onClose={() => setCreating(false)} onSaved={(item) => navigate(`/evals/${item.id}`)} />}
    </>
  );
}
