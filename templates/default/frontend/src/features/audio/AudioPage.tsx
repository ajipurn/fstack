import { ArrowUpFromLine, Microphone, Square, TrashBin } from "../../ui/icons";
import { useEffect, useMemo, useState } from "react";
import { Button, IconButton } from "pui/button";
import { FileButton, FileDropzone } from "pui/file-dropzone";
import { SegmentedControl } from "pui/segmented-control";
import { DataTable, type DataTableColumn } from "pui/sortable-data-table";
import { Tooltip } from "pui/tooltip";
import { useSearchParams } from "react-router";
import { ago, clock, count } from "../../lib/format";
import { notify } from "../../lib/notify";
import { Chip, Empty, Morph, PageHeader, Panel, SelectionBar, Spinner, TablePager, useColumnWidths, usePager } from "../../ui";
import { AUDIO_TYPES, EMPTY_SPEECH, SOURCE, type SpeechForm, type TranscribeForm } from "./audio";
import { DeleteRecordingsDialog } from "./DeleteRecordingsDialog";
import { useRecordings, useSpeak, useUploadRecording } from "./hooks";
import { RecordingDrawer } from "./RecordingDrawer";
import { SpeechTab } from "./SpeechTab";
import type { Recording } from "./types";
import { useMicrophone } from "./useMicrophone";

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

const COLUMNS: DataTableColumn<Recording>[] = [
  {
    key: "name",
    header: "Name",
    rowHeader: true,
    className: "max-w-[28rem]",
    cell: (r) => <div className="truncate font-medium">{r.name}</div>,
  },
  { key: "source", header: "Source", cell: (r) => <Chip tone={r.source === "speech" ? "accent" : "neutral"}>{SOURCE[r.source]}</Chip> },
  { key: "duration", header: "Length", numeric: true, cell: (r) => clock(r.duration_s) },
  { key: "transcripts", header: "Transcripts", numeric: true, cell: (r) => count(r.transcripts) },
  {
    key: "age",
    header: "Added",
    numeric: true,
    className: "whitespace-nowrap",
    cell: (r) => <span className="text-muted">{ago(r.created_at)}</span>,
  },
];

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
  const tab: Tab = params.get("tab") === "speech" ? "speech" : "recordings";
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
  const mic = useMicrophone((file) => addFiles([file]));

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
          <SegmentedControl
            label="Audio"
            size="sm"
            options={TABS}
            value={tab}
            onValueChange={(next) => setParams(next === "recordings" ? {} : { tab: next }, { replace: true })}
          />
          <div className="flex flex-wrap items-center gap-2">
            {uploading > 0 && (
              <span className="flex items-center gap-1.5 text-xs text-muted">
                <Spinner /> Uploading <Morph>{uploading}</Morph>
              </span>
            )}
            {mic.state === "recording" ? (
              <Button size="sm" variant="secondary" onClick={mic.stop}>
                <Square /> Stop <Elapsed since={mic.since} />
              </Button>
            ) : (
              tab === "recordings" && (
                <Button size="sm" variant="secondary" loading={mic.state === "starting"} onClick={() => void mic.start()}>
                  <Microphone /> Record
                </Button>
              )
            )}
            {tab === "recordings" && (
              <FileButton accept={AUDIO_TYPES.join(",")} multiple onFiles={addFiles} size="sm" variant="primary">
                <ArrowUpFromLine /> Upload
              </FileButton>
            )}
          </div>
        </div>
        <div className="min-w-0">
          {tab === "recordings" ? (
            <RecordingsTab problem={mic.problem} onFiles={addFiles} onOpen={(id) => setParams({ recording: id }, { replace: true })} />
          ) : (
            <SpeechTab form={saved.speech} onForm={(patch) => setSaved((s) => ({ ...s, speech: { ...s.speech, ...patch } }))} speak={speak} />
          )}
        </div>
      </div>
      <RecordingDrawer
        id={open}
        onClose={() => setParams(tab === "speech" ? { tab } : {}, { replace: true })}
        form={saved.transcribe}
        onForm={(patch) => setSaved((s) => ({ ...s, transcribe: { ...s.transcribe, ...patch } }))}
      />
    </>
  );
}

function RecordingsTab({ problem, onFiles, onOpen }: { problem: string | null; onFiles: (files: File[]) => void; onOpen: (id: string) => void }) {
  const pager = usePager("recordings");
  const widths = useColumnWidths("recordings");
  const recordings = useRecordings({ limit: pager.pageSize, offset: pager.offset });
  const rows = recordings.data?.items;
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  // The recordings the delete dialog asks about; kept while it closes, so its text doesn't change.
  const [doomed, setDoomed] = useState<{ open: boolean; recordings: readonly Pick<Recording, "id" | "name">[] }>({ open: false, recordings: [] });
  const columns = useMemo(() => [...COLUMNS, deleteColumn((r) => setDoomed({ open: true, recordings: [r] }))], []);
  // Ticks outlive paging: one on another page has no name here, and the dialog says "this recording".
  const ticked = () => [...selected].map((id) => rows?.find((r) => r.id === id) ?? { id, name: "" });
  return (
    <FileDropzone accept={AUDIO_TYPES.join(",")} onFiles={onFiles} label="Drop audio or video to upload">
      <div className="space-y-3">
        {problem && (
          <p role="alert" className="text-sm text-danger-ink">
            {problem}
          </p>
        )}
        <Panel footer={<TablePager label="Recordings pages" pager={pager} total={recordings.data?.total} />}>
          <DataTable
            {...widths}
            aria-label="Recordings"
            columns={columns}
            rows={rows}
            loading={recordings.isPending}
            rowLabel={(r) => r.name}
            onRowAction={(r) => onOpen(r.id)}
            selectedKeys={selected}
            onSelectionChange={setSelected}
            empty={
              <Empty icon={<Microphone />} title="No recordings yet">
                Drop audio or video here, upload a file, or record from the microphone. Speech made in the Speech tab lands here too.
              </Empty>
            }
          />
        </Panel>
      </div>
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
        onDeleted={(ids) => setSelected((was) => new Set([...was].filter((id) => !ids.includes(id))))}
      />
    </FileDropzone>
  );
}

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  return <Morph className="tabular-nums">{clock((now - since) / 1000)}</Morph>;
}
