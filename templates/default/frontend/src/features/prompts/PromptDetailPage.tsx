import { Comments, TrashBin } from "../../ui/icons";
import { Breadcrumb } from "@/components/pui/breadcrumb/breadcrumb";
import { Button, ButtonLink } from "@/components/pui/button/button";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import { PromptStudio, type PromptRunHandler } from "@/components/pui/blocks/prompt-studio/prompt-studio";
import { Fragment, useMemo, useState } from "react";
import { Link, useNavigate, useParams } from "react-router";
import {
  useActivate,
  useDiscardDraft,
  usePrompt,
  useProviders,
  usePublish,
  useRun,
  useStartDraft,
} from "../../lib/hooks";
import { useCan } from "../../app/session";
import { keys, queryClient } from "../../lib/query";
import type { PromptDetail, PromptUser, PromptVersion } from "../../lib/types";
import { CatalogModelPicker, Chip, Empty, PageSkeleton } from "../../ui";
import { openVersion, runInput, runStats, studioVersions } from "./studio";
import { DeletePromptsDialog } from "./DeletePromptsDialog";
import { useDraft } from "./useDraft";

export function PromptDetailPage() {
  const { key = "" } = useParams();
  const prompt = usePrompt(key);
  if (prompt.isPending) return <PageSkeleton />;
  if (!prompt.data) return <p className="text-sm text-muted">Prompt not found.</p>;
  // One prompt per mount: a draft's autosave never carries over into another prompt.
  return <Prompt key={prompt.data.key} prompt={prompt.data} />;
}

function Prompt({ prompt: p }: { prompt: PromptDetail }) {
  const [picked, setPicked] = useState<string>();
  const [deleting, setDeleting] = useState(false);
  const navigate = useNavigate();
  const open = openVersion(p, picked);
  const canEdit = useCan("prompts.edit");
  const canPlay = useCan("playground.use");

  return (
    <>
      {/* The studio's card names the prompt; the page names it once more only for screen readers. */}
      <h1 className="sr-only">{p.name}</h1>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <Breadcrumb items={[{ label: "Prompts", href: "/prompts" }, { label: p.key }]} />
          {p.description && <p className="mt-1 max-w-[62ch] text-xs text-muted">{p.description}</p>}
        </div>
        <div className="flex items-center gap-2">
          {p.structured && <Chip tone="info">JSON output</Chip>}
          {/* A prompt something runs on can't be deleted (the API refuses): it says what runs on it. */}
          {p.used_by.length ? (
            <UsedBy users={p.used_by} />
          ) : (
            canEdit && (
              <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
                <TrashBin /> Delete prompt
              </Button>
            )
          )}
          {canPlay && (
            <ButtonLink size="sm" href={`/playground?prompt=${encodeURIComponent(p.key)}`} variant="secondary">
              <Comments /> Open in Playground
            </ButtonLink>
          )}
        </div>
      </div>
      {open ? (
        <Studio prompt={p} open={open} onOpen={setPicked} />
      ) : (
        <Empty title="No versions">
          This prompt has no draft and nothing published. Delete it, or add backend/prompts/{p.key}.md and run make seed.
        </Empty>
      )}
      <DeletePromptsDialog prompts={[p]} open={deleting} onOpenChange={setDeleting} onDeleted={() => navigate("/prompts")} />
    </>
  );
}

