import { ArrowDownToLine, BookOpen, ChevronDown, FileArrowUp, Persons, Play, Plus, TrashBin } from "@gravity-ui/icons";
import { useMemo, useState, type ReactNode } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { count } from "../../lib/format";
import { usePageSize } from "../../lib/pageSize";
import { sortRows, type Sort, type SortValue } from "../../lib/sortRows";
import {
  ActionBar,
  Button,
  buttonClass,
  Chip,
  ConfirmDialog,
  Dialog,
  Empty,
  Menu,
  PageHeader,
  Pagination,
  Panel,
  SearchField,
  Segmented,
  Select,
  Skeleton,
  Table,
  Tabs,
  type MenuEntry,
  type TableColumn,
} from "../../ui";
import { useExportIntegration, useInstruments, useIntegrationParticipants, useSource } from "../integration/hooks";
import { IntegrationChip, ResultImportsPanel, ResultsImportDialog } from "../integration/results";
import type { IntegrationParticipant } from "../integration/types";
import { useDeleteRatingImport, useExport, useLibrary, useParticipants, useRatingImports, useSummaries } from "./hooks";
import { AddParticipantDialog, RatingsImportDialog, RosterImportDialog, UnmatchedRows } from "./imports";
import { HintChip, Problems, When } from "./parts";
import { useAsReviewer, type As } from "./reviewer";
import { ReviewerButton, ReviewerDialog } from "./ReviewerDialog";
import { ActiveRuns, GenerateDialog, RunDrawer, RunsTable } from "./runs";
import {
  coverageState,
  DOWNLOADS,
  filterCounts,
  matches,
  narrativeStatus,
  pageRows,
  plannedCalls,
  search,
  STATUS_FILTERS,
  writable,
  type NarrativeStatus,
  type StatusFilter,
} from "./status";
import type { Participant, RatingImport, Summaries } from "./types";

type Tab = "participants" | "imports" | "results" | "runs";
type Open = "roster" | "ratings" | "results" | "add" | "generate" | null;

/** The board's sortable columns, sorted here over every page (the table sees one page). */
const SORT_VALUES: Record<string, (row: Participant, statuses: Map<string, NarrativeStatus>) => SortValue> = {
  participant: (row) => row.ref,
  coverage: (row) => row.coverage.competencies.rated + row.coverage.key_actions.marked,
  ratings: (row) => row.ratings_import?.imported_at ?? "",
  narrative: (row, statuses) => statuses.get(row.id)?.kind ?? "",
};

/**
 * The participants board: the roster of one level with each participant's coverage and
 * narrative status, their ratings imports, and the runs that write their narratives. Tick
 * participants to generate their narratives or download the approved ones. With instruments
 * (integration), each participant's integration status and the instrument results imports
 * too; when ratings come from integration, instrument results replace ratings workbooks.
 */
