import { FileText, Plus, TrashBin } from "../../ui/icons";
import { Button, IconButton } from "@/components/pui/button/button";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Input } from "@/components/pui/input/input";
import { Textarea } from "@/components/pui/textarea/textarea";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useMemo, useState } from "react";
import { useNavigate } from "react-router";
import { useCan } from "../../app/session";
import { useCreating } from "../../lib/creating";
import { ago } from "../../lib/format";
import { useCreatePrompt, usePrompts } from "../../lib/hooks";
import type { PromptSummary } from "../../lib/types";
import { Chip, Empty, PageHeader, Panel, SelectionBar, TablePager, useLocalTable, type Ticks } from "../../ui";
import { DeletePromptsDialog } from "./DeletePromptsDialog";

const COLUMNS: DataTableColumn<PromptSummary>[] = [
  {
    key: "prompt",
    header: "Prompt",
    pinned: true,
    sortValue: (p) => p.name,
    cell: (p) => (
      <>
        <div className="font-medium">{p.name}</div>
        <div className="mono text-xs text-muted">{p.key}</div>
      </>
    ),
  },
  {
    key: "active",
    header: "Active",
    cell: (p) => (
      <div className="flex items-center gap-1.5">
        {p.active_version ? <Chip tone="ok">v{p.active_version}</Chip> : <Chip tone="warn">none</Chip>}
        {p.has_draft && <Chip tone="accent">draft</Chip>}
      </div>
    ),
  },
  { key: "versions", header: "Versions", numeric: true, sortValue: (p) => p.published_count, cell: (p) => <span className="text-ink-2">{p.published_count}</span> },
  {
    key: "output",
    header: "Output",
    cell: (p) => (p.structured ? <Chip tone="info">JSON</Chip> : <span className="text-xs text-muted">text</span>),
  },
  { key: "updated", header: "Updated", numeric: true, sortValue: (p) => p.updated_at, firstSort: "desc", cell: (p) => <span className="text-muted">{ago(p.updated_at)}</span> },
];

/** A prompt something runs on stays: the API refuses to delete it (409). */
const deletable = (p: PromptSummary) => !p.used_by.length;

/** The row's own Delete, shown while the row is hovered or focused (`.row-reveal`); none for
 *  a prompt something runs on. */
function deleteColumn(onDelete: (prompt: PromptSummary) => void): DataTableColumn<PromptSummary> {
  return {
    key: "action",
    header: <span className="sr-only">Actions</span>,
    className: "col-action",
    // Its button's width, never resized: a fixed-layout table would otherwise share space out to it.
    width: 44,
    minWidth: 44,
    resizable: false,
    cell: (p) =>
      deletable(p) && (
        <Tooltip content="Delete">
          <IconButton size="xs" variant="ghost-danger" className="row-reveal" aria-label={`Delete ${p.name}`} onClick={() => onDelete(p)}>
            <TrashBin />
          </IconButton>
        </Tooltip>
      ),
  };
}

export function PromptsPage() {
  const prompts = usePrompts();
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The prompts the delete dialog asks about; kept while it closes, so its text doesn't change.
  const [doomed, setDoomed] = useState<{ open: boolean; prompts: readonly PromptSummary[] }>({ open: false, prompts: [] });
  // A role without prompts.edit sees the list without its new, delete and ticks.
  const canEdit = useCan("prompts.edit");
  const columns = useMemo(
    () => (canEdit ? [...COLUMNS, deleteColumn((p) => setDoomed({ open: true, prompts: [p] }))] : COLUMNS),
    [canEdit],
  );
  const list = useLocalTable(prompts.data, columns, "prompts");
  const ticks: Ticks<PromptSummary> = canEdit ? { selectedKeys: selected, onSelectionChange: setSelected, canSelect: deletable } : {};
  const navigate = useNavigate();
  const [creating, setCreating] = useCreating();
  return (
    <>
      <PageHeader
        title="Prompts"
        description="Versioned instructions. Drafts autosave, published versions are immutable and fingerprinted, and every call records the exact version it used."
        actions={
          canEdit && (
            <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
              <Plus /> New prompt
            </Button>
          )
        }
      />
      <Panel footer={<TablePager label="Prompts pages" pager={list.pager} total={list.total} />}>
        <DataTable
          aria-label="Prompts"
          {...list.table}
          rowKey={(p) => p.key}
          loading={prompts.isPending}
          rowLabel={(p) => p.name}
          onRowAction={(p) => navigate(`/prompts/${p.key}`)}
          {...ticks}
          empty={
            <Empty icon={<FileText />} title="No prompts yet" action={
                canEdit && (
                  <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
                    Create prompt
                  </Button>
                )
              }>
              Add one here, or drop a Markdown file in backend/prompts and seed it: uv run tasks.py seed.
            </Empty>
          }
        />
      </Panel>
      <SelectionBar
        count={selected.size}
        noun="prompt"
        onClear={() => setSelected(new Set())}
        actions={[
          {
            label: "Delete",
            icon: <TrashBin />,
            destructive: true,
            onClick: () => setDoomed({ open: true, prompts: (prompts.data ?? []).filter((p) => selected.has(p.key)) }),
          },
        ]}
      />
      <DeletePromptsDialog
        prompts={doomed.prompts}
        open={doomed.open}
        onOpenChange={(open) => setDoomed((was) => ({ ...was, open }))}
        onDeleted={(deleted) => setSelected((ticked) => new Set([...ticked].filter((key) => !deleted.includes(key))))}
      />
      <CreatePromptDialog open={creating && canEdit} onOpenChange={setCreating} />
    </>
  );
}

function CreatePromptDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const create = useCreatePrompt();
  const navigate = useNavigate();
  const [form, setForm] = useState({ key: "", name: "", description: "", system: "", user_template: "{{input}}" });
  const set = (field: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [field]: e.target.value }));
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="New prompt"
        description="Starts as a draft. Publish it to make it callable."
        width="36rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button size="sm"
              variant="primary"
              loading={create.isPending}
              onClick={() =>
                create.mutate(form, {
                  onSuccess: (prompt) => {
                    onOpenChange(false);
                    navigate(`/prompts/${prompt.key}`);
                  },
                })
              }
            >
              Create draft
            </Button>
          </>
        }
      >
        <div className="grid grid-cols-2 gap-x-3 gap-y-4 items-start">
          <Input
            label="Name"
            value={form.name}
            onChange={(e) => {
              const name = e.target.value;
              setForm((f) => ({
                ...f,
                name,
                key: f.key && f.key !== slug(f.name) ? f.key : slug(name),
              }));
            }}
            placeholder="Classify ticket"
          />
          <Input label="Key" description="Used in code and URLs" className="mono" value={form.key} onChange={set("key")} placeholder="classify-ticket" />
          <div className="col-span-2">
            <Input label="Description" value={form.description} onChange={set("description")} />
          </div>
          <div className="col-span-2">
            <Textarea label="System" rows={4} className="mono text-xs" value={form.system} onChange={set("system")} />
          </div>
          <div className="col-span-2">
            <Textarea label="User template" description="Use {{variable}} placeholders." rows={3} className="mono text-xs" value={form.user_template} onChange={set("user_template")} />
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

function slug(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/^[^a-z]+/, "")
    .slice(0, 60);
}
