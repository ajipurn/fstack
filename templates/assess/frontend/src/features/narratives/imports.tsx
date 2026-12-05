import { CircleCheck, FileText, Play } from "@gravity-ui/icons";
import { useState, type ReactNode } from "react";
import { count } from "../../lib/format";
import { Button, Chip, Dialog, Field, Input, Select, Table, type TableColumn } from "../../ui";
import { useAddParticipant, useImportLibrary, useImportRatingLevels, useImportRatings, useImportRoster } from "./hooks";
import { Facts, FileButton, Problems, SampleButton } from "./parts";
import { LISTS } from "./status";
import type { LibraryReport, RatingsReport, RosterReport, Unmatched } from "./types";

type DialogProps = { open: boolean; onOpenChange: (open: boolean) => void; reviewer: string };

const size = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

/** The picked workbook, or the button to pick one. */
export function Picked({ file, onFile, disabled }: { file: File | null; onFile: (file: File) => void; disabled?: boolean }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-md border border-dashed border-line-2 px-3.5 py-3">
      <FileText className="size-4 shrink-0 text-muted" aria-hidden="true" />
      <span className="min-w-0 flex-1 truncate text-sm">
        {file ? (
          <>
            <span className="font-medium text-ink">{file.name}</span> <span className="text-xs text-muted">{size(file.size)}</span>
          </>
        ) : (
          <span className="text-muted">No workbook chosen (.xlsx, at most 5 MB)</span>
        )}
      </span>
      <FileButton size="sm" onFile={onFile} isDisabled={disabled}>
        {file ? "Choose another" : undefined}
      </FileButton>
    </div>
  );
}

function Shell({
  open,
  onOpenChange,
  title,
  description,
  sample,
  pending,
  footer,
  children,
}: Omit<DialogProps, "reviewer"> & {
  title: string;
  description: ReactNode;
  sample: "library" | "roster" | "ratings";
  pending: boolean;
  footer: ReactNode;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !pending && onOpenChange(next)}
      title={title}
      description={description}
      width="40rem"
      footer={
        <>
          <span className="mr-auto">
            <SampleButton kind={sample} />
          </span>
          {footer}
        </>
      }
    >
      <div className="space-y-4">{children}</div>
    </Dialog>
  );
}

// ── roster ──────────────────────────────────────────────────────────────────

export function RosterImportDialog({ open, onOpenChange, reviewer }: DialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const run = useImportRoster();
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setFile(null);
      run.reset();
    }
  };
  return (
    <Shell
      open={open}
      onOpenChange={close}
      pending={run.isPending}
      title="Import participants"
      sample="roster"
      description="A workbook with Ref, Email, Name and Level columns (sheet Participants, else the first). New refs are added and known ones updated; participants it doesn't list stay."
      footer={
        <>
          <Button onPress={() => close(false)}>{run.data ? "Done" : "Cancel"}</Button>
          {!run.data && (
            <Button variant="primary" isDisabled={!file} pending={run.isPending} onPress={() => file && run.mutate({ file, reviewer })}>
              Import
            </Button>
          )}
        </>
      }
    >
      <Picked
        file={file}
        disabled={run.isPending}
        onFile={(picked) => {
          setFile(picked);
          run.reset();
        }}
      />
      <Problems error={run.error} />
      {run.data && <RosterResult report={run.data} />}
    </Shell>
  );
}

export function RosterResult({ report }: { report: RosterReport }) {
  return (
    <section aria-label="Import report" className="space-y-3">
      <Done>
        {count(report.rows)} {report.rows === 1 ? "row" : "rows"} read from {report.source_file}.
      </Done>
      <Facts
        items={[
          ["Added", report.added.length ? `${count(report.added.length)}: ${report.added.join(", ")}` : "none"],
          ["Updated", report.updated.length ? `${count(report.updated.length)}: ${report.updated.join(", ")}` : "none"],
          ["Unchanged", count(report.unchanged)],
        ]}
      />
    </section>
  );
}

