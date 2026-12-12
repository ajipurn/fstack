import { FileText, Plus } from "@gravity-ui/icons";
import { Button } from "pui/button";
import { Dialog, DialogContent } from "pui/dialog";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { Input } from "pui/input";
import { Textarea } from "pui/textarea";
import { useState } from "react";
import { useNavigate } from "react-router";
import { useCreating } from "../../lib/creating";
import { ago } from "../../lib/format";
import { useCreatePrompt, usePrompts } from "../../lib/hooks";
import type { PromptSummary } from "../../lib/types";
import { Chip, Empty, PageHeader, Panel, TablePager, useLocalTable } from "../../ui";

const COLUMNS: DataTableColumn<PromptSummary>[] = [
  {
    key: "prompt",
    header: "Prompt",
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

export function PromptsPage() {
  const prompts = usePrompts();
  const list = useLocalTable(prompts.data, COLUMNS, "prompts");
  const navigate = useNavigate();
  const [creating, setCreating] = useCreating();
  return (
    <>
      <PageHeader
        title="Prompts"
        description="Versioned instructions. Drafts autosave, published versions are immutable and fingerprinted, and every call records the exact version it used."
        actions={
          <Button size="sm" variant="primary" onClick={() => setCreating(true)}>
            <Plus /> New prompt
          </Button>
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
          empty={
            <Empty icon={<FileText />} title="No prompts yet" action={
                <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>
                  Create prompt
                </Button>
              }>
              Add one here, or drop a Markdown file in backend/prompts and seed it: uv run tasks.py seed.
            </Empty>
          }
        />
      </Panel>
      <CreatePromptDialog open={creating} onOpenChange={setCreating} />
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
