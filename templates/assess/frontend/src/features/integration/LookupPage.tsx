import { ArrowRotateLeft, BookOpen, LayoutCells, Sliders } from "@gravity-ui/icons";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { ago, count } from "../../lib/format";
import { Button, buttonClass, Chip, cn, ConfirmDialog, Empty, PageHeader, Panel, SaveBar, Select, Skeleton, Tabs } from "../../ui";
import { useLibrary, useRatingLevels } from "../narratives/hooks";
import { Problems } from "../narratives/parts";
import { useAsReviewer } from "../narratives/reviewer";
import { ReviewerButton, ReviewerDialog } from "../narratives/ReviewerDialog";
import { useFillLookup, useLookup, useSaveLookup } from "./hooks";
import { combinations, comboKey, lookupCounts, missing, sameMap, toMap, toRows, type Combination } from "./lookup";

const NONE = "none";

/**
 * Configure → Rating lookup: the rating a competency gets for how many of its key actions are
 * red, yellow and green, for each number of key actions. A combination without a rating
 * leaves the competency unrated (its participant pending).
 */
export function LookupPage() {
  const lookup = useLookup();
  const levels = useRatingLevels();
  const library = useLibrary();
  const save = useSaveLookup();
  const fill = useFillLookup();
  const { reviewer, as, change, dialog } = useAsReviewer();
  const [edited, setEdited] = useState<Map<string, number> | null>(null);
  const [picked, setPicked] = useState<string>("");
  const [resetting, setResetting] = useState(false);
  const saved = useMemo(() => toMap(lookup.data?.rows ?? []), [lookup.data]);
  const map = edited ?? saved;
  const dirty = edited !== null && !sameMap(edited, saved);
  const counts = lookupCounts(lookup.data);
  const current = counts.find((n) => String(n) === picked) ?? counts[0];
  const labels = new Map((levels.data ?? []).map((level) => [level.score, level.label]));
  const scores = lookup.data?.scores ?? [];
  const options = [
    { value: NONE, label: "No rating" },
    ...scores.map((score) => ({ value: String(score), label: labels.get(score) ? `${labels.get(score)} (${score})` : `Score ${score}` })),
  ];
  const libraryCounts = new Set(lookup.data?.counts ?? []);
  const rows = lookup.data?.rows ?? [];
  const latest = rows.reduce<string | null>((at, row) => (row.updated_at && (!at || row.updated_at > at) ? row.updated_at : at), null);
  const by = rows.find((row) => row.updated_at === latest)?.updated_by;

  const setRating = (n: number, combo: Combination, value: string) => {
    const next = new Map(map);
    if (value === NONE) next.delete(comboKey(n, combo));
    else next.set(comboKey(n, combo), Number(value));
    setEdited(next);
  };
  const submit = () => as((name) => save.mutate({ rows: toRows(map), reviewer: name }, { onSuccess: () => setEdited(null) }));
  const fillEmpty = () => as((name) => fill.mutate({ counts, overwrite: false, reviewer: name }));
  const reset = () =>
    current !== undefined && as((name) => fill.mutate({ counts: [current], overwrite: true, reviewer: name }, { onSuccess: () => setResetting(false) }));

  const header = (
    <PageHeader
      title="Rating lookup"
      description="The rating a competency gets for how many of its key actions are red, yellow and green, for each number of key actions it has. A combination without a rating leaves the competency unrated, and its participant pending."
      actions={
        <>
          <ReviewerButton reviewer={reviewer} onPress={change} />
          <Button
            variant="primary"
            isDisabled={dirty || !counts.length || !scores.length}
            pending={fill.isPending && !resetting}
            onPress={fillEmpty}
          >
            <LayoutCells /> Fill empty from rule
          </Button>
        </>
      }
    />
  );

  if (lookup.isPending) {
    return (
      <>
        {header}
        <Skeleton className="h-96" />
      </>
    );
  }
  if (lookup.isError) {
    return (
      <>
        {header}
        <Problems error={lookup.error} title="Can't read the rating lookup" />
      </>
    );
  }

  return (
    <>
      {header}
      {dirty && <p className="-mt-3 mb-4 text-xs text-muted">Save or discard your changes to fill from the rule.</p>}
      {!scores.length ? (
        <Panel>
          <Empty
            icon={<Sliders />}
            title="Set the rating levels first"
            action={
              <Link to="/configure/rating-levels" className={buttonClass({ variant: "primary" })}>
                Open the rating levels
              </Link>
            }
          >
            The lookup gives each combination one of their scores.
          </Empty>
        </Panel>
      ) : current === undefined ? (
        <Panel>
          <Empty
            icon={<BookOpen />}
            title={library.data && !library.data.levels.length ? "Import the narrative library first" : "No competency has key actions yet"}
            action={
              <Link to="/configure/narrative-library" className={buttonClass({ variant: "primary" })}>
                Open the narrative library
              </Link>
            }
          >
            The lookup has a tab for each number of key actions the library's competencies have.
          </Empty>
        </Panel>
      ) : (
        <Tabs<string>
          aria-label="Key actions per competency"
          size="sm"
          value={String(current)}
          onChange={setPicked}
          tabs={counts.map((n) => {
            const empty = missing(map, n);
            return {
              value: String(n),
              label: (
                <>
                  {n} key {n === 1 ? "action" : "actions"}
                  {empty > 0 && <span className="text-warn-ink"> · {count(empty)} empty</span>}
                </>
              ),
            };
          })}
          actions={
            <Button size="sm" variant="ghost" isDisabled={dirty} onPress={() => setResetting(true)}>
              <ArrowRotateLeft /> Reset to the rule…
            </Button>
          }
        >
          <Panel
            title={
              <span>
                Competencies with {current} key {current === 1 ? "action" : "actions"}
                {!libraryCounts.has(current) && (
                  <Chip outline className="ml-2">
                    none in the library
                  </Chip>
                )}
              </span>
            }
            footer={latest ? <span>Last changed by {by} {ago(latest)}</span> : undefined}
          >
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">Key actions</th>
                    <th scope="col" className="num">
                      Red
                    </th>
                    <th scope="col" className="num">
                      Yellow
                    </th>
                    <th scope="col" className="num">
                      Green
                    </th>
                    <th scope="col" className="w-[16rem]">
                      Rating
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {combinations(current).map((combo) => {
                    const key = comboKey(current, combo);
                    const rating = map.get(key);
                    const said = `${combo.red} red, ${combo.yellow} yellow, ${combo.green} green`;
                    return (
                      <tr key={key} data-empty={rating === undefined || undefined}>
                        <td>
                          <Pattern combo={combo} />
                        </td>
                        <td className="num text-ink-2">{combo.red}</td>
                        <td className="num text-ink-2">{combo.yellow}</td>
                        <td className="num text-ink-2">{combo.green}</td>
                        <td className="w-[16rem]">
                          <div className={cn("rounded-md", rating === undefined && "ring-1 ring-warn")}>
                            <Select
                              size="sm"
                              aria-label={`Rating for ${said}`}
                              value={rating === undefined ? NONE : String(rating)}
                              onChange={(value) => setRating(current, combo, value)}
                              options={options}
                            />
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Panel>
        </Tabs>
      )}
      <ConfirmDialog
        open={resetting}
        onOpenChange={(next) => !next && setResetting(false)}
        title={`Set every rating of ${current ?? ""} key actions from the rule?`}
        description="Each combination gets the rating level the rule places it on: (green − red) ÷ key actions, from −1 to 1, spread over the levels in order. Ratings set by hand for this count are replaced."
        confirmLabel="Reset from the rule"
        destructive
        pending={fill.isPending}
        onConfirm={reset}
      />
      <SaveBar
        dirty={dirty}
        pending={save.isPending}
        error={save.error?.message}
        onSave={submit}
        onDiscard={() => {
          setEdited(null);
          save.reset();
        }}
      />
      <ReviewerDialog {...dialog} />
    </>
  );
}

const DOT = { red: "bg-danger", yellow: "bg-warn", green: "bg-ok" } as const;

/** The combination as a row of coloured dots, reddest first. */
function Pattern({ combo }: { combo: Combination }) {
  const dots = [...Array<"red">(combo.red).fill("red"), ...Array<"yellow">(combo.yellow).fill("yellow"), ...Array<"green">(combo.green).fill("green")];
  return (
    <span role="img" aria-label={`${combo.red} red, ${combo.yellow} yellow, ${combo.green} green`} className="inline-flex flex-wrap gap-1">
      {dots.map((colour, index) => (
        <span key={index} className={cn("size-2.5 rounded-full", DOT[colour])} />
      ))}
    </span>
  );
}