export function Done({ children, tone = "ok" }: { children: ReactNode; tone?: "ok" | "warn" }) {
  return (
    <p role="status" className={tone === "ok" ? "flex items-center gap-1.5 text-sm text-ok-ink" : "flex items-center gap-1.5 text-sm text-warn-ink"}>
      <CircleCheck className="size-3.5 shrink-0" aria-hidden="true" />
      {children}
    </p>
  );
}

// ── ratings ─────────────────────────────────────────────────────────────────

export function RatingsImportDialog({ open, onOpenChange, reviewer }: DialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const run = useImportRatings();
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setFile(null);
      run.reset();
    }
  };
  return (
    <Shell
      open={open}
      onOpenChange={close}
      pending={run.isPending}
      title="Import ratings"
      sample="ratings"
      description="One row per participant, found by Email (any case) or else Ref. A column headed by a competency code holds its rating (a rating level's score), one headed by a key action code its mark: +, / or -. Every rating and mark of a matched participant is replaced."
      footer={
        <>
          <Button onPress={() => close(false)}>{run.data ? "Done" : "Cancel"}</Button>
          {!run.data && (
            <Button variant="primary" isDisabled={!file} pending={run.isPending} onPress={() => file && run.mutate({ file, reviewer })}>
              Import
            </Button>
          )}
        </>
      }
    >
      <Picked
        file={file}
        disabled={run.isPending}
        onFile={(picked) => {
          setFile(picked);
          run.reset();
        }}
      />
      <Problems error={run.error} />
      {run.data && <RatingsResult report={run.data} />}
    </Shell>
  );
}

/** A row that matched nobody; an instrument results workbook's rows name their sheet too. */
type UnmatchedRow = Unmatched & { sheet?: string };

const UNMATCHED: TableColumn<UnmatchedRow>[] = [
  { id: "row", header: "Row", numeric: true, className: "w-16", cell: (row) => row.row },
  { id: "email", header: "Email", cell: (row) => row.email ?? <span className="text-faint">—</span> },
  { id: "ref", header: "Ref", cell: (row) => row.ref ?? <span className="text-faint">—</span> },
];
const SHEET: TableColumn<UnmatchedRow> = { id: "sheet", header: "Sheet", cell: (row) => row.sheet };

/** An import's rows that matched nobody (`total` of them; the API keeps the first few). */
export function UnmatchedRows({ rows, total }: { rows: UnmatchedRow[]; total: number }) {
  const sheets = rows.some((row) => row.sheet);
  return (
    <div className="space-y-2">
      <h3 className="text-xs font-medium text-muted">
        {count(total)} {total === 1 ? "row matches" : "rows match"} no participant
        {total > rows.length && ` (the first ${count(rows.length)} shown)`}
      </h3>
      <div className="max-h-56 overflow-auto rounded-md border border-line">
        <Table
          aria-label="Rows that match no participant"
          columns={sheets ? [SHEET, ...UNMATCHED] : UNMATCHED}
          rows={rows}
          rowKey={(row) => `${row.sheet ?? ""}:${row.row}`}
        />
      </div>
    </div>
  );
}

export function RatingsResult({ report }: { report: RatingsReport }) {
  const columns = report.columns;
  return (
    <section aria-label="Import report" className="space-y-4">
      {report.import ? (
        <Done>
          Matched {count(report.matched)} {report.matched === 1 ? "participant" : "participants"}: their ratings and marks are replaced.
        </Done>
      ) : (
        <Done tone="warn">No row matched a participant, so nothing was written.</Done>
      )}
      <Facts
        items={[
          ["Sheet", `${report.sheet}, header on row ${report.header_row}`],
          ["Rows", `${count(report.rows)} with data${report.empty_rows ? ` · ${count(report.empty_rows)} empty` : ""}`],
          ["Read", `${count(report.ratings)} ratings · ${count(report.marks)} marks · ${count(report.notes)} notes`],
          ["Competencies", columns.competencies.join(", ") || "none"],
          ["Key actions", columns.key_actions.join(", ") || "none"],
          ...(report.participants.some((p) => p.matched_by === "ref")
            ? ([["Matched by ref", report.participants.filter((p) => p.matched_by === "ref").map((p) => p.ref).join(", ")]] as [ReactNode, ReactNode][])
            : []),
        ]}
      />
      {report.unmatched_count > 0 && (
        <div className="space-y-2">
          <UnmatchedRows rows={report.unmatched} total={report.unmatched_count} />
          <p className="text-xs text-muted">Add them to the roster (or fix their email or ref) and import the workbook again.</p>
        </div>
      )}
    </section>
  );
}

