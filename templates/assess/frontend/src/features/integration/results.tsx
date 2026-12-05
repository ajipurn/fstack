import { ArrowDownToLine, FileArrowUp, TrashBin } from "@gravity-ui/icons";
import { useState, type ReactNode } from "react";
import { errorMessage } from "../../lib/api";
import { downloadFile } from "../../lib/download";
import { count } from "../../lib/format";
import { notify } from "../../lib/notify";
import { Button, Chip, ConfirmDialog, Dialog, Empty, Panel, Table, type TableColumn } from "../../ui";
import { Done, Picked, UnmatchedRows } from "../narratives/imports";
import { Facts, HintChip, Problems, When } from "../narratives/parts";
import type { As } from "../narratives/reviewer";
import { TEMPLATE_URL, useDeleteResultImport, useImportResults, useResultImports } from "./hooks";
import { participantHint, STATUS_LABEL, STATUS_TONE, statusCounts } from "./labels";
import type { IntegrationParticipant, ResultsImport, ResultsReport, SheetReport } from "./types";

/** Download the results workbook to fill in: a sheet per instrument, a row per participant. */
export function TemplateButton({ size = "sm" }: { size?: "sm" | "md" }) {
  const [busy, setBusy] = useState(false);
  return (
    <Button
      size={size}
      variant="ghost"
      pending={busy}
      onPress={() => {
        setBusy(true);
        downloadFile(TEMPLATE_URL, "instrument-results.xlsx")
          .catch((error) => notify.error(errorMessage(error)))
          .finally(() => setBusy(false));
      }}
    >
      <ArrowDownToLine /> Template workbook
    </Button>
  );
}

