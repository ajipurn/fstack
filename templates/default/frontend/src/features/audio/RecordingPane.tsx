import { ArrowDownToLine, ArrowRotateRight, TrashBin } from "../../ui/icons";
import { Button, buttonClass } from "@/components/pui/button/button";
import { Input } from "@/components/pui/input/input";
import { Progress } from "@/components/pui/progress/progress";
import { Select } from "@/components/pui/select/select";
import { Fragment, useMemo, useRef, useState, type RefObject } from "react";
import { Link } from "react-router";
import { useCan } from "../../app/session";
import { ago, bytes, clock, dateTime, usd } from "../../lib/format";
import { useHealth, useProviders } from "../../lib/hooks";
import { AudioPlayer, Card, Chip, CopyButton, DetailSkeleton, Dot, Empty, ModelPicker, Panel, SectionHeader, Skeleton, useCue, type PlayerHandle } from "../../ui";
import { capable, isTranscribing, SOURCE, transcriptStatus, validLanguage, type TranscribeForm } from "./audio";
import { DeleteRecordingsDialog } from "./DeleteRecordingsDialog";
import {
  useRecording,
  useResumeTranscript,
  useTranscribe,
  useTranscript,
  useTranscripts,
  useWaveform,
} from "./hooks";
import type { Recording, Transcript, TranscriptSummary } from "./types";

/** The recording open beside Audio's list: what it is, its player, its transcripts (the word
 *  playing lit, a word clicked plays from there) and a new transcription. */
export function RecordingPane({
  id,
  form,
  onForm,
  onDeleted,
}: {
  id: string;
  form: TranscribeForm;
  onForm: (patch: Partial<TranscribeForm>) => void;
  onDeleted: () => void;
}) {
  const recording = useRecording(id);
  const waveform = useWaveform(id);
  const [deleting, setDeleting] = useState(false);
  const player = useRef<PlayerHandle>(null);
  // Deleting and transcribing need audio.edit; without it the recording is to play and read.
  const canEdit = useCan("audio.edit");
  const r = recording.data;

  if (!r) {
    return (
      <Panel className="recording-pane" bodyClassName="p-4">
        {recording.isError ? <Empty title="Recording not found">It may have been deleted.</Empty> : <DetailSkeleton rows={4} />}
      </Panel>
    );
  }
  return (
    <Panel className="recording-pane" bodyClassName="space-y-6 p-4">
      <header className="flex items-start gap-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-base font-medium">{r.name}</h2>
          <p className="text-xs text-muted">
            {SOURCE[r.source]} · {clock(r.duration_s)} · {bytes(r.bytes)} · {dateTime(r.created_at)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <a href={`${r.url}?download=true`} download className={buttonClass({ size: "sm", variant: "ghost" })}>
            <ArrowDownToLine /> Download
          </a>
          {canEdit && (
            <Button size="sm" variant="danger" onClick={() => setDeleting(true)}>
              <TrashBin /> Delete recording
            </Button>
          )}
        </div>
      </header>
      <AudioPlayer key={r.id} ref={player} src={r.url} duration={r.duration_s} peaks={waveform.data?.peaks ?? null} label={r.name} />
      <Transcripts recording={r} player={player} />
      {canEdit && <TranscribeSection key={`form-${r.id}`} recording={r} form={form} onForm={onForm} />}
      <DeleteRecordingsDialog recordings={[r]} open={deleting} onOpenChange={setDeleting} onDeleted={onDeleted} />
    </Panel>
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
      <div className="grid grid-cols-1 gap-x-3 gap-y-4 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_7rem] items-start">
        <Select
          label="Provider"
          value={provider?.id ?? ""}
          onValueChange={(next) => onForm({ provider: next, model: "" })}
          options={able.map((p) => ({ value: p.id, label: p.name }))}
        />
        <ModelPicker
          label="Model"
          description={provider && !listed.length ? "None listed: type a model or deployment name." : undefined}
          models={listed}
          value={model}
          disabled={!provider}
          onValueChange={(next) => provider && onForm({ provider: provider.id, model: next })}
        />
        <Input
          label="Language"
          value={form.language}
          placeholder="Auto"
          error={badLanguage ? "A code: en, pt-BR" : undefined}
          onChange={(e) => onForm({ language: e.target.value })}
        />
      </div>
      <div className="mt-3 flex flex-wrap items-center justify-end gap-2">
        {worker && !worker.online && (
          <span className="mr-auto text-xs text-muted">The worker is offline: transcriptions wait in the queue until it starts.</span>
        )}
        <Button
          size="sm"
          variant="primary"
          disabled={!provider || !model.trim() || badLanguage}
          loading={transcribe.isPending}
          onClick={() =>
            provider && transcribe.mutate({ provider_id: provider.id, model: model.trim(), ...(language ? { language } : {}) })
          }
        >
          Transcribe
        </Button>
      </div>
    </section>
  );
}

function Transcripts({ recording, player }: { recording: Recording; player: RefObject<PlayerHandle | null> }) {
  const transcripts = useTranscripts(recording.id);
  return (
    <section>
      <SectionHeader title="Transcripts" meta={transcripts.data?.length ? String(transcripts.data.length) : undefined} />
      {transcripts.isPending ? (
        <Skeleton lines={3} />
      ) : !transcripts.data?.length ? (
        <p className="text-sm text-muted">None yet. Pick a model below: the background worker transcribes the recording.</p>
      ) : (
        <div className="space-y-3">
          {transcripts.data.map((t) => (
            <TranscriptCard key={t.id} summary={t} src={recording.url} player={player} />
          ))}
        </div>
      )}
    </section>
  );
}

function TranscriptCard({ summary, src, player }: { summary: TranscriptSummary; src: string; player: RefObject<PlayerHandle | null> }) {
  const completed = summary.status === "completed";
  const detail = useTranscript(completed ? summary.id : "");
  const resume = useResumeTranscript(summary.id);
  const canEdit = useCan("audio.edit");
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
        <Progress value={progress?.total ? progress.done : null} max={progress?.total || 1} label={progress?.message || "Starting"} showValue />
      )}
      {summary.status === "failed" && (
        <div className="flex items-start gap-3">
          <p className="min-w-0 flex-1 text-xs text-danger-ink">{summary.error ?? "It stopped before it finished."}</p>
          {summary.resumable && canEdit && (
            <Button size="xs" variant="secondary" loading={resume.isPending} onClick={() => resume.mutate()}>
              <ArrowRotateRight /> Resume
            </Button>
          )}
        </div>
      )}
      {completed && (t ? <TranscriptText transcript={t} src={src} player={player} /> : <Skeleton lines={2} />)}
    </Card>
  );
}

function cost(t: Transcript): string {
  if (!t.usage?.calls) return "";
  return t.usage.cost_usd === null ? "unpriced" : usd(t.usage.cost_usd, { precise: true });
}

/** The words lit as they play (`useCue` on the recording's own player); a click plays from one. */
function TranscriptText({ transcript, src, player }: { transcript: Transcript; src: string; player: RefObject<PlayerHandle | null> }) {
  const starts = useMemo(() => transcript.words.map((word) => word.start), [transcript.words]);
  const current = useCue(src, starts);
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
            <span
              data-start={word.start}
              title={clock(word.start)}
              className={`cursor-pointer rounded-sm transition-colors hover:bg-accent-soft ${i === current ? "bg-accent-soft text-ink" : ""}`}
            >
              {word.text}
            </span>
          </Fragment>
        ))}
      </p>
      <p className="text-2xs text-faint">Click a word to play from there.</p>
    </div>
  );
}
