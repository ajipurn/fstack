import { ArrowRotateLeft, Microphone, PersonSpeaker, Square } from "@gravity-ui/icons";
import { Button, ButtonLink } from "pui/button";
import { Input } from "pui/input";
import { Select } from "pui/select";
import { Textarea } from "pui/textarea";
import { errorMessage } from "../../lib/api";
import { clock, count, ms, usd } from "../../lib/format";
import { useProviders } from "../../lib/hooks";
import { play } from "../../lib/sound";
import { AudioPlayer, Empty, Kbd, ModelPicker, Morph, Panel, Skeleton } from "../../ui";
import { capable, MAX_SPEECH, voicesFor, type SpeechForm } from "./audio";
import { useSpeak, useWaveform } from "./hooks";
import type { SpeechResult } from "./types";

const OTHER = "__other";

export function SpeechTab({
  form,
  onForm,
  speak,
}: {
  form: SpeechForm;
  onForm: (patch: Partial<SpeechForm>) => void;
  speak: ReturnType<typeof useSpeak>;
}) {
  const providers = useProviders();
  const able = capable(providers.data, "speech");
  const provider = able.find((p) => p.id === form.provider) ?? able[0];
  const model = provider && provider.id === form.provider ? form.model : "";
  const voices = voicesFor(provider?.kind);
  const typing = form.otherVoice || !voices.length;
  const voice = typing ? form.voice.trim() : voices.includes(form.voice) ? form.voice : voices[0];
  const listed = provider?.media_models.speech ?? [];
  const ready = !!provider && model.trim() !== "" && !!voice && form.text.trim() !== "";

  function submit() {
    if (!ready || speak.isPending) return;
    const instructions = form.instructions.trim();
    speak.mutate(
      { provider_id: provider.id, model: model.trim(), voice, text: form.text, ...(instructions ? { instructions } : {}) },
      {
        onSuccess: () => play("success"),
        onError: (error) => {
          if (!(error instanceof DOMException)) play("error");
        },
      },
    );
  }

  if (providers.isPending) return <Skeleton className="h-96" />;
  if (!able.length) {
    return (
      <Panel>
        <Empty
          icon={<Microphone />}
          title="No provider can speak text"
          action={
            <ButtonLink href="/configure/providers" variant="secondary">
              Add a provider
            </ButtonLink>
          }
        >
          Speech takes an OpenAI or Gemini provider (or an endpoint that speaks OpenAI's audio API).
        </Empty>
      </Panel>
    );
  }

  return (
    <div className="grid grid-cols-1 items-start gap-3 lg:grid-cols-[22rem_minmax(0,1fr)]">
      <Panel title="Voice" bodyClassName="space-y-4 p-4">
        <Select
          label="Provider"
          value={provider?.id ?? ""}
          onValueChange={(next) => onForm({ provider: next, model: "", voice: "", otherVoice: false })}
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
        {voices.length > 0 && (
          <Select
            label="Voice"
            value={typing ? OTHER : voice}
            onValueChange={(next) => onForm(next === OTHER ? { otherVoice: true, voice: "" } : { otherVoice: false, voice: next })}
            options={[...voices.map((v) => ({ value: v, label: v })), { value: OTHER, label: "Another voice…" }]}
          />
        )}
        {typing && (
          <Input
            label={voices.length ? "Voice name" : "Voice"}
            description="As the model knows it."
            value={form.voice}
            placeholder="alloy"
            onChange={(e) => onForm({ voice: e.target.value })}
          />
        )}
        <Textarea
          label="Instructions"
          description="How to say it: tone, pace, accent. Models that take none ignore them."
          rows={3}
          placeholder="Warm and unhurried."
          value={form.instructions}
          onChange={(e) => onForm({ instructions: e.target.value })}
        />
      </Panel>

      <div className="min-w-0 space-y-3">
        <Panel title="Text" bodyClassName="space-y-3 p-4">
          <Textarea
            label="Text to speak"
            hideLabel
            rows={8}
            maxLength={MAX_SPEECH}
            placeholder="What should be said?"
            value={form.text}
            onChange={(e) => onForm({ text: e.target.value })}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                submit();
              }
              if (e.key === "Escape" && speak.isPending) speak.stop();
            }}
          />
          <div className="flex items-center gap-2">
            <span className="mr-auto text-xs tabular-nums text-muted">
              <Morph>{`${count(form.text.length)} / ${count(MAX_SPEECH)}`}</Morph>
            </span>
            {speak.isPending ? (
              <Button size="sm" variant="secondary" onClick={() => speak.stop()}>
                <Square /> Stop <Kbd>Esc</Kbd>
              </Button>
            ) : (
              <Button size="sm" variant="primary" disabled={!ready} onClick={submit}>
                <PersonSpeaker /> Speak <Kbd>⌘↵</Kbd>
              </Button>
            )}
          </div>
          {speak.stopped && !speak.isPending && <p className="text-xs text-muted">Stopped. A request already sent still finishes and shows up in Usage.</p>}
          {speak.isError && !speak.stopped && !speak.isPending && (
            <div className="flex items-start justify-between gap-3 text-xs text-danger-ink">
              <span>{errorMessage(speak.error)}</span>
              <Button size="xs" variant="secondary" disabled={!ready} onClick={submit}>
                <ArrowRotateLeft /> Retry
              </Button>
            </div>
          )}
        </Panel>
        {speak.isPending ? <Skeleton className="h-28" /> : speak.data && <SpeechMade result={speak.data} />}
      </div>
    </div>
  );
}

function SpeechMade({ result }: { result: SpeechResult }) {
  const recording = result.recording;
  const waveform = useWaveform(recording.id);
  return (
    <Panel
      title="Speech"
      actions={
        <ButtonLink href={`/audio?${new URLSearchParams({ recording: recording.id })}`} size="sm" variant="ghost">
          Open in Recordings
        </ButtonLink>
      }
      bodyClassName="space-y-3 p-4"
    >
      <AudioPlayer key={recording.id} src={recording.url} duration={recording.duration_s} peaks={waveform.data?.peaks ?? null} label={recording.name} />
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted tabular-nums">
        <span className="mono">{result.model}</span>
        <span>{clock(recording.duration_s)}</span>
        <span>{ms(result.latency_ms)}</span>
        <span>{result.cost_usd === null ? "unpriced" : usd(result.cost_usd, { precise: true })}</span>
      </div>
    </Panel>
  );
}
