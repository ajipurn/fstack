import { ArrowDownToLine, ArrowRotateRight, TrashBin } from "@gravity-ui/icons";
import { Fragment, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { ago, bytes, clock, dateTime, usd } from "../../lib/format";
import {
  useDeleteRecording,
  useHealth,
  useProviders,
  useRecording,
  useResumeTranscript,
  useTranscribe,
  useTranscript,
  useTranscripts,
  useWaveform,
} from "../../lib/hooks";
import type { Recording, Transcript, TranscriptSummary } from "../../lib/types";
import {
  AudioPlayer,
  Button,
  buttonClass,
  Card,
  Chip,
  ConfirmDialog,
  CopyButton,
  Dot,
  Drawer,
  Empty,
  Field,
  Input,
  ModelPicker,
  Progress,
  SectionHeader,
  Select,
  Skeleton,
  type PlayerHandle,
} from "../../ui";
import { capable, isTranscribing, SOURCE, transcriptStatus, validLanguage, type TranscribeForm } from "./audio";

/** A recording: its player, a form to transcribe it, its transcripts, download and delete. */
export function RecordingDrawer({
  id,
  onClose,
  form,
  onForm,
}: {
  id: string;
  onClose: () => void;
  form: TranscribeForm;
  onForm: (patch: Partial<TranscribeForm>) => void;
}) {
  // The last recording shown stays in the drawer while it closes.
  const [last, setLast] = useState(id);
  if (id && id !== last) setLast(id);
  const shown = id || last;
  const recording = useRecording(shown);
  const waveform = useWaveform(shown);
  const remove = useDeleteRecording();
  const [deleting, setDeleting] = useState(false);
  const player = useRef<PlayerHandle>(null);
  const r = recording.data;

  return (
    <Drawer
      open={!!id}
      onOpenChange={(open) => !open && onClose()}
      title={r?.name ?? "Recording"}
      description={r ? `${SOURCE[r.source]} · ${clock(r.duration_s)} · ${bytes(r.bytes)} · ${dateTime(r.created_at)}` : undefined}
      actions={
        r && (
          <>
            <a href={`${r.url}?download=true`} download className={buttonClass({ size: "sm", variant: "ghost" })}>
              <ArrowDownToLine /> Download
            </a>
            <Button size="sm" variant="ghost" onPress={() => setDeleting(true)}>
              <TrashBin /> Delete
            </Button>
          </>
        )
      }
      width="40rem"
    >
      {!r ? (
        recording.isError ? (
          <Empty title="Recording not found">It may have been deleted.</Empty>
        ) : (
          <Skeleton className="h-40" />
        )
      ) : (
        <div className="space-y-6">
          <AudioPlayer key={r.id} ref={player} src={r.url} duration={r.duration_s} peaks={waveform.data?.peaks ?? null} label={r.name} />
          <TranscribeSection key={`form-${r.id}`} recording={r} form={form} onForm={onForm} />
          <Transcripts recordingId={r.id} player={player} />
        </div>
      )}
      {r && (
        <ConfirmDialog
          open={deleting}
          onOpenChange={setDeleting}
          title={`Delete ${r.name}?`}
          description="Its audio and transcripts go, and transcriptions still queued or running are cancelled. Their calls stay in Usage."
          confirmLabel="Delete recording"
          destructive
          pending={remove.isPending}
          onConfirm={() =>
            remove.mutate(r.id, {
              onSuccess: () => {
                setDeleting(false);
                onClose();
              },
            })
          }
        />
      )}
    </Drawer>
  );
}

function TranscribeSection({ recording, form, onForm }: { recording: Recording; form: TranscribeForm; onForm: (patch: Partial<TranscribeForm>) => void }) {
  const providers = useProviders();
  const transcribe = useTranscribe(recording.id);
  const worker = useHealth().data?.worker;
  const able = capable(providers.data, "transcribe");
  const provider = able.find((p) => p.id === form.provider) ?? able[0];
  const model = provider && provider.id === form.provider ? form.model : "";
  const language = form.language.trim();
  const badLanguage = language !== "" && !validLanguage(language);
  const listed = provider?.media_models.transcribe ?? [];

  if (providers.isSuccess && !able.length) {
    return (
      <section>
        <SectionHeader title="Transcribe" />
        <p className="text-sm text-muted">
          No provider can transcribe audio yet: add an OpenAI or Gemini provider in{" "}
          <Link to="/configure/providers" className="text-ink underline decoration-line-3 underline-offset-2">
            Configure → Providers
          </Link>
          .
        </p>
      </section>
    );
  }

  return (
    <section>
      <SectionHeader title="Transcribe" />
      <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem]">
        <Field label="Provider">
          <Select
            value={provider?.id ?? ""}
            onChange={(next) => onForm({ provider: next, model: "" })}
            options={able.map((p) => ({ value: p.id, label: p.name }))}
          />
        </Field>
        <Field label="Model" hint={provider && !listed.length ? "None listed: type a model or deployment name." : undefined}>
          <ModelPicker models={listed} value={model} disabled={!provider} onChange={(next) => provider && onForm({ provider: provider.id, model: next })} />
        </Field>
        <Field label="Language" error={badLanguage ? "A code: en, pt-BR" : undefined}>
          <Input value={form.language} placeholder="Auto" invalid={badLanguage} onChange={(e) => onForm({ language: e.target.value })} />
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {worker && !worker.online && (
          <span className="mr-auto text-xs text-muted">The worker is offline: transcriptions wait in the queue until it starts.</span>
        )}
        <Button
          size="sm"
          variant="primary"
          isDisabled={!provider || !model.trim() || badLanguage}
          pending={transcribe.isPending}
          onPress={() =>
            provider && transcribe.mutate({ provider_id: provider.id, model: model.trim(), ...(language ? { language } : {}) })
          }
        >
          Transcribe
        </Button>
      </div>
    </section>
  );
}