export function ParticipantsPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const library = useLibrary();
  const levels = useMemo(() => library.data?.levels.map((entry) => entry.level) ?? [], [library.data]);
  const level = levels.find((name) => name === params.get("level")) ?? levels[0] ?? "";
  const source = useSource();
  const instruments = useInstruments();
  // Ratings come from integration: instrument results replace ratings workbooks.
  const integrated = source.data?.rating_source === "integration";
  const withInstruments = (instruments.data?.length ?? 0) > 0;
  const withResults = integrated || withInstruments;
  const tabs: Tab[] = ["participants", ...(integrated ? [] : (["imports"] as const)), ...(withResults ? (["results"] as const) : []), "runs"];
  const asked = integrated && params.get("tab") === "imports" ? "results" : params.get("tab");
  const tab = tabs.find((value) => value === asked) ?? "participants";
  const filter = STATUS_FILTERS.find((f) => f.value === params.get("status"))?.value ?? "all";
  const [text, setText] = useState("");
  const [page, setPage] = useState(1);
  const [size, setSize] = usePageSize("narratives");
  const [sort, setSort] = useState<Sort | null>(null);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState<Open>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const { reviewer, as, change, dialog } = useAsReviewer();

  const participants = useParticipants(level);
  const summaries = useSummaries(level);
  const exporter = useExport();
  const integration = useIntegrationParticipants(level, withInstruments);
  const integrationExport = useExportIntegration();
  const integrationById = useMemo(() => new Map((integration.data ?? []).map((entry) => [entry.participant_id, entry])), [integration.data]);

  const set = (next: Record<string, string>) => {
    const merged = new URLSearchParams(params);
    for (const [key, value] of Object.entries(next)) {
      if (value) merged.set(key, value);
      else merged.delete(key);
    }
    setParams(merged, { replace: true });
  };

  const rows = useMemo(() => participants.data ?? [], [participants.data]);
  // Until the statuses arrive (or when they can't be read), nobody is "Not generated".
  const known = !!summaries.data;
  const statuses = useMemo(() => new Map(rows.map((row) => [row.id, narrativeStatus(summaries.data?.[row.id])])), [rows, summaries.data]);
  const counts = filterCounts([...statuses.values()]);
  const shown = search(rows, text).filter((row) => !known || matches(statuses.get(row.id)!, filter));
  const value = sort ? SORT_VALUES[sort.column] : undefined;
  const sorted = sort && value ? sortRows(shown, (row) => value(row, statuses), sort.direction) : shown;
  const paged = pageRows(sorted, page, size);
  const chosen = rows.filter((row) => selected.has(row.id)).map((row) => row.id);
  const canWrite = writable(chosen, summaries.data);

  const downloads = (ids?: string[]): MenuEntry[] => [
    ...DOWNLOADS.map(({ label, request }) => ({ label, onSelect: () => exporter.mutate({ level, participant_ids: ids, ...request }) })),
    ...(withInstruments
      ? ([{ separator: true }, { label: "Integration results (XLSX)", onSelect: () => integrationExport.mutate({ level, participant_ids: ids }) }] as MenuEntry[])
      : []),
  ];

  if (library.isPending) return <Skeleton className="h-96" />;
  if (library.isError) return <Problems error={library.error} title="Can't read the library" />;
  if (!levels.length) {
    return (
      <>
        <PageHeader title="Participants" description="The roster, their ratings and the narratives written from them." />
        <Empty
          icon={<BookOpen />}
          title="Import the narrative library first"
          action={
            <Link to="/configure/narrative-library" className={buttonClass({ variant: "primary" })}>
              Open the narrative library
            </Link>
          }
        >
          Participants are assessed against a level of the library, and their ratings name its competency and key action codes.
        </Empty>
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Participants"
        description="The roster, their ratings and the narratives written from them. Tick participants to generate their narratives or download the approved ones."
        actions={
          <>
            <ReviewerButton reviewer={reviewer} onPress={change} />
            <Menu
              trigger={
                <Button>
                  <FileArrowUp /> Import <ChevronDown />
                </Button>
              }
              items={[
                { label: "Participants (roster)…", icon: <Persons />, onSelect: () => as(() => setOpen("roster")) },
                ...(integrated ? [] : [{ label: "Ratings…", icon: <FileArrowUp />, onSelect: () => as(() => setOpen("ratings")) }]),
                ...(withResults ? [{ label: "Instrument results…", icon: <FileArrowUp />, onSelect: () => as(() => setOpen("results")) }] : []),
              ]}
            />
            <Button onPress={() => as(() => setOpen("add"))}>
              <Plus /> Add
            </Button>
            <Menu
              trigger={
                <Button variant="primary" pending={exporter.isPending || integrationExport.isPending} isDisabled={!rows.length}>
                  <ArrowDownToLine /> Download <ChevronDown />
                </Button>
              }
              items={downloads()}
            />
          </>
        }
      />

      {levels.length > 1 && (
        <div className="mb-4 w-56">
          <Select
            size="sm"
            aria-label="Level"
            value={level}
            onChange={(value) => {
              set({ level: value });
              setSelected(new Set());
              setPage(1);
            }}
            options={levels.map((value) => ({ value, label: value }))}
          />
        </div>
      )}

      <ActiveRuns level={level} as={as} onOpen={setRunId} />

      <Tabs<Tab>
        aria-label="Board"
        size="sm"
        value={tab}
        onChange={(value) => set({ tab: value === "participants" ? "" : value })}
        tabs={tabs.map((value) => ({ value, label: value === "participants" ? `Participants (${count(rows.length)})` : TAB_LABEL[value] }))}
        actions={
          tab === "participants" && rows.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2">
              <Segmented<StatusFilter>
                size="sm"
                aria-label="Narrative status"
                value={filter}
                onChange={(value) => {
                  set({ status: value === "all" ? "" : value });
                  setPage(1);
                }}
                options={STATUS_FILTERS.map((f) => ({ value: f.value, label: known ? `${f.label} ${count(counts[f.value])}` : f.label }))}
              />
              <SearchField
                size="sm"
                className="w-52"
                placeholder="Search ref, name, email"
                value={text}
                onChange={(value) => {
                  setText(value);
                  setPage(1);
                }}
              />
            </div>
          ) : undefined
        }
      >
        {tab === "participants" ? (
          <Panel
            footer={
              shown.length > 0 ? (
                <Pagination page={page} onPageChange={setPage} total={shown.length} pageSize={size} onPageSizeChange={setSize} />
              ) : undefined
            }
          >
            {summaries.isError && (
              <div className="p-3">
                <Problems error={summaries.error} title="Can't read the narrative statuses" />
              </div>
            )}
            {participants.isError ? (
              <Problems error={participants.error} title="Can't read the participants" />
            ) : (
              <ParticipantsTable
                rows={paged}
                loading={participants.isPending}
                statuses={statuses}
                integration={withInstruments ? integrationById : undefined}
                integrationPending={integration.isPending}
                summaries={summaries.data}
                summariesPending={summaries.isPending}
                sort={sort}
                onSortChange={(next) => {
                  setSort(next);
                  setPage(1);
                }}
                selected={selected}
                onSelectedChange={setSelected}
                onOpen={(row) => navigate(`/participants/${encodeURIComponent(row.id)}`)}
                empty={
                  rows.length ? (
                    <Empty title="No participant matches">Try another status or search.</Empty>
                  ) : (
                    <Empty
                      icon={<Persons />}
                      title={`No ${level} participants yet`}
                      action={
                        <div className="flex gap-2">
                          <Button onPress={() => as(() => setOpen("roster"))}>Import a roster</Button>
                          <Button onPress={() => as(() => setOpen("add"))}>Add one</Button>
                        </div>
                      }
                    >
                      Import a roster workbook (Ref, Email, Name, Level), then their ratings.
                    </Empty>
                  )
                }
              />
            )}
          </Panel>
        ) : tab === "imports" ? (
          <ImportsPanel as={as} onImport={() => as(() => setOpen("ratings"))} />
        ) : tab === "results" ? (
          <ResultImportsPanel as={as} onImport={() => as(() => setOpen("results"))} />
        ) : (
          <Panel>
            <RunsTable level={level} onOpen={setRunId} />
          </Panel>
        )}
      </Tabs>

      <ActionBar count={chosen.length} onClear={() => setSelected(new Set())} label="Selected participants">
        <Menu
          side="top"
          trigger={
            <Button size="sm" variant="ghost" pending={exporter.isPending || integrationExport.isPending}>
              <ArrowDownToLine /> Download <ChevronDown />
            </Button>
          }
          items={downloads(chosen)}
        />
        <Button size="sm" variant="primary" isDisabled={!canWrite.length} onPress={() => as(() => setOpen("generate"))}>
          <Play /> Generate {canWrite.length !== chosen.length ? `${count(canWrite.length)} of ${count(chosen.length)}` : ""}
        </Button>
      </ActionBar>

      <RosterImportDialog open={open === "roster"} onOpenChange={(next) => setOpen(next ? "roster" : null)} reviewer={reviewer} />
      <RatingsImportDialog open={open === "ratings"} onOpenChange={(next) => setOpen(next ? "ratings" : null)} reviewer={reviewer} />
      <ResultsImportDialog open={open === "results"} onOpenChange={(next) => setOpen(next ? "results" : null)} reviewer={reviewer} />
      <AddParticipantDialog open={open === "add"} onOpenChange={(next) => setOpen(next ? "add" : null)} reviewer={reviewer} levels={levels} level={level} />
      <GenerateDialog
        open={open === "generate"}
        onOpenChange={(next) => setOpen(next ? "generate" : null)}
        level={level}
        participantIds={canWrite}
        skipped={chosen.length - canWrite.length}
        calls={plannedCalls(canWrite, summaries.data)}
        reviewer={reviewer}
        onStarted={() => setSelected(new Set())}
      />
      <RunDrawer id={runId} onClose={() => setRunId(null)} as={as} />
      <ReviewerDialog {...dialog} />
    </>
  );
}