// ── library ─────────────────────────────────────────────────────────────────

/** Pick a workbook, check it (a dry run writes nothing), read the report, then import. */
export function LibraryImportDialog({ open, onOpenChange, reviewer }: DialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const checking = useImportLibrary();
  const importing = useImportLibrary();
  const report = importing.data ?? checking.data;
  const pending = checking.isPending || importing.isPending;
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setFile(null);
      checking.reset();
      importing.reset();
    }
  };
  const imported = !!importing.data;
  return (
    <Shell
      open={open}
      onOpenChange={close}
      pending={pending}
      title="Import the narrative library"
      sample="library"
      description="Sheets Competencies, Key actions and Items, and optionally Rating levels. The workbook is checked first (nothing is written) and replaces only the levels it holds."
      footer={
        <>
          <Button onPress={() => close(false)}>{imported ? "Done" : "Cancel"}</Button>
          {!imported && (
            <Button
              variant="primary"
              isDisabled={!file || !checking.data}
              pending={importing.isPending}
              onPress={() => file && importing.mutate({ file, reviewer, dryRun: false })}
            >
              <Play /> Import
            </Button>
          )}
        </>
      }
    >
      <Picked
        file={file}
        disabled={pending}
        onFile={(picked) => {
          setFile(picked);
          importing.reset();
          checking.mutate({ file: picked, reviewer, dryRun: true });
        }}
      />
      <Problems error={importing.error ?? checking.error} />
      {checking.isPending && <p className="text-sm text-muted">Checking the workbook…</p>}
      {report && <LibraryResult report={report} />}
    </Shell>
  );
}

const STATUS_TONE = { added: "ok", changed: "info", unchanged: "neutral" } as const;