/** What runs on the prompt, each a link to its page. */
function UsedBy({ users }: { users: PromptUser[] }) {
  return (
    <p className="text-xs text-muted">
      Used by{" "}
      {users.map((user, at) => (
        <Fragment key={user.href}>
          {at > 0 && ", "}
          <Link to={user.href} className="text-ink underline decoration-line-3 underline-offset-2">
            {user.label}
          </Link>
        </Fragment>
      ))}
    </p>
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
  // Without prompts.edit the studio reads (no drafts, publishing or promoting); without
  // prompts.run it can't test. pui's studio always draws Run: it answers why not.
  const canEdit = useCan("prompts.edit");
  const canRun = useCan("prompts.run");
  const draft = p.versions.find((v) => v.status === "draft");
  const autosave = useDraft(p.key, draft);
  const versions = useMemo(() => studioVersions(p.versions), [p.versions]);

  const enabled = useMemo(() => (providers.data ?? []).filter((x) => x.enabled), [providers.data]);
  const provider = enabled.find((x) => x.id === target.provider) ?? enabled[0];
  // The model last picked on this provider, else its first: the studio opens ready to run, as pui's does.
  const model = (provider && provider.id === target.provider && target.model) || provider?.models[0] || "";
  const choose = (patch: Partial<Target>) => {
    const next = { ...target, ...patch };
    setTarget(next);
    try {
      localStorage.setItem(TARGET_KEY, JSON.stringify(next));
    } catch {
      // blocked storage: the choice lasts for this visit
    }
  };

  const onRun: PromptRunHandler = async (request, signal) => {
    if (!canRun) throw new Error("Your role can’t run prompts.");
    if (!provider) throw new Error("Add a provider in Configure → Providers to run this prompt.");
    if (!model) throw new Error(`Pick a model from ${provider.name} to run with.`);
    // A draft runs as saved, so what was just typed is saved first.
    if (request.versionId === draft?.id) await autosave.flush();
    signal.throwIfAborted();
    signal.addEventListener("abort", run.stop);
    try {
      const result = await run.mutateAsync(runInput(p.key, request, provider.id, model, target.effort));
      return { text: result.text, stats: runStats(result) };
    } finally {
      signal.removeEventListener("abort", run.stop);
      void queryClient.invalidateQueries({ queryKey: keys.prompt(p.key), exact: true }); // call counts
    }
  };

  return (
    <>
      <PromptStudio
        className="prompt-studio"
        name={p.name}
        versions={versions}
        productionId={p.active_version_id}
        versionId={open.id}
        onVersionIdChange={onOpen}
        saveState={autosave.state}
        idleOutput="hidden"
        modelPicker={
          !canRun ? undefined : providers.data && !enabled.length ? (
            <ButtonLink size="sm" variant="secondary" href="/configure/providers">
              Add a provider to run
            </ButtonLink>
          ) : (
            <CatalogModelPicker
              pill
              size="sm"
              providers={enabled}
              value={{ provider: provider?.id ?? "", model }}
              onValueChange={choose}
              effort={target.effort}
              onEffortChange={(effort) => choose({ effort })}
            />
          )
        }
        onRun={onRun}
        onTemplateChange={canEdit ? autosave.change : undefined}
        onStartDraft={canEdit ? (fromVersionId) => startDraft.mutate(fromVersionId) : undefined}
        onPublish={
          canEdit && draft
            ? async (_draft, { message, activate: activateNow }) => {
                const revision = (await autosave.flush()) ?? draft.revision;
                await publish.mutateAsync({ revision, note: message, activate: activateNow });
              }
            : undefined
        }
        // A draft that is the prompt's only version stays: the prompt would have nothing left. Delete it instead.
        onDiscardDraft={canEdit && p.versions.length > 1 ? () => new Promise<void>((resolve) => setDiscarding(() => resolve)) : undefined}
        onPromote={canEdit ? (versionId) => activate.mutate(versionId) : undefined}
      />
      {/* A draft that didn't save says why ("Not saved" shows in the studio's header). */}
      <p role="status" className="mt-2 text-xs text-danger-ink">
        {open.status === "draft" ? autosave.error : ""}
      </p>
      <ConfirmDialog
        size="sm"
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

/** The provider, model and reasoning effort test runs use, remembered in this browser. */
type Target = { provider: string; model: string; effort: Effort | null };
const EFFORTS: readonly string[] = ["low", "medium", "high"];
const TARGET_KEY = "fstack-starter:prompt-test";

function readTarget(): Target {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TARGET_KEY) ?? "null");
    if (saved && typeof saved === "object" && "provider" in saved && "model" in saved) {
      const { provider, model } = saved;
      const effort = "effort" in saved && EFFORTS.includes(saved.effort as string) ? (saved.effort as Effort) : null;
      if (typeof provider === "string" && typeof model === "string") return { provider, model, effort };
    }
  } catch {
    // blocked storage or a broken entry: start empty
  }
  return { provider: "", model: "", effort: null };
}