function Transcripts({ recordingId, player }: { recordingId: string; player: RefObject<PlayerHandle | null> }) {
  const transcripts = useTranscripts(recordingId);
  return (
    <section>
      <SectionHeader title="Transcripts" meta={transcripts.data?.length ? String(transcripts.data.length) : undefined} />
      {transcripts.isPending ? (
        <Skeleton className="h-24" />
      ) : !transcripts.data?.length ? (
        <p className="text-sm text-muted">None yet. Pick a model above: the background worker transcribes the recording.</p>
      ) : (
        <div className="space-y-3">
          {transcripts.data.map((t) => (
            <TranscriptCard key={t.id} summary={t} player={player} />
          ))}
        </div>
      )}
    </section>
  );
}

function TranscriptCard({ summary, player }: { summary: TranscriptSummary; player: RefObject<PlayerHandle | null> }) {
  const completed = summary.status === "completed";
  const detail = useTranscript(completed ? summary.id : "");
  const resume = useResumeTranscript(summary.id);
  const { label, tone } = transcriptStatus(summary.status, summary.job_status);
  const progress = summary.progress;
  // A detail cached while it was queued is shown only once it has caught up.
  const t = detail.data?.status === "completed" ? detail.data : undefined;
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Chip tone={tone}>
          {isTranscribing(summary.status) && <Dot tone={tone} pulse />}
          {label}
        </Chip>
        <span className="mono text-xs text-ink-2">{summary.model}</span>
        <span className="text-xs text-muted">
          {summary.provider_name}
          {summary.language && ` · ${summary.language}`} · {ago(summary.created_at)}
        </span>
        {t && (
          <span className="ml-auto flex items-center gap-2">
            <span className="text-xs text-muted">{cost(t)}</span>
            {t.text && <CopyButton size="xs" text={t.text} tooltip="Copy text" />}
          </span>
        )}
      </div>
      {summary.status === "queued" && <p className="text-xs text-muted">Waiting for the worker.</p>}
      {summary.status === "running" && (
        <Progress value={progress?.total ? progress.done : null} max={progress?.total || 1} label={progress?.message || "Starting"} />
      )}
      {summary.status === "failed" && (
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 text-xs text-danger-ink">{summary.error ?? "It stopped before it finished."}</p>
          {summary.resumable && (
            <Button size="xs" pending={resume.isPending} onPress={() => resume.mutate()}>
              <ArrowRotateRight /> Resume
            </Button>
          )}
        </div>
      )}
      {completed && (t ? <TranscriptText transcript={t} player={player} /> : <Skeleton className="h-16" />)}
    </Card>
  );
}

function cost(t: Transcript): string {
  if (!t.usage?.calls) return "";
  return t.usage.cost_usd === null ? "unpriced" : usd(t.usage.cost_usd, { precise: true });
}

/** The text; with word times, each word plays the recording from where it is said. */
function TranscriptText({ transcript, player }: { transcript: Transcript; player: RefObject<PlayerHandle | null> }) {
  if (!transcript.text?.trim()) return <p className="text-sm text-muted">No speech was heard.</p>;
  if (!transcript.words.length) return <p className="whitespace-pre-wrap text-sm">{transcript.text}</p>;
  return (
    <div className="space-y-1.5">
      <p
        className="text-sm leading-relaxed"
        onClick={(event) => {
          const at = (event.target as HTMLElement).closest<HTMLElement>("[data-start]")?.dataset.start;
          if (at !== undefined) player.current?.seek(Number(at));
        }}
      >
        {transcript.words.map((word, i) => (
          <Fragment key={i}>
            {i > 0 && " "}
            <span data-start={word.start} title={clock(word.start)} className="cursor-pointer rounded-sm transition-colors hover:bg-accent-soft">
              {word.text}
            </span>
          </Fragment>
        ))}
      </p>
      <p className="text-2xs text-faint">Click a word to play from there.</p>
    </div>
  );
}
