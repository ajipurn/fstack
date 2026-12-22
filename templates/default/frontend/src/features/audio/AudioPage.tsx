import { ArrowUpFromLine, Microphone, TrashBin } from "../../ui/icons";
import { useEffect, useMemo, useState } from "react";
import { Button, IconButton } from "@/components/pui/button/button";
import { FileButton, FileDropzone } from "@/components/pui/file-dropzone/file-dropzone";
import { SegmentedControl } from "@/components/pui/segmented-control/segmented-control";
import { DataTable, type DataTableColumn } from "@/components/pui/sortable-data-table/sortable-data-table";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useSearchParams } from "react-router";
import { useCan } from "../../app/session";
import { ago, clock, count } from "../../lib/format";
import { notify } from "../../lib/notify";
import { Empty, Morph, PageHeader, Panel, SelectionBar, Spinner, TablePager, usePager, type Ticks } from "../../ui";
import { AUDIO_TYPES, EMPTY_SPEECH, SOURCE, type SpeechForm, type TranscribeForm } from "./audio";
import { DeleteRecordingsDialog } from "./DeleteRecordingsDialog";
import { useRecordings, useSpeak, useUploadRecording } from "./hooks";
import { RecordingPane } from "./RecordingPane";
import { SpeechTab } from "./SpeechTab";
import type { Recording } from "./types";
import { RecorderPane } from "./RecorderPane";
import { useMicrophone, type MicrophoneState } from "./useMicrophone";

type Tab = "recordings" | "speech";

const TABS = [
  { value: "recordings", label: "Recordings" },
  { value: "speech", label: "Speech" },
] as const satisfies readonly { value: Tab; label: string }[];

type Saved = { transcribe: TranscribeForm; speech: SpeechForm };

const SAVED_KEY = "audio.v1";
const EMPTY: Saved = { transcribe: { provider: "", model: "", language: "" }, speech: EMPTY_SPEECH };

function readSaved(): Saved {
  try {
    const value = JSON.parse(localStorage.getItem(SAVED_KEY) ?? "null");
    if (value && typeof value === "object") {
      return { transcribe: { ...EMPTY.transcribe, ...value.transcribe }, speech: { ...EMPTY.speech, ...value.speech } };
    }
  } catch {
    // private window or blocked storage: start empty
  }
  return EMPTY;
}

/** How many transcripts a recording has, in its row's second line. */
const transcriptCount = (n: number) => (n ? `${count(n)} transcript${n === 1 ? "" : "s"}` : "No transcript");

/** One column, as narrow as the list beside the open recording: its name, and under it where it
 *  came from, its length, its transcripts and its age. The open one's cell says `aria-current`
 *  (its row is lit, `styles/pui.css`). The list never scrolls sideways:
 *  one column, nothing to pin (`ui/pinnedColumns.test.ts`). */
function recordingColumn(open: string): DataTableColumn<Recording> {
  return {
    key: "name",
    header: "Recording",
    rowHeader: true,
    cell: (r) => (
      <div className="min-w-0" aria-current={r.id === open || undefined}>
        <div className="truncate font-medium">{r.name}</div>
        <div className="truncate text-xs text-muted">
          {SOURCE[r.source]} · {clock(r.duration_s)} · {transcriptCount(r.transcripts)} · {ago(r.created_at)}
        </div>
      </div>
    ),
  };
}

/** The row's own Delete, shown while the row is hovered or focused (`.row-reveal`). */
function deleteColumn(onDelete: (recording: Recording) => void): DataTableColumn<Recording> {
  return {
    key: "action",
    header: <span className="sr-only">Actions</span>,
    className: "col-action",
    // Its button's width, never resized: a fixed-layout table would otherwise share space out to it.
    width: 44,
    minWidth: 44,
    resizable: false,
    cell: (r) => (
      <Tooltip content="Delete">
        <IconButton size="xs" variant="ghost-danger" className="row-reveal" aria-label={`Delete ${r.name}`} onClick={() => onDelete(r)}>
          <TrashBin />
        </IconButton>
      </Tooltip>
    ),
  };
}

