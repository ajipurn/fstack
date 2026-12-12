import { ArrowLeft, Comments, TrashBin } from "@gravity-ui/icons";
import { Button, ButtonLink } from "pui/button";
import { ConfirmDialog } from "pui/dialog";
import { PromptStudio, type PromptRunHandler } from "pui/prompt-studio";
import { Select } from "pui/select";
import { useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import { dateTime } from "../../lib/format";
import {
  useActivate,
  useDeletePrompt,
  useDiscardDraft,
  usePrompt,
  useProviders,
  usePublish,
  useRun,
  useStartDraft,
} from "../../lib/hooks";
import { keys, queryClient } from "../../lib/query";
import type { PromptDetail, PromptVersion } from "../../lib/types";
import { Chip, Empty, ModelPicker, PageHeader, Skeleton } from "../../ui";
import { openVersion, runInput, runStats, studioVersions } from "./studio";
import { useDraft } from "./useDraft";

export function PromptDetailPage() {
  const { key = "" } = useParams();
  const prompt = usePrompt(key);
  if (prompt.isPending) return <Skeleton className="h-96" />;
  if (!prompt.data) return <p className="text-sm text-muted">Prompt not found.</p>;
  // One prompt per mount: a draft's autosave never carries over into another prompt.
  return <Prompt key={prompt.data.key} prompt={prompt.data} />;
}

function Prompt({ prompt: p }: { prompt: PromptDetail }) {
  const [picked, setPicked] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const remove = useDeletePrompt(p.key);
  const navigate = useNavigate();
  const open = openVersion(p, picked);

  return (
    <>
      <Link to="/prompts" className="mb-3 inline-flex items-center gap-1.5 text-xs text-muted transition-colors hover:text-ink [&_svg]:size-3.5">
        <ArrowLeft /> Prompts
      </Link>
      <PageHeader
        title={p.name}
        description={p.description || undefined}
        eyebrow={<span className="mono">{p.key}</span>}
        actions={
          <div className="flex items-center gap-2">
            {p.structured && <Chip tone="info">JSON output</Chip>}
            <Button size="sm" variant="ghost" onClick={() => setDeleting(true)}>
              <TrashBin /> Delete
            </Button>
            <ButtonLink size="sm" href={`/playground?prompt=${encodeURIComponent(p.key)}`} variant="secondary">
              <Comments /> Open in Playground
            </ButtonLink>
          </div>
        }
      />
      {open ? (
        <Studio prompt={p} open={open} onOpen={setPicked} />
      ) : (
        <Empty title="No versions">
          This prompt has no draft and nothing published. Delete it, or add backend/prompts/{p.key}.md and run make seed.
        </Empty>
      )}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={`Delete ${p.name}?`}
        description={`Removes “${p.key}” and all ${p.versions.length} of its versions. Usage history keeps the prompt key. If backend/prompts/${p.key}.md still exists, make seed brings it back.`}
        confirmLabel="Delete prompt"
        tone="danger"
        onConfirm={() => remove.mutateAsync().then(() => navigate("/prompts"))}
      />
    </>
  );
}

/** Edit, test and ship the prompt in pui's Prompt studio, on the template's versions and runs. */
function Studio({ prompt: p, open, onOpen }: { prompt: PromptDetail; open: PromptVersion; onOpen: (versionId: string) => void }) {
  const [target, setTarget] = useState(readTarget);
  // The studio awaits a discard. Cancel leaves its promise pending, so it never announces a discard.
  const [discarding, setDiscarding] = useState<(() => void) | null>(null);
  const providers = useProviders();
  const startDraft = useStartDraft(p.key);
  const publish = usePublish(p.key);
  const discard = useDiscardDraft(p.key);
  const activate = useActivate(p.key);
  const run = useRun();
  const draft = p.versions.find((v) => v.status === "draft");
  const autosave = useDraft(p.key, draft);
  const versions = useMemo(() => studioVersions(p.versions), [p.versions]);

  const enabled = (providers.data ?? []).filter((x) => x.enabled);
  const provider = enabled.find((x) => x.id === target.provider) ?? enabled[0];
  const model = provider && provider.id === target.provider ? target.model : "";
  const choose = (next: Target) => {
    setTarget(next);
    try {
      localStorage.setItem(TARGET_KEY, JSON.stringify(next));
    } catch {
      // blocked storage: the choice lasts for this visit
    }
  };

  const onRun: PromptRunHandler = async (request, signal) => {
    if (!provider) throw new Error("Add a provider in Configure → Providers to run this prompt.");
    if (!model) throw new Error(`Pick a model from ${provider.name} to run with.`);
    // A draft runs as saved, so what was just typed is saved first.
    if (request.versionId === draft?.id) await autosave.flush();
    signal.throwIfAborted();
    signal.addEventListener("abort", run.stop);
    try {
      const result = await run.mutateAsync(runInput(p.key, request, provider.id, model));
      return { text: result.text, stats: runStats(result) };
    } finally {
      signal.removeEventListener("abort", run.stop);
      void queryClient.invalidateQueries({ queryKey: keys.prompt(p.key), exact: true }); // call counts
    }
  };

  return (
    <>
      <VersionFacts version={open} error={open.status === "draft" ? autosave.error : ""} />
      <PromptStudio
        className="prompt-studio"
        name={p.name}
        versions={versions}
        productionId={p.active_version_id}
        versionId={open.id}
        onVersionIdChange={onOpen}
        saveState={autosave.state}
        modelPicker={
          providers.data && !enabled.length ? (
            <ButtonLink size="sm" variant="secondary" href="/configure/providers">
              Add a provider to run
            </ButtonLink>
          ) : (
            <div className="flex items-center gap-2">
              <Select
                size="sm"
                label="Provider"
                hideLabel
                rootClassName="w-36"
                placeholder="Provider"
                disabled={!enabled.length}
                value={provider?.id ?? ""}
                onValueChange={(id) => choose({ provider: id, model: "" })}
                options={enabled.map((x) => ({ value: x.id, label: x.name }))}
              />
              <div className="w-56">
                <ModelPicker
                  size="sm"
                  label="Model"
                  hideLabel
                  models={provider?.models ?? []}
                  value={model}
                  disabled={!provider}
                  onValueChange={(next) => provider && choose({ provider: provider.id, model: next })}
                />
              </div>
            </div>
          )
        }
        onRun={onRun}
        onTemplateChange={autosave.change}
        onStartDraft={(fromVersionId) => startDraft.mutate(fromVersionId)}
        onPublish={
          draft &&
          (async (_draft, { message, activate: activateNow }) => {
            const revision = (await autosave.flush()) ?? draft.revision;
            await publish.mutateAsync({ revision, note: message, activate: activateNow });
          })
        }
        // A draft that is the prompt's only version stays: the prompt would have nothing left. Delete it instead.
        onDiscardDraft={p.versions.length > 1 ? () => new Promise<void>((resolve) => setDiscarding(() => resolve)) : undefined}
        onPromote={(versionId) => activate.mutate(versionId)}
      />
      <ConfirmDialog
        open={!!discarding}
        onOpenChange={(next) => !next && setDiscarding(null)}
        title={draft ? `Discard draft v${draft.version}?` : "Discard this draft?"}
        description="The draft is deleted. Published versions are untouched."
        confirmLabel="Discard draft"
        tone="danger"
        onConfirm={() =>
          discard.mutateAsync().then(() => {
            autosave.forget();
            discarding?.();
          })
        }
      />
    </>
  );
}

/** What the studio doesn't show about the open version: when it was published, its digest, its
 * calls, and why the draft didn't save. */
function VersionFacts({ version: v, error }: { version: PromptVersion; error: string }) {
  const facts =
    v.status === "draft"
      ? [`Draft v${v.version} saves as you type`]
      : [`v${v.version} published ${dateTime(v.published_at)}`, `sha256 ${v.digest.slice(0, 12)}`];
  return (
    <p className="mb-3 flex flex-wrap gap-x-2 text-xs text-muted">
      <span>{[...facts, `${v.call_count} calls`].join(" · ")}</span>
      <span role="status" className="text-danger-ink">
        {error}
      </span>
    </p>
  );
}

/** The provider and model test runs use, remembered in this browser. */
type Target = { provider: string; model: string };
const TARGET_KEY = "fstack-starter:prompt-test";

function readTarget(): Target {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TARGET_KEY) ?? "null");
    if (saved && typeof saved === "object" && "provider" in saved && "model" in saved) {
      const { provider, model } = saved;
      if (typeof provider === "string" && typeof model === "string") return { provider, model };
    }
  } catch {
    // blocked storage or a broken entry: start empty
  }
  return { provider: "", model: "" };
}
