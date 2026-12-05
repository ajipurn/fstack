import { BookOpen, FileArrowUp, TriangleExclamation } from "@gravity-ui/icons";
import { useState } from "react";
import { count, dateTime } from "../../lib/format";
import { Button, Chip, Disclosure, Empty, Field, PageHeader, Panel, SectionHeader, Select, Skeleton } from "../../ui";
import { useLibrary, useNarrativeSettings, useSaveNarrativeSettings } from "./hooks";
import { LibraryImportDialog } from "./imports";
import { Facts, Problems, SampleButton } from "./parts";
import { useAsReviewer, type As } from "./reviewer";
import { ReviewerButton, ReviewerDialog } from "./ReviewerDialog";
import { LISTS } from "./status";
import type { LibraryCompetency, LibraryLevel } from "./types";

/**
 * Configure → Narrative library: each level's competencies with their key actions and the
 * numbered sentences of their strengths, development and advice lists, imported from a
 * workbook (checked first); and the language narratives are written in.
 */
export function LibraryPage() {
  const library = useLibrary();
  const { reviewer, as, change, dialog } = useAsReviewer();
  const [importing, setImporting] = useState(false);
  const [picked, setPicked] = useState("");
  const levels = library.data?.levels ?? [];
  const level = levels.find((entry) => entry.level === picked) ?? levels[0];

  return (
    <>
      <PageHeader
        title="Narrative library"
        description="The sentences each paragraph is written from, per level and competency, and the activity phrase that names each key action."
        actions={
          <>
            <ReviewerButton reviewer={reviewer} onPress={change} />
            <SampleButton kind="library" size="md" />
            <Button variant="primary" onPress={() => as(() => setImporting(true))}>
              <FileArrowUp /> Import workbook
            </Button>
          </>
        }
      />
      <LanguagePanel as={as} />
      {library.isPending ? (
        <div className="space-y-2">
          <Skeleton className="h-5 w-96" />
          <Skeleton className="h-80" />
        </div>
      ) : library.isError ? (
        <Problems error={library.error} title="Can't read the library" />
      ) : !level ? (
        <Panel>
          <Empty
            icon={<BookOpen />}
            title="No library yet"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <SampleButton kind="library" size="md" />
                <Button variant="primary" onPress={() => as(() => setImporting(true))}>
                  <FileArrowUp /> Import workbook
                </Button>
              </div>
            }
          >
            Import a workbook with Competencies, Key actions and Items sheets (the sample has the example framework), or run
            python -m app.cli.narrative_library in backend/.
          </Empty>
        </Panel>
      ) : (
        <>
          <SectionHeader
            title={level.level}
            meta={`${count(level.counts.competencies)} competencies · ${count(level.counts.key_actions)} key actions · ${count(level.counts.items)} items`}
            actions={
              levels.length > 1 ? (
                <div className="w-52">
                  <Select size="sm" aria-label="Level" value={level.level} onChange={setPicked} options={levels.map((entry) => ({ value: entry.level, label: entry.level }))} />
                </div>
              ) : undefined
            }
          />
          <LevelView level={level} />
        </>
      )}
      <LibraryImportDialog open={importing} onOpenChange={setImporting} reviewer={reviewer} />
      <ReviewerDialog {...dialog} />
    </>
  );
}

function LanguagePanel({ as }: { as: As }) {
  const settings = useNarrativeSettings();
  const save = useSaveNarrativeSettings();
  const data = settings.data;
  return (
    <Panel title="Output language" className="mb-6" bodyClassName="p-4">
      {settings.isError ? (
        <Problems error={settings.error} title="Can't read the output language" />
      ) : !data ? (
        <Skeleton className="h-8 w-60" />
      ) : (
        <Field
          label="Narratives are written in"
          hint="The prompts' instructions stay English; the model input names this language. Changing it makes narratives written in the other one stale."
        >
          <div className="w-60">
            <Select
              value={data.language}
              disabled={save.isPending}
              onChange={(language) => language !== data.language && as((name) => save.mutate({ language, reviewer: name }))}
              options={data.languages.map((entry) => ({ value: entry.code, label: entry.name, description: entry.code }))}
            />
          </div>
        </Field>
      )}
    </Panel>
  );
}

function LevelView({ level }: { level: LibraryLevel }) {
  return (
    <div className="space-y-4">
      <Facts
        className="text-xs"
        items={[
          ["Imported", `${level.source_file} · ${level.imported_by} · ${dateTime(level.imported_at)}`],
          [
            "Activity phrases",
            level.without_activity.length ? (
              <span key="phrases" className="text-warn-ink">
                {count(level.counts.key_actions - level.without_activity.length)} of {count(level.counts.key_actions)} key actions: {level.without_activity.join(", ")} have none
              </span>
            ) : (
              `every key action has one`
            ),
          ],
        ]}
      />
      {level.without_activity.length > 0 && (
        <p className="flex items-start gap-1.5 text-xs text-muted">
          <TriangleExclamation className="mt-0.5 size-3 shrink-0 text-warn" aria-hidden="true" />
          A key action without an activity phrase is named by its name in the paragraphs, and the plan flags it. Add a phrase in the
          workbook's Activity column (such as “checking progress against the schedule”) and import it again.
        </p>
      )}
      <div className="space-y-2">
        {level.competencies.map((competency, index) => (
          <CompetencyView key={`${level.level}-${competency.code}`} competency={competency} open={index === 0} />
        ))}
      </div>
    </div>
  );
}

function CompetencyView({ competency, open }: { competency: LibraryCompetency; open: boolean }) {
  const phrases = competency.key_actions.filter((action) => action.activity).length;
  return (
    <Disclosure
      defaultOpen={open}
      title={
        <span className="flex min-w-0 flex-1 items-baseline gap-x-3">
          <span className="truncate text-sm font-medium text-ink">{competency.name}</span>
          <span className="mono shrink-0 text-muted">{competency.code}</span>
          <span className="ml-auto hidden shrink-0 font-normal text-muted sm:inline">
            {LISTS.map((list) => `${competency.lists[list.key].length} ${list.title.toLowerCase()}`).join(" · ")} · {phrases}/{competency.key_actions.length} activity phrases
          </span>
        </span>
      }
    >
      <div className="space-y-4 pt-1">
        {competency.definition && <p className="max-w-[80ch] text-xs leading-relaxed text-muted">{competency.definition}</p>}
        <div className="grid gap-5 md:grid-cols-3">
          {LISTS.map((list) => (
            <div key={list.key}>
              <h3 className="mb-2 text-2xs font-semibold tracking-[0.06em] text-muted uppercase">{list.title}</h3>
              <ol className="space-y-1.5">
                {competency.lists[list.key].map((item) => (
                  <li key={item.item_no} className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-1.5 text-sm">
                    <span className="text-right text-xs leading-5 text-muted tabular-nums">{item.item_no}</span>
                    <span className="leading-5 text-ink-2">{item.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
        <div className="table-wrap rounded-md border border-line bg-surface" role="region" aria-label={`${competency.name} key actions`} tabIndex={0}>
          <table className="table">
            <thead>
              <tr>
                <th scope="col" className="w-28">
                  Code
                </th>
                <th scope="col">Key action</th>
                <th scope="col">Activity phrase</th>
              </tr>
            </thead>
            <tbody>
              {competency.key_actions.map((action) => (
                <tr key={action.code}>
                  <td className="mono text-xs text-muted">{action.code}</td>
                  <td className="text-ink">{action.name}</td>
                  <td>{action.activity ?? <Chip tone="warn">none: uses the name</Chip>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </Disclosure>
  );
}