export function AudioPage() {
  const [params, setParams] = useSearchParams();
  // Uploading, recording, speaking and deleting need audio.edit: without it, the recordings
  // are to play and read.
  const canEdit = useCan("audio.edit");
  const tab: Tab = params.get("tab") === "speech" && canEdit ? "speech" : "recordings";
  const open = params.get("recording") ?? "";
  const upload = useUploadRecording();
  const speak = useSpeak();
  const [uploading, setUploading] = useState(0);
  const [saved, setSaved] = useState<Saved>(readSaved);

  // mutateAsync per file: a per-call onSuccess of `mutate` fires for the last call only.
  const addFiles = (list: File[]) => {
    for (const file of list) {
      setUploading((n) => n + 1);
      void upload
        .mutateAsync(file)
        .then((recording) => notify.success(`Added ${recording.name}`), () => undefined)
        .finally(() => setUploading((n) => n - 1));
    }
  };
  const mic = useMicrophone();

  useEffect(() => {
    try {
      localStorage.setItem(SAVED_KEY, JSON.stringify(saved));
    } catch {
      // not worth surfacing
    }
  }, [saved]);

  return (
    <>
      <PageHeader
        title="Audio"
        description="Upload or record audio to play and transcribe, or have a model speak text. The background worker makes transcripts; every request lands in Usage."
      />
      <div className="flex flex-col gap-4">
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {canEdit && (
            <SegmentedControl
              label="Audio"
              size="sm"
              options={TABS}
              value={tab}
              onValueChange={(next) => setParams(next === "recordings" ? {} : { tab: next }, { replace: true })}
            />
          )}
          <div className="flex flex-wrap items-center gap-2">
            {uploading > 0 && (
              <span className="flex items-center gap-1.5 text-xs text-muted">
                <Spinner /> Uploading <Morph>{uploading}</Morph>
              </span>
            )}
            {canEdit && tab === "recordings" && mic.state === "idle" && (
              <Button size="sm" variant="secondary" onClick={() => void mic.start()}>
                <Microphone /> Record
              </Button>
            )}
            {canEdit && tab === "recordings" && (
              <FileButton accept={AUDIO_TYPES.join(",")} multiple onFiles={addFiles} size="sm" variant="primary">
                <ArrowUpFromLine /> Upload
              </FileButton>
            )}
          </div>
        </div>
        <div className="min-w-0">
          {tab === "recordings" ? (
            <RecordingsTab
              canEdit={canEdit}
              open={open}
              onOpen={(id) => setParams(id ? { recording: id } : {}, { replace: true })}
              mic={mic}
              onFiles={addFiles}
              form={saved.transcribe}
              onForm={(patch) => setSaved((s) => ({ ...s, transcribe: { ...s.transcribe, ...patch } }))}
            />
          ) : (
            <SpeechTab form={saved.speech} onForm={(patch) => setSaved((s) => ({ ...s, speech: { ...s.speech, ...patch } }))} speak={speak} />
          )}
        </div>
      </div>
    </>
  );
}

/** The recordings, a page at a time, beside the open one (`?recording=`, else the page's first). */
function RecordingsTab({
  canEdit,
  open,
  onOpen,
  mic,
  onFiles,
  form,
  onForm,
}: {
  canEdit: boolean;
  open: string;
  onOpen: (id: string) => void;
  mic: MicrophoneState;
  onFiles: (files: File[]) => void;
  form: TranscribeForm;
  onForm: (patch: Partial<TranscribeForm>) => void;
}) {
  const pager = usePager("recordings");
  const recordings = useRecordings({ limit: pager.pageSize, offset: pager.offset });
  const rows = recordings.data?.items;
  const shown = mic.state === "idle" ? open || rows?.[0]?.id || "" : "";
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The recordings the delete dialog asks about; kept while it closes, so its text doesn't change.
  const [doomed, setDoomed] = useState<{ open: boolean; recordings: readonly Pick<Recording, "id" | "name">[] }>({ open: false, recordings: [] });
  const columns = useMemo(
    () => (canEdit ? [recordingColumn(shown), deleteColumn((r) => setDoomed({ open: true, recordings: [r] }))] : [recordingColumn(shown)]),
    [shown, canEdit],
  );
  const ticks: Ticks<Recording> = canEdit ? { selectedKeys: selected, onSelectionChange: setSelected } : {};
  // Ticks outlive paging: one on another page has no name here, and the dialog says "this recording".
  const ticked = () => [...selected].map((id) => rows?.find((r) => r.id === id) ?? { id, name: "" });
  const list = (
    <div className="space-y-3">
      {mic.state === "idle" && mic.problem && (
        <p role="alert" className="text-sm text-danger-ink">
          {mic.problem}
        </p>
      )}
      <div className="recordings">
        <Panel footer={<TablePager label="Recordings pages" pager={pager} total={recordings.data?.total} />}>
          <DataTable
            aria-label="Recordings"
            columns={columns}
            rows={rows}
            loading={recordings.isPending}
            rowLabel={(r) => r.name}
            onRowAction={(r) => onOpen(r.id)}
            {...ticks}
            empty={
              <Empty icon={<Microphone />} title="No recordings yet">
                {canEdit
                  ? "Drop audio or video here, upload a file, or record from the microphone. Speech made in the Speech tab lands here too."
                  : "Recordings uploaded, recorded or spoken here show up in this list."}
              </Empty>
            }
          />
        </Panel>
        {mic.state !== "idle" && (
          <RecorderPane
            mic={mic}
            onSaved={(id) => {
              pager.setPage(1);
              onOpen(id);
            }}
          />
        )}
        {shown && <RecordingPane key={shown} id={shown} form={form} onForm={onForm} onDeleted={() => onOpen("")} />}
      </div>
    </div>
  );
  if (!canEdit) return list;
  return (
    <FileDropzone accept={AUDIO_TYPES.join(",")} onFiles={onFiles} label="Drop audio or video to upload">
      {list}
      <SelectionBar
        count={selected.size}
        noun="recording"
        onClear={() => setSelected(new Set())}
        actions={[{ label: "Delete", icon: <TrashBin />, destructive: true, onClick: () => setDoomed({ open: true, recordings: ticked() }) }]}
      />
      <DeleteRecordingsDialog
        recordings={doomed.recordings}
        open={doomed.open}
        onOpenChange={(open) => setDoomed((d) => ({ ...d, open }))}
        onDeleted={(ids) => {
          setSelected((was) => new Set([...was].filter((id) => !ids.includes(id))));
          if (ids.includes(shown)) onOpen("");
        }}
      />
    </FileDropzone>
  );
}