export function LibraryResult({ report }: { report: LibraryReport }) {
  return (
    <section aria-label="Import report" className="space-y-4">
      {report.dry_run ? (
        <Done tone="warn">Checked: nothing is written until you import it.</Done>
      ) : (
        <Done>Imported {report.source_file}.</Done>
      )}
      {report.levels.map((level) => (
        <div key={level.level} className="space-y-2">
          <h3 className="flex flex-wrap items-center gap-2 text-sm font-medium text-ink">
            {level.level}
            {level.new && <Chip tone="ok">new level</Chip>}
          </h3>
          <div className="table-wrap rounded-md border border-line">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">Competency</th>
                  <th scope="col">Change</th>
                  {LISTS.map((list) => (
                    <th key={list.key} scope="col" className="num">
                      {list.title}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {level.competencies.map((competency) => (
                  <tr key={competency.code}>
                    <td>
                      <span className="font-medium text-ink">{competency.name}</span> <span className="mono text-xs text-muted">{competency.code}</span>
                    </td>
                    <td>
                      <span className="flex flex-wrap gap-1">
                        <Chip tone={STATUS_TONE[competency.status]}>{competency.status}</Chip>
                        {competency.status === "changed" && competency.items_changed && <Chip outline>items changed</Chip>}
                      </span>
                    </td>
                    {LISTS.map((list) => (
                      <td key={list.key} className="num text-ink-2">
                        {competency.items[list.key]}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Facts
            className="text-xs"
            items={[
              ["Key actions", `${count(level.key_actions.count)}${level.key_actions.added.length ? ` · added ${level.key_actions.added.join(", ")}` : ""}${level.key_actions.changed.length ? ` · changed ${level.key_actions.changed.join(", ")}` : ""}`],
              ["Without an activity phrase", level.key_actions.without_activity.join(", ") || "none"],
              ...(level.removed.competencies.length || level.removed.key_actions.length
                ? ([["Removed", [...level.removed.competencies, ...level.removed.key_actions].join(", ")]] as [ReactNode, ReactNode][])
                : []),
            ]}
          />
        </div>
      ))}
      {report.rating_levels && (
        <p className="text-xs text-muted">
          Rating levels: {count(report.rating_levels.count)}, {report.rating_levels.changed ? "replacing the stored ones" : "the same as the stored ones"}.
        </p>
      )}
      <p className="mono text-2xs text-faint">sha256 {report.source_sha256.slice(0, 12)}</p>
    </section>
  );
}

// ── rating levels ───────────────────────────────────────────────────────────

export function RatingLevelsImportDialog({ open, onOpenChange, reviewer }: DialogProps) {
  const [file, setFile] = useState<File | null>(null);
  const run = useImportRatingLevels();
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setFile(null);
      run.reset();
    }
  };
  return (
    <Shell
      open={open}
      onOpenChange={close}
      pending={run.isPending}
      title="Import rating levels"
      sample="library"
      description="A workbook with a Rating levels sheet: Score, Label, Interpretation, Band start, Band end (the library workbook's will do). It replaces every level."
      footer={
        <>
          <Button onPress={() => close(false)}>{run.data ? "Done" : "Cancel"}</Button>
          {!run.data && (
            <Button variant="primary" isDisabled={!file} pending={run.isPending} onPress={() => file && run.mutate({ file, reviewer })}>
              Import
            </Button>
          )}
        </>
      }
    >
      <Picked
        file={file}
        disabled={run.isPending}
        onFile={(picked) => {
          setFile(picked);
          run.reset();
        }}
      />
      <Problems error={run.error} />
      {run.data && <Done>{run.data.changed ? `Imported ${count(run.data.count)} rating levels.` : "The workbook's levels are the ones stored: nothing changed."}</Done>}
    </Shell>
  );
}

// ── one participant ─────────────────────────────────────────────────────────

export function AddParticipantDialog({ open, onOpenChange, reviewer, levels, level }: DialogProps & { levels: string[]; level: string }) {
  const add = useAddParticipant();
  // No level of its own until one is picked: it follows the board's (the dialog stays mounted).
  const empty = { ref: "", email: "", name: "", level: "" };
  const [form, setForm] = useState(empty);
  const chosenLevel = form.level || level || levels[0] || "";
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setForm(empty);
      add.reset();
    }
  };
  const ready = form.ref.trim() && form.name.trim() && chosenLevel;
  const submit = () =>
    ready &&
    add.mutate(
      { ref: form.ref.trim(), email: form.email.trim() || null, name: form.name.trim(), level: chosenLevel, reviewer },
      { onSuccess: () => close(false) },
    );
  const set = (field: keyof typeof form) => (event: { target: { value: string } }) => setForm((f) => ({ ...f, [field]: event.target.value }));
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !add.isPending && close(next)}
      title="Add a participant"
      description="The name shows here and in exports only: it is never sent to a model."
      width="32rem"
      footer={
        <>
          <Button onPress={() => close(false)}>Cancel</Button>
          <Button variant="primary" isDisabled={!ready} pending={add.isPending} onPress={submit}>
            Add
          </Button>
        </>
      }
    >
      <form
        className="grid grid-cols-2 gap-x-3 gap-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label="Ref" hint="The assessment's own id">
          <Input autoFocus value={form.ref} maxLength={80} onChange={set("ref")} placeholder="P-007" />
        </Field>
        <Field label="Level">
          <Select value={chosenLevel} onChange={(value) => setForm((f) => ({ ...f, level: value }))} options={levels.map((value) => ({ value, label: value }))} />
        </Field>
        <Field label="Name" className="col-span-2">
          <Input value={form.name} maxLength={255} onChange={set("name")} placeholder="Sam Rivera" />
        </Field>
        <Field label="Email" className="col-span-2" hint="Optional. A ratings workbook finds the participant by it first.">
          <Input type="email" value={form.email} maxLength={320} onChange={set("email")} placeholder="sam.rivera@example.com" />
        </Field>
        <button type="submit" hidden />
        {add.error && (
          <div className="col-span-2">
            <Problems error={add.error} title="Not added" />
          </div>
        )}
      </form>
    </Dialog>
  );
}
