import { FileArrowUp, Plus, Sliders, TrashBin } from "@gravity-ui/icons";
import { useMemo, useState } from "react";
import { ago, count } from "../../lib/format";
import { Button, Empty, Input, PageHeader, Panel, SaveBar, Skeleton } from "../../ui";
import { useRatingLevels, useSaveRatingLevels } from "./hooks";
import { RatingLevelsImportDialog } from "./imports";
import { blankDraft, changed, check, MAX_LEVELS, toDrafts, type Draft } from "./levels";
import { Problems } from "./parts";
import { useAsReviewer } from "./reviewer";
import { ReviewerButton, ReviewerDialog } from "./ReviewerDialog";

const FIELDS: { key: keyof Omit<Draft, "key">; label: string; className: string; type?: string }[] = [
  { key: "score", label: "Score", className: "w-20", type: "number" },
  // A label such as "Needs significant development" shows whole at a desktop width.
  { key: "label", label: "Label", className: "w-[32%] min-w-[15rem]" },
  { key: "interpretation", label: "Interpretation", className: "min-w-[16rem]" },
  { key: "band_start", label: "Band from", className: "w-24", type: "number" },
  { key: "band_end", label: "Band to", className: "w-24", type: "number" },
];

/**
 * Configure → Rating levels: what each rating means. A rating is one of these scores; the
 * model reads its label and interpretation, never the number. A participant's overall
 * category is the level whose band holds the mean of their ratings.
 */
export function RatingLevelsPage() {
  const levels = useRatingLevels();
  const save = useSaveRatingLevels();
  const { reviewer, as, change, dialog } = useAsReviewer();
  const [importing, setImporting] = useState(false);
  const [edited, setEdited] = useState<Draft[] | null>(null);
  const saved = useMemo(() => levels.data ?? [], [levels.data]);
  const base = useMemo(() => toDrafts(saved), [saved]);
  const rows = edited ?? base;
  const dirty = edited !== null && changed(edited, saved);
  const { levels: valid, problems } = check(rows);
  const latest = saved.reduce<string | null>((at, level) => (level.updated_at && (!at || level.updated_at > at) ? level.updated_at : at), null);
  const by = saved.find((level) => level.updated_at === latest)?.updated_by;

  const update = (key: string, field: keyof Omit<Draft, "key">, value: string) =>
    setEdited(rows.map((row) => (row.key === key ? { ...row, [field]: value } : row)));
  const remove = (key: string) => setEdited(rows.filter((row) => row.key !== key));
  const add = () => setEdited([...rows, blankDraft(rows)]);
  const submit = () => {
    if (!valid) return;
    as((name) => save.mutate({ levels: valid, reviewer: name }, { onSuccess: () => setEdited(null) }));
  };

  return (
    <>
      <PageHeader
        title="Rating levels"
        description="What each rating means. Ratings are these scores; the model reads the label and interpretation, never the number. A participant's overall category is the level whose band holds their mean rating (where two bands meet, the upper one)."
        actions={
          <>
            <ReviewerButton reviewer={reviewer} onPress={change} />
            <Button onPress={() => as(() => setImporting(true))}>
              <FileArrowUp /> Import workbook
            </Button>
          </>
        }
      />
      {levels.isPending ? (
        <Skeleton className="h-64" />
      ) : levels.isError ? (
        <Problems error={levels.error} title="Can't read the rating levels" />
      ) : !rows.length && !dirty ? (
        <Panel>
          <Empty
            icon={<Sliders />}
            title="No rating levels yet"
            action={
              <div className="flex flex-wrap justify-center gap-2">
                <Button onPress={add}>
                  <Plus /> Add a level
                </Button>
                <Button onPress={() => as(() => setImporting(true))}>
                  <FileArrowUp /> Import workbook
                </Button>
              </div>
            }
          >
            Ratings can’t be imported until the scale exists. The library workbook’s Rating levels sheet sets them too.
          </Empty>
        </Panel>
      ) : (
        <Panel
          title={`${count(rows.length)} ${rows.length === 1 ? "level" : "levels"}`}
          actions={
            <Button size="sm" variant="ghost" isDisabled={rows.length >= MAX_LEVELS} onPress={add}>
              <Plus /> Add a level
            </Button>
          }
          footer={latest ? <span>Last changed by {by} {ago(latest)}</span> : undefined}
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  {FIELDS.map((field) => (
                    <th key={field.key} scope="col" className={field.className}>
                      {field.label}
                    </th>
                  ))}
                  <th scope="col" className="w-0">
                    <span className="sr-only">Remove</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => (
                  <tr key={row.key}>
                    {FIELDS.map((field) => (
                      <td key={field.key} className={field.className}>
                        <Input
                          aria-label={`${field.label}, row ${index + 1}`}
                          type={field.type}
                          step={field.type ? "any" : undefined}
                          value={row[field.key]}
                          onChange={(event) => update(row.key, field.key, event.target.value)}
                          className="control-sm"
                        />
                      </td>
                    ))}
                    <td className="w-0">
                      <Button size="xs" variant="ghost" icon aria-label={`Remove row ${index + 1}`} onPress={() => remove(row.key)}>
                        <TrashBin />
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {dirty && problems.length > 0 && (
            <div className="border-t border-line p-4">
              <ul role="alert" className="list-disc space-y-0.5 pl-5 text-xs text-danger-ink">
                {problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            </div>
          )}
        </Panel>
      )}
      <SaveBar
        dirty={dirty}
        pending={save.isPending}
        error={save.error?.message}
        message={problems.length ? `${count(problems.length)} ${problems.length === 1 ? "problem" : "problems"} to fix` : undefined}
        onSave={submit}
        onDiscard={() => {
          setEdited(null);
          save.reset();
        }}
      />
      <RatingLevelsImportDialog open={importing} onOpenChange={setImporting} reviewer={reviewer} />
      <ReviewerDialog {...dialog} />
    </>
  );
}
