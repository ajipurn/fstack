import { ArrowLeft, Paperclip, PencilToSquare, Persons, Play, TrashBin, Xmark } from "@gravity-ui/icons";
import { useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { errorMessage } from "../../lib/api";
import { ago } from "../../lib/format";
import {
  useAgent,
  useAgentRuns,
  useAgentTools,
  useAttach,
  useDeleteAgent,
  useHealth,
  useProviders,
  useSaveAgent,
  useStartAgentRun,
} from "../../lib/hooks";
import type { Agent, AgentRunSummary, StoredFile } from "../../lib/types";
import {
  Button,
  buttonClass,
  Chip,
  CodeBlock,
  ConfirmDialog,
  Dot,
  Dropzone,
  Empty,
  FileButton,
  Kbd,
  Morph,
  PageHeader,
  Panel,
  PlainButton,
  SaveBar,
  SectionHeader,
  Skeleton,
  Table,
  Tabs,
  Textarea,
  type TableColumn,
} from "../../ui";
import { AgentFields } from "./AgentFields";
import { formOf, formProblems, sameForm, settingsOf, type AgentForm } from "./form";
import { RunStatusChip } from "./RunStatusChip";

const IMAGES = ["image/png", "image/jpeg", "image/gif", "image/webp"];
const MAX_IMAGES = 8;

type Tab = "runs" | "settings";
/** Unsaved settings, and the revision they started from (a save sends it: 409 if it moved on). */
type Edit = { revision: number; form: AgentForm };

const RUN_COLUMNS: TableColumn<AgentRunSummary>[] = [
  { id: "status", header: "Status", className: "w-0 whitespace-nowrap", cell: (run) => <RunStatusChip status={run.status} /> },
  {
    id: "input",
    header: "Input",
    rowHeader: true,
    className: "max-w-[36rem]",
    cell: (run) => (
      <div className="min-w-0">
        <div className="truncate">{run.input.trim() || <span className="text-muted">Images only</span>}</div>
        {run.status === "waiting" && run.awaiting ? (
          <div className="truncate text-xs text-warn-ink">{run.awaiting}</div>
        ) : run.error ? (
          <div className="truncate text-xs text-danger-ink">{run.error}</div>
        ) : null}
      </div>
    ),
  },
  { id: "turns", header: "Turns", numeric: true, cell: (run) => <Morph>{run.turns}</Morph> },
  {
    id: "age",
    header: "Started",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (run) => <span className="text-muted">{ago(run.created_at)}</span>,
  },
];

export function AgentDetailPage() {
  const { agentId = "" } = useParams();
  return <AgentView key={agentId} agentId={agentId} />;
}

function AgentView({ agentId }: { agentId: string }) {
  const agent = useAgent(agentId);
  const providers = useProviders();
  const remove = useDeleteAgent(agentId);
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const [deleting, setDeleting] = useState(false);
  // Here rather than in the Settings tab, so unsaved settings survive a look at the runs.
  const [edit, setEdit] = useState<Edit | null>(null);
  const tab: Tab = params.get("tab") === "settings" ? "settings" : "runs";

  if (agent.isPending) return <Skeleton className="h-96" />;
  if (!agent.data) {
    return (
      <Empty
        icon={<Persons />}
        title="Agent not found"
        action={
          <Link to="/agents" className={buttonClass({})}>
            All agents
          </Link>
        }
      >
        It may have been deleted. Its runs are kept.
      </Empty>
    );
  }
  const a = agent.data;
  const provider = providers.data?.find((p) => p.id === a.provider_id);
  const dirty = edit !== null && !sameForm(edit.form, formOf(a));

  return (
    <>
      <Link to="/agents" className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-ink [&_svg]:size-3.5">
        <ArrowLeft /> Agents
      </Link>
      <PageHeader
        title={a.name}
        description={a.description || undefined}
        eyebrow={
          <>
            {provider && `${provider.name} · `}
            <span className="mono">{a.model}</span>
          </>
        }
        actions={
          <>
            <Button variant="ghost" onPress={() => setDeleting(true)}>
              <TrashBin /> Delete
            </Button>
            <Link to={`/prompts/${encodeURIComponent(a.prompt_key)}`} className={buttonClass({})}>
              <PencilToSquare /> Edit instructions
            </Link>
          </>
        }
      />
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${a.name}?`}
        description={`Its runs are kept, and their calls stay in Usage. Its instructions stay in Prompts as ${a.prompt_key}.`}
        confirmLabel="Delete agent"
        destructive
        pending={remove.isPending}
        onConfirm={() => remove.mutate(undefined, { onSuccess: () => navigate("/agents") })}
      />
      <Tabs
        aria-label="Agent"
        value={tab}
        onChange={(next) => setParams(next === "runs" ? {} : { tab: next }, { replace: true })}
        tabs={[
          { value: "runs", label: "Runs" },
          {
            value: "settings",
            label: (
              <>
                Settings
                {dirty && <Dot tone="warn" />}
              </>
            ),
          },
        ]}
      >
        {tab === "runs" ? <RunsTab agent={a} /> : <SettingsTab agent={a} edit={edit} onEdit={setEdit} />}
      </Tabs>
    </>
  );
}

function RunsTab({ agent }: { agent: Agent }) {
  const runs = useAgentRuns(agent.id);
  const navigate = useNavigate();
  return (
    <>
      <RunComposer agent={agent} />
      <section className="mt-6">
        <SectionHeader title="Runs" meta={runs.data && runs.data.length >= 50 ? "The latest 50" : undefined} />
        <Panel>
          <Table
            aria-label="Runs"
            columns={RUN_COLUMNS}
            rows={runs.data}
            loading={runs.isPending}
            rowLabel={(run) => run.input.slice(0, 80) || "Images only"}
            onRowAction={(run) => navigate(`/agents/${agent.id}/runs/${run.id}`)}
            empty={<Empty title="No runs yet">Write an input above, with images if it needs them; ⌘↵ starts a run.</Empty>}
          />
        </Panel>
      </section>
    </>
  );
}

/** An input and its images (drop, paste or pick them, as in the Playground); a run starts on them. */
function RunComposer({ agent }: { agent: Agent }) {
  const providers = useProviders();
  const worker = useHealth().data?.worker;
  const start = useStartAgentRun(agent.id);
  const attach = useAttach();
  const navigate = useNavigate();
  const [input, setInput] = useState("");
  const [files, setFiles] = useState<StoredFile[]>([]);
  const [uploading, setUploading] = useState(0);

  const provider = providers.data?.find((p) => p.id === agent.provider_id);
  const blocked = !agent.prompt ? (
    <>
      Its instructions have no active version:{" "}
      <Link to={`/prompts/${encodeURIComponent(agent.prompt_key)}`} className="underline">
        publish one in Prompts
      </Link>
      .
    </>
  ) : providers.isSuccess && !provider ? (
    "Its provider was removed: pick another in Settings."
  ) : provider && !provider.enabled ? (
    `${provider.name} is disabled: turn it on in Configure → Providers, or pick another provider in Settings.`
  ) : null;
  const room = MAX_IMAGES - files.length - uploading;
  const ready = !blocked && (input.trim() !== "" || files.length > 0) && uploading === 0;

  // One upload per file: a mutation's own callbacks would only fire for the last of them.
  function addFiles(list: File[]) {
    for (const file of list.slice(0, Math.max(0, room))) {
      setUploading((n) => n + 1);
      void attach
        .mutateAsync(file)
        .then((stored) => setFiles((f) => [...f, stored]), () => undefined)
        .finally(() => setUploading((n) => n - 1));
    }
  }

  function submit() {
    if (!ready || start.isPending) return;
    start.mutate(
      { input, attachments: files.map((f) => f.id) },
      { onSuccess: (run) => navigate(`/agents/${agent.id}/runs/${run.id}`) },
    );
  }

  return (
    <Panel title="New run">
      <Dropzone accept={IMAGES} onFiles={addFiles} label="Drop images to attach" className="space-y-2 p-3">
        {(files.length > 0 || uploading > 0) && (
          <div className="flex flex-wrap gap-2">
            {files.map((file) => (
              <span key={file.id} className="relative">
                <img src={file.url} alt={file.filename} className="size-14 rounded-md object-cover ring-1 ring-line" />
                <PlainButton
                  aria-label={`Remove ${file.filename}`}
                  className="absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full bg-surface text-muted ring-1 ring-line [&_svg]:size-3"
                  onPress={() => setFiles((f) => f.filter((x) => x.id !== file.id))}
                >
                  <Xmark />
                </PlainButton>
              </span>
            ))}
            {Array.from({ length: uploading }, (_, i) => (
              <Skeleton key={i} className="size-14" />
            ))}
          </div>
        )}
        {attach.isError && <div className="text-xs text-danger-ink">{errorMessage(attach.error)}</div>}
        <Textarea
          aria-label="Input"
          rows={4}
          placeholder="What should the agent work on? Drop or paste images to attach them."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onPaste={(e) => {
            const pasted = Array.from(e.clipboardData.files).filter((f) => IMAGES.includes(f.type));
            if (pasted.length) {
              e.preventDefault();
              addFiles(pasted);
            }
          }}
          onKeyDown={(e) => {
            if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
              e.preventDefault();
              submit();
            }
          }}
        />
        {blocked && <p className="text-xs text-warn-ink">{blocked}</p>}
        <div className="flex flex-wrap items-center gap-2">
          <FileButton accept={IMAGES} multiple onFiles={addFiles} size="sm" variant="ghost" isDisabled={room <= 0} aria-label="Attach images">
            <Paperclip /> Attach
          </FileButton>
          <span className="mr-auto text-xs text-muted">
            {worker && !worker.online
              ? "The worker is offline: runs wait in the queue until it starts (uv run tasks.py worker)."
              : files.length > 0
                ? `${files.length} of ${MAX_IMAGES} images`
                : null}
          </span>
          <Button size="sm" variant="primary" isDisabled={!ready} pending={start.isPending} onPress={submit}>
            <Play /> Start run <Kbd>⌘↵</Kbd>
          </Button>
        </div>
      </Dropzone>
    </Panel>
  );
}

function SettingsTab({ agent, edit, onEdit }: { agent: Agent; edit: Edit | null; onEdit: (edit: Edit | null) => void }) {
  const providers = useProviders();
  const tools = useAgentTools();
  const save = useSaveAgent(agent.id);
  const saved = formOf(agent);
  const form = edit?.form ?? saved;
  const dirty = edit !== null && !sameForm(edit.form, saved);
  const { missing, fields } = formProblems(form);
  const problem = missing
    ? "Fill in the name, provider, model and max turns to save."
    : Object.keys(fields).length
      ? "Fix the fields marked above to save."
      : null;

  const change = (patch: Partial<AgentForm>) => onEdit({ revision: edit?.revision ?? agent.revision, form: { ...form, ...patch } });
  const onSave = () => {
    if (!edit || problem) return;
    save.mutate({ ...settingsOf(edit.form), revision: edit.revision }, { onSuccess: () => onEdit(null) });
  };
  const onDiscard = () => {
    onEdit(null);
    save.reset();
  };

  return (
    <>
      <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-2">
        <Panel title="Settings" bodyClassName="p-4">
          <AgentFields form={form} onChange={change} providers={providers.data ?? []} tools={tools.data} />
        </Panel>
        <div className="space-y-2">
          {agent.prompt ? (
            <CodeBlock title="Instructions" badge={<Chip outline>v{agent.prompt.version}</Chip>} text={agent.prompt.system} />
          ) : (
            <p className="text-xs text-warn-ink">Its instructions have no active version, so runs can't start.</p>
          )}
          <p className="text-xs text-muted">
            Each run uses the active version of <span className="mono">{agent.prompt_key}</span> when it starts.{" "}
            <Link to={`/prompts/${encodeURIComponent(agent.prompt_key)}`} className="text-ink-2 underline">
              Edit in Prompts
            </Link>
          </p>
        </div>
      </div>
      <SaveBar
        dirty={dirty}
        pending={save.isPending}
        error={save.isError ? errorMessage(save.error) : undefined}
        message={dirty && problem ? problem : undefined}
        onSave={onSave}
        onDiscard={onDiscard}
      />
    </>
  );
}