const TAB_LABEL: Record<Exclude<Tab, "participants">, string> = { imports: "Ratings imports", results: "Instrument imports", runs: "Runs" };

function ParticipantsTable({
  rows,
  loading,
  statuses,
  integration,
  integrationPending,
  summaries,
  summariesPending,
  sort,
  onSortChange,
  selected,
  onSelectedChange,
  onOpen,
  empty,
}: {
  rows: Participant[];
  loading: boolean;
  statuses: Map<string, NarrativeStatus>;
  /** Each participant's integration status, when there are instruments. */
  integration?: Map<string, IntegrationParticipant>;
  integrationPending?: boolean;
  summaries: Summaries | undefined;
  summariesPending: boolean;
  /** The rows arrive sorted over every page (SORT_VALUES): the headers only say how. */
  sort: Sort | null;
  onSortChange: (sort: Sort) => void;
  selected: Set<string>;
  onSelectedChange: (selected: Set<string>) => void;
  onOpen: (row: Participant) => void;
  empty: ReactNode;
}) {
  const columns: TableColumn<Participant>[] = [
    {
      id: "participant",
      header: "Participant",
      sortable: true,
      cell: (row) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-ink">{row.name}</div>
          <div className="truncate text-xs text-muted">
            {row.ref}
            {row.email && <span className="text-faint"> · {row.email}</span>}
          </div>
        </div>
      ),
    },
    {
      id: "coverage",
      header: "Coverage",
      sortable: true,
      cell: (row) => {
        const state = coverageState(row.coverage);
        return <HintChip tone={state.tone} label={state.label} hint={state.hint} outline={!state.complete && state.tone === "neutral"} />;
      },
    },
    ...(integration
      ? [
          {
            id: "integration",
            header: "Integration",
            cell: (row: Participant) =>
              integrationPending && !integration.size ? <Skeleton className="h-5 w-20 rounded-full" /> : <IntegrationChip entry={integration.get(row.id)} />,
          },
        ]
      : []),
    {
      id: "ratings",
      header: "Ratings from",
      sortable: true,
      cell: (row) =>
        row.ratings_import ? (
          <div className="min-w-0 text-xs">
            <div className="truncate text-ink-2" title={row.ratings_import.source_file}>
              {row.ratings_import.source_file}
            </div>
            <div className="text-muted">
              {row.ratings_import.imported_by} · <When at={row.ratings_import.imported_at} />
            </div>
          </div>
        ) : (
          <span className="text-faint">—</span>
        ),
    },
    {
      id: "narrative",
      header: "Narrative",
      sortable: true,
      cell: (row) => {
        if (!summaries) return summariesPending ? <Skeleton className="h-5 w-24 rounded-full" /> : <span className="text-faint">—</span>;
        const status = statuses.get(row.id) ?? narrativeStatus(undefined);
        const summary = summaries?.[row.id];
        return (
          <span className="flex flex-wrap items-center gap-1">
            <HintChip tone={status.tone} label={status.label} hint={status.hint} outline={status.kind === "none" || status.kind === "skipped"} />
            {status.newer && <Chip outline>newer draft</Chip>}
            {status.running && <Chip tone="info">queued</Chip>}
            {!status.running && status.kind === "none" && summary && !summary.skip && <span className="text-xs text-muted">{count(summary.calls)} calls</span>}
          </span>
        );
      },
    },
  ];
  return (
    <Table
      aria-label="Participants"
      columns={columns}
      rows={rows}
      loading={loading}
      sort={sort}
      onSortChange={onSortChange}
      selected={selected}
      onSelectedChange={onSelectedChange}
      onRowAction={onOpen}
      rowLabel={(row) => `${row.name} ${row.ref}`}
      empty={empty}
    />
  );
}

