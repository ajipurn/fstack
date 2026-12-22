import { Button } from "@/components/pui/button/button";
import { ConfirmDialog } from "@/components/pui/dialog/dialog";
import { Input } from "@/components/pui/input/input";
import { Select } from "@/components/pui/select/select";
import { useEffect, useRef, useState } from "react";
import { useBlocker } from "react-router";
import { errorMessage } from "../../lib/api";
import { bytes, clock } from "../../lib/format";
import { notify } from "../../lib/notify";
import { AudioPlayer, Chip, Dot, Morph, Panel, Spinner } from "../../ui";
import { ArrowRotateLeft, Microphone, Pause, Play, Square } from "../../ui/icons";
import { useUploadRecording } from "./hooks";
import type { MicrophoneState } from "./useMicrophone";

type Take = NonNullable<MicrophoneState["take"]>;

function Preview({ take }: { take: Take }) {
  return (
    <div className="space-y-3">
      <AudioPlayer src={take.url} duration={take.seconds} peaks={take.peaks.length ? take.peaks : undefined} label="recording preview" />
      <p className="text-xs text-muted">
        {clock(take.seconds)} · {bytes(take.file.size)} · {take.file.type.split("/")[1].toUpperCase()}
      </p>
    </div>
  );
}

function Live({ mic }: { mic: MicrophoneState }) {
  const [frame, setFrame] = useState<ReturnType<typeof mic.snapshot>>(null);
  const paused = mic.state === "paused";
  useEffect(() => {
    const tick = () => setFrame(mic.snapshot());
    tick();
    if (mic.state !== "recording") return;
    const timer = window.setInterval(tick, window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 500 : 100);
    return () => window.clearInterval(timer);
  }, [mic]);
  const seconds = frame?.seconds ?? 0;
  const bars = frame?.peaks ?? [];
  const tone = paused ? "warn" : "danger";
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span role="status">
          <Chip tone={tone}>
            <Dot tone={tone} pulse={!paused} />
            {paused ? "Paused" : "Recording"}
          </Chip>
        </span>
        <div className="flex min-w-0 max-w-full items-center gap-1.5 text-xs text-muted">
          <Microphone className="shrink-0" />
          {frame?.selectable && mic.devices.length > 1 ? (
            <Select
              size="sm"
              label="Microphone"
              hideLabel
              variant="quiet"
              rootClassName="min-w-0 max-w-60"
              value={mic.device}
              disabled={mic.switching}
              placeholder={frame.label}
              onValueChange={(id) => void mic.switchDevice(id)}
              options={mic.devices.map((d, i) => ({ value: d.deviceId, label: d.label || `Microphone ${i + 1}` }))}
            />
          ) : (
            <span className="truncate">{frame?.label}</span>
          )}
        </div>
      </div>
      <div className="text-center text-[length:calc(2.5rem*var(--pui-scale))] font-medium leading-tight tracking-tight tabular-nums">
        <Morph>{clock(seconds).padStart(5, "0")}</Morph>
      </div>
      {frame?.selectable && (
        <div className="rounded-(--panel-r) bg-surface-2 p-4">
          <svg aria-hidden="true" viewBox="0 0 600 96" preserveAspectRatio="none" className="block h-24 w-full text-accent">
            <path d="M2 48H599" stroke="var(--line-2)" strokeWidth="2" strokeDasharray="1 4" strokeLinecap="round" />
            <path
              stroke="currentColor"
              strokeWidth="2.8"
              strokeLinecap="round"
              d={bars
                .map((level, i) => {
                  const h = Math.max(0.5, level * 45);
                  return `M${602 - (bars.length - i) * 5} ${48 - h}v${h * 2}`;
                })
                .join(" ")}
            />
          </svg>
          <div aria-hidden="true" className="mt-2 flex justify-between text-2xs tabular-nums text-muted">
            {[6, 4, 2, 0].map((offset) => (
              <span key={offset}>{seconds >= offset ? clock(seconds - offset) : "·"}</span>
            ))}
          </div>
        </div>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <Button size="sm" variant="secondary" onClick={mic.togglePause}>
          {paused ? (
            <>
              <Play /> Resume
            </>
          ) : (
            <>
              <Pause /> Pause
            </>
          )}
        </Button>
        <Button size="sm" onClick={mic.stop}>
          <Square /> Stop & preview
        </Button>
      </div>
    </div>
  );
}

export function RecorderPane({ mic, onSaved }: { mic: MicrophoneState; onSaved: (id: string) => void }) {
  const upload = useUploadRecording();
  const [confirm, setConfirm] = useState({ open: false, again: false });
  const [name, setName] = useState<string | null>(null);
  const allowNavigation = useRef(false);
  const blocker = useBlocker(() => !allowNavigation.current);
  useEffect(() => {
    if (blocker.state === "blocked" && upload.isPending) {
      blocker.reset();
      notify.info("Wait for the recording to finish saving.");
    }
  }, [blocker, upload.isPending]);
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);
  const take = mic.state === "preview" ? mic.take : null;
  const title = name ?? take?.file.name.replace(/\.[^.]+$/, "") ?? "";
  const save = () => {
    if (!take || !title.trim() || upload.isPending) return;
    const suffix = take.file.name.slice(take.file.name.lastIndexOf("."));
    const filename = title.trim().toLowerCase().endsWith(suffix) ? title.trim() : title.trim() + suffix;
    upload.mutate(new File([take.file], filename, { type: take.file.type }), {
      onSuccess: (recording) => {
        allowNavigation.current = true;
        notify.success(`Added ${recording.name}`);
        mic.discard();
        onSaved(recording.id);
      },
    });
  };
  const starting = mic.state === "starting";
  const leaving = blocker.state === "blocked" && !upload.isPending;
  const again = confirm.again && !leaving;
  return (
    <Panel
      className="recording-pane recorder-pane"
      title={take ? "Recording preview" : "New recording"}
      actions={
        <Button
          size="xs"
          variant="ghost"
          disabled={upload.isPending}
          onClick={() => (starting && !mic.take ? mic.discard() : setConfirm({ open: true, again: false }))}
        >
          {starting && !mic.take ? "Cancel" : "Discard"}
        </Button>
      }
      bodyClassName="space-y-4 p-5"
    >
      {starting || mic.state === "stopping" ? (
        <div className="flex items-center justify-center gap-2 py-12 text-muted" role="status">
          <Spinner /> {starting ? "Waiting for microphone access…" : "Preparing preview…"}
        </div>
      ) : take ? (
        <div className="space-y-5">
          <Input
            label="Recording name"
            size="sm"
            maxLength={250}
            value={title}
            disabled={upload.isPending}
            onChange={(e) => setName(e.target.value)}
          />
          <Preview take={take} />
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
            <span className="text-xs text-muted">Only on this device until saved.</span>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="secondary" disabled={upload.isPending} onClick={() => setConfirm({ open: true, again: true })}>
                <ArrowRotateLeft /> Record again
              </Button>
              <Button size="sm" loading={upload.isPending} disabled={!title.trim()} onClick={save}>
                Save recording
              </Button>
            </div>
          </div>
          {upload.isError && (
            <p role="alert" className="text-xs text-danger-ink">
              {errorMessage(upload.error)} Your preview is still available.
            </p>
          )}
        </div>
      ) : (
        <Live mic={mic} />
      )}
      {mic.problem && (
        <p role="alert" className="text-sm text-danger-ink">
          {mic.problem}
        </p>
      )}
      <ConfirmDialog
        size="sm"
        tone="danger"
        open={confirm.open || leaving}
        title={again ? "Record again?" : "Discard recording?"}
        description={
          again
            ? "Starting a new recording will replace this take."
            : "This recording hasn’t been saved. Discarding it removes the audio from this device."
        }
        confirmLabel={again ? "Record again" : "Discard"}
        onOpenChange={(open) => {
          if (!open) {
            setConfirm({ open: false, again: confirm.again });
            if (!allowNavigation.current && blocker.state === "blocked") blocker.reset();
          }
        }}
        onConfirm={() => {
          if (upload.isPending) return;
          if (again) {
            upload.reset();
            void mic.start();
          } else {
            mic.discard();
            if (blocker.state === "blocked") {
              allowNavigation.current = true;
              blocker.proceed();
            }
          }
        }}
      />
    </Panel>
  );
}