/** Import an instrument results workbook, and read its report. */
export function ResultsImportDialog({ open, onOpenChange, reviewer }: { open: boolean; onOpenChange: (open: boolean) => void; reviewer: string }) {
  const [file, setFile] = useState<File | null>(null);
  const run = useImportResults();
  const close = (next: boolean) => {
    onOpenChange(next);
    if (!next) {
      setFile(null);
      run.reset();
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !run.isPending && close(next)}
      title="Import instrument results"
      description="A sheet per instrument, titled with its code. Each has a header row with an Email or Ref column and a column per key action code (competency code, for an instrument of competency scope); a “<code> note” column beside one holds notes. A cell holds the colour (green, yellow, red, or + / -), the level or the score, or not rated, not assessed or flagged. A matched participant's results of each instrument on the workbook are replaced."
      width="44rem"
      footer={
        <>
          <span className="mr-auto">
            <TemplateButton />
          </span>
          <Button onPress={() => close(false)}>{run.data ? "Done" : "Cancel"}</Button>
          {!run.data && (
            <Button variant="primary" isDisabled={!file} pending={run.isPending} onPress={() => file && run.mutate({ file, reviewer })}>
              Import
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-4">
        <Picked
          file={file}
          disabled={run.isPending}
          onFile={(picked) => {
            setFile(picked);
            run.reset();
          }}
        />
        <Problems error={run.error} />
        {run.data && <ResultsResult report={run.data} />}
      </div>
    </Dialog>
  );
}

const SHEETS: TableColumn<SheetReport>[] = [
  {
    id: "sheet",
    header: "Sheet",
    cell: (row) => (
      <span>
        <span className="font-medium text-ink">{row.sheet}</span>
        {row.sheet !== row.instrument && <span className="mono text-xs text-muted"> {row.instrument}</span>}
      </span>
    ),
  },
  { id: "rows", header: "Rows", numeric: true, cell: (row) => (row.empty_rows ? `${count(row.rows)} (+${count(row.empty_rows)} empty)` : count(row.rows)) },
  { id: "matched", header: "Matched", numeric: true, cell: (row) => count(row.matched) },
  { id: "results", header: "Results", numeric: true, cell: (row) => count(row.results) },
  { id: "reasons", header: "Not rated etc.", numeric: true, cell: (row) => (row.reasons ? count(row.reasons) : <span className="text-faint">0</span>) },
  { id: "columns", header: "Columns", cell: (row) => <span className="text-xs text-muted">{codes(row.columns)}</span> },
];

const codes = (list: string[]) => (list.length > 6 ? `${list.slice(0, 6).join(", ")} and ${count(list.length - 6)} more` : list.join(", ") || "none");

/** An instrument results import's report: per sheet, the participants matched and their status now. */
export function ResultsResult({ report }: { report: ResultsReport }) {
  const byRef = report.participants.filter((p) => p.matched_by === "ref").map((p) => p.ref);
  const pending = report.participants.filter((p) => p.status === "pending").map((p) => p.ref);
  return (
    <section aria-label="Import report" className="space-y-4">
      {report.import ? (
        <Done>
          Matched {count(report.matched)} {report.matched === 1 ? "participant" : "participants"}: their results of these instruments are replaced.
        </Done>
      ) : (
        <Done tone="warn">No row matched a participant, so nothing was written.</Done>
      )}
      <div className="overflow-hidden rounded-md border border-line">
        <Table aria-label="Sheets read" columns={SHEETS} rows={report.sheets} rowKey={(row) => row.sheet} />
      </div>
      {report.import && (
        <Facts
          items={[
            ["Integration now", statusCounts(report.status) || "nothing computed"],
            ...(pending.length ? ([["Pending", codes(pending)]] as [ReactNode, ReactNode][]) : []),
            ...(byRef.length ? ([["Matched by ref", codes(byRef)]] as [ReactNode, ReactNode][]) : []),
          ]}
        />
      )}
      {report.unmatched_count > 0 && (
        <div className="space-y-2">
          <UnmatchedRows rows={report.unmatched} total={report.unmatched_count} />
          <p className="text-xs text-muted">Add them to the roster (or fix their email or ref) and import the workbook again.</p>
        </div>
      )}
    </section>
  );
}

/** The instrument results imports: each can be deleted with the results it still holds. */
export function ResultImportsPanel({ as, onImport }: { as: As; onImport: () => void }) {
  const imports = useResultImports();
  const remove = useDeleteResultImport();
  const [deleting, setDeleting] = useState<ResultsImport | null>(null);
  const [unmatched, setUnmatched] = useState<ResultsImport | null>(null);
  const columns: TableColumn<ResultsImport>[] = [
    {
      id: "file",
      header: "Workbook",
      cell: (row) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-ink">{row.source_file}</div>
          <div className="mono truncate text-2xs text-muted">{row.source_sha256 ? `sha256 ${row.source_sha256.slice(0, 12)}` : "added by code"}</div>
        </div>
      ),
    },
    {
      id: "instruments",
      header: "Instruments",
      cell: (row) => (
        <span className="flex flex-wrap gap-1">
          {(row.summary.sheets ?? []).map((sheet) => (
            <Chip key={sheet.sheet} outline>
              {sheet.instrument}
            </Chip>
          ))}
        </span>
      ),
    },
    {
      id: "matched",
      header: "Rows",
      cell: (row) => {
        const missed = row.summary.unmatched_count ?? 0;
        return (
          <span className="text-xs text-ink-2">
            {count(row.summary.matched ?? 0)} matched
            {missed > 0 && (
              <>
                {" · "}
                <Button size="xs" variant="ghost" className="text-warn-ink" onPress={() => setUnmatched(row)}>
                  {count(missed)} unmatched
                </Button>
              </>
            )}
          </span>
        );
      },
    },
    {
      id: "holding",
      header: "Still used by",
      numeric: true,
      sortValue: (row) => row.participants,
      cell: (row) => (row.participants ? `${count(row.participants)} ${row.participants === 1 ? "participant" : "participants"}` : <span className="text-faint">none</span>),
    },
    { id: "by", header: "By", cell: (row) => <span className="text-ink-2">{row.imported_by}</span> },
    {
      id: "when",
      header: "Imported",
      numeric: true,
      className: "whitespace-nowrap",
      sortValue: (row) => row.imported_at,
      firstSort: "descending",
      cell: (row) => (
        <span className="text-muted">
          <When at={row.imported_at} />
        </span>
      ),
    },
    {
      id: "actions",
      header: <span className="sr-only">Actions</span>,
      className: "w-0",
      cell: (row) => (
        <Button size="xs" variant="ghost" aria-label={`Delete ${row.source_file}`} onPress={() => setDeleting(row)}>
          <TrashBin /> Delete
        </Button>
      ),
    },
  ];
  return (
    <Panel>
      {imports.isError ? (
        <Problems error={imports.error} title="Can't read the imports" />
      ) : (
        <Table
          aria-label="Instrument imports"
          columns={columns}
          rows={imports.data}
          loading={imports.isPending}
          rowLabel={(row) => row.source_file}
          empty={
            <Empty
              icon={<FileArrowUp />}
              title="No instrument results imported yet"
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <TemplateButton size="md" />
                  <Button onPress={onImport}>Import instrument results</Button>
                </div>
              }
            >
              Each import is listed here and can be deleted with the results it still holds.
            </Empty>
          }
        />
      )}
      <ConfirmDialog
        open={!!deleting}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={`Delete ${deleting?.source_file ?? "this import"}?`}
        description={
          deleting?.participants
            ? `${count(deleting.results)} results of ${count(deleting.participants)} ${deleting.participants === 1 ? "participant" : "participants"} come from it and are deleted too. Their integration is computed again.`
            : "No participant's results come from it any more."
        }
        confirmLabel="Delete"
        destructive
        pending={remove.isPending}
        onConfirm={() => deleting && as((reviewer) => remove.mutate({ id: deleting.id, reviewer }, { onSuccess: () => setDeleting(null) }))}
      />
      <Dialog
        open={!!unmatched}
        onOpenChange={(next) => !next && setUnmatched(null)}
        width="36rem"
        title={`Rows of ${unmatched?.source_file ?? "the import"} that match no participant`}
        description="Add them to the roster (or fix their email or ref) and import the workbook again."
      >
        {unmatched && <UnmatchedRows rows={unmatched.summary.unmatched ?? []} total={unmatched.summary.unmatched_count ?? 0} />}
      </Dialog>
    </Panel>
  );
}

/** A participant's integration status on the board, why on hover; "No results" without any. */
export function IntegrationChip({ entry }: { entry: IntegrationParticipant | undefined }) {
  if (!entry?.status) return <span className="text-xs text-faint">No results</span>;
  return <HintChip tone={STATUS_TONE[entry.status]} label={STATUS_LABEL[entry.status]} hint={participantHint(entry)} outline={entry.status === "pending"} />;
}