// ── ratings imports ─────────────────────────────────────────────────────────

function ImportsPanel({ as, onImport }: { as: As; onImport: () => void }) {
  const imports = useRatingImports();
  const remove = useDeleteRatingImport();
  const [deleting, setDeleting] = useState<RatingImport | null>(null);
  const [unmatched, setUnmatched] = useState<RatingImport | null>(null);
  const columns: TableColumn<RatingImport>[] = [
    {
      id: "file",
      header: "Workbook",
      cell: (row) => (
        <div className="min-w-0">
          <div className="truncate font-medium text-ink">{row.source_file}</div>
          <div className="mono truncate text-2xs text-muted">sha256 {row.source_sha256.slice(0, 12)}</div>
        </div>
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
          aria-label="Ratings imports"
          columns={columns}
          rows={imports.data}
          loading={imports.isPending}
          rowLabel={(row) => row.source_file}
          empty={
            <Empty icon={<FileArrowUp />} title="No ratings imported yet" action={<Button onPress={onImport}>Import ratings</Button>}>
              Each import is listed here and can be deleted with the ratings it still holds.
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
            ? `The ratings and marks of ${count(deleting.participants)} ${deleting.participants === 1 ? "participant" : "participants"} come from it and are deleted too. Their narratives go stale.`
            : "No participant's ratings come from it any more."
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

