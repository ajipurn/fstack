import { ArrowRotateLeft, BookOpen, Layers, Plus, TriangleExclamation } from "@gravity-ui/icons";
import { useMemo, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { ago } from "../../lib/format";
import { Button, buttonClass, Card, Empty, Field, Input, PageHeader, Panel, SaveBar, SectionHeader, Segmented, Select, Skeleton } from "../../ui";
import { useLibrary } from "../narratives/hooks";
import { Problems } from "../narratives/parts";
import { useAsReviewer, type As } from "../narratives/reviewer";
import { ReviewerButton, ReviewerDialog } from "../narratives/ReviewerDialog";
import { isConflict, useLevelWeights, useSaveLevel } from "./hooks";
import type { FrameworkCompetency, InstrumentBrief, LevelWeights } from "./types";
import { WeightBars, WeightSummary } from "./WeightBars";
import { changed, codesOf, effective, even, problems, toBody, toDraft, type LevelDraft, type SetDraft } from "./weights";

/**
 * Configure → Weights: per level, the colour value and neutral band, and how much each
 * instrument counts towards a key action's score: the default set, a competency's own set,
 * or a key action's own. A key action uses its own set, else its competency's, else the
 * default. One save for the whole level.
 */
export function WeightsPage() {
  const library = useLibrary();
  const [params, setParams] = useSearchParams();
  const { reviewer, as, change, dialog } = useAsReviewer();
  const levels = useMemo(() => library.data?.levels.map((entry) => entry.level) ?? [], [library.data]);
  const level = levels.find((name) => name === params.get("level")) ?? levels[0] ?? "";

  return (
    <>
      <PageHeader
        title="Weights"
        description="How much each instrument counts towards a key action's score, per level. A key action uses its own set, else its competency's, else the level's default set. Every set adds up to 100%."
        actions={<ReviewerButton reviewer={reviewer} onPress={change} />}
      />
      {library.isPending ? (
        <Skeleton className="h-96" />
      ) : library.isError ? (
        <Problems error={library.error} title="Can't read the library" />
      ) : !levels.length ? (
        <Panel>
          <Empty
            icon={<BookOpen />}
            title="Import the narrative library first"
            action={
              <Link to="/configure/narrative-library" className={buttonClass({ variant: "primary" })}>
                Open the narrative library
              </Link>
            }
          >
            Weights are set per level, for its competencies and key actions.
          </Empty>
        </Panel>
      ) : (
        <LevelEditor key={level} level={level} levels={levels} onLevel={(next) => setParams({ level: next }, { replace: true })} as={as} />
      )}
      <ReviewerDialog {...dialog} />
    </>
  );
}

function LevelEditor({ level, levels, onLevel, as }: { level: string; levels: string[]; onLevel: (level: string) => void; as: As }) {
  const query = useLevelWeights(level);
  const save = useSaveLevel(level);
  const [edited, setEdited] = useState<LevelDraft | null>(null);
  const data = query.data;
  const base = useMemo(() => (data ? toDraft(data) : null), [data]);
  const draft = edited ?? base;
  const dirty = !!edited && !!data && changed(edited, data);
  const issues = draft ? problems(draft) : [];
  const conflict = isConflict(save.error);

  const update = (next: Partial<LevelDraft>) => draft && setEdited({ ...draft, ...next });
  const submit = () => {
    if (!draft || !data || issues.length) return;
    const body = toBody(draft, codesOf(data), data.framework);
    as((name) => save.mutate({ ...body, revision: draft.revision, reviewer: name }, { onSuccess: () => setEdited(null) }));
  };
  const reload = () => {
    setEdited(null);
    save.reset();
    void query.refetch();
  };

  const picker =
    levels.length > 1 ? (
      <div className="mb-4 w-56">
        <Select
          size="sm"
          aria-label="Level"
          value={level}
          disabled={dirty}
          onChange={onLevel}
          options={levels.map((value) => ({ value, label: value }))}
        />
        {dirty && <p className="hint">Save or discard this level's changes to switch.</p>}
      </div>
    ) : null;

  if (query.isPending) {
    return (
      <>
        {picker}
        <Skeleton className="h-96" />
      </>
    );
  }
  if (query.isError || !data || !draft) {
    return (
      <>
        {picker}
        <Problems error={query.error} title="Can't read the level's weights" />
      </>
    );
  }
  if (!data.instruments.length) {
    return (
      <>
        {picker}
        <Panel>
          <Empty
            icon={<Layers />}
            title="Add the instruments first"
            action={
              <Link to="/configure/instruments" className={buttonClass({ variant: "primary" })}>
                Open the instruments
              </Link>
            }
          >
            A weight set says how much each instrument counts.
          </Empty>
        </Panel>
      </>
    );
  }

  const instruments = data.instruments;
  return (
    <>
      {picker}
      {conflict && (
        <Card role="alert" className="mb-4 flex flex-wrap items-center justify-between gap-3 px-4 py-3">
          <span className="flex min-w-0 items-start gap-2 text-sm text-ink-2">
            <TriangleExclamation className="mt-0.5 size-3.5 shrink-0 text-warn" aria-hidden="true" />
            <span>{save.error?.message}</span>
          </span>
          <Button size="sm" onPress={reload}>
            <ArrowRotateLeft /> Reload, dropping my changes
          </Button>
        </Card>
      )}

      <Panel title="Scoring" className="mb-6" footer={data.updated_at ? <span>Last saved by {data.updated_by} {ago(data.updated_at)} · rule {data.rule}</span> : <span>Not saved yet · rule {data.rule}</span>}>
        <div className="grid gap-4 p-4 sm:grid-cols-2">
          <Field label="Colour value" hint="A green result gives + this many points, a red one − this, yellow 0. A score instrument gives its score (−1 to 1).">
            <Input type="number" step={0.05} min={0.05} max={1} value={draft.colour_value} invalid={issues.some((issue) => issue.startsWith("The colour"))} onChange={(event) => update({ colour_value: event.target.value })} />
          </Field>
          <Field label="Neutral band" hint="A key action whose score is within ± this is yellow; above it green, below it red.">
            <Input type="number" step={0.05} min={0} max={1} value={draft.neutral_band} invalid={issues.some((issue) => issue.startsWith("The neutral"))} onChange={(event) => update({ neutral_band: event.target.value })} />
          </Field>
          {issues.length > 0 && (
            <ul role="alert" className="list-disc space-y-0.5 pl-5 text-xs text-danger-ink sm:col-span-2">
              {issues.map((issue) => (
                <li key={issue}>{issue}</li>
              ))}
            </ul>
          )}
        </div>
      </Panel>

      <Panel
        title="Default set"
        className="mb-6"
        actions={
          draft.default ? undefined : (
            <Button size="sm" onPress={() => update({ default: even(instruments.length) })}>
              <Plus /> Add the default set
            </Button>
          )
        }
      >
        <div className="p-4">
          {draft.default ? (
            <WeightBars instruments={instruments} values={draft.default} label="Default set" onChange={(values) => update({ default: values })} />
          ) : (
            <p className="text-sm text-muted">No default set yet: a key action without a set of its own (or of its competency) stays pending.</p>
          )}
        </div>
      </Panel>

      <SectionHeader title="Competencies" />
      <p className="mb-3 text-xs text-muted">A competency uses the default set or a set of its own; a key action its competency's, or a set of its own.</p>
      <div className="space-y-4">
        {data.framework.map((competency) => (
          <CompetencyWeights key={competency.code} competency={competency} instruments={instruments} draft={draft} onChange={update} />
        ))}
      </div>

      <SaveBar
        dirty={dirty}
        pending={save.isPending}
        error={save.error?.message}
        message={issues.length ? "Fix the scoring values to save" : undefined}
        onSave={submit}
        onDiscard={() => {
          setEdited(null);
          save.reset();
        }}
      />
    </>
  );
}

type Change = (next: Partial<LevelDraft>) => void;

/** A set turned on: its kept draft, else a copy of what it inherits, else an even split. */
function turnOn(kept: SetDraft | undefined, inherited: number[] | null, count: number): SetDraft {
  if (kept && kept.values.length === count) return { custom: true, values: kept.values };
  return { custom: true, values: inherited ? [...inherited] : even(count) };
}

/** A set turned off: kept in the draft (not saved) so turning it on again brings it back. */
const turnOff = (kept: SetDraft | undefined): SetDraft | null => (kept ? { ...kept, custom: false } : null);

function CompetencyWeights({
  competency,
  instruments,
  draft,
  onChange,
}: {
  competency: FrameworkCompetency;
  instruments: LevelWeights["instruments"];
  draft: LevelDraft;
  onChange: Change;
}) {
  const own = draft.competencies[competency.code];
  const custom = !!own?.custom;
  const setOwn = (next: SetDraft) => onChange({ competencies: { ...draft.competencies, [competency.code]: next } });
  return (
    <Panel
      title={
        <span>
          {competency.name} <span className="mono text-xs font-normal text-muted">{competency.code}</span>
        </span>
      }
      actions={
        <Segmented<"default" | "custom">
          size="sm"
          aria-label={`${competency.name}: weights`}
          value={custom ? "custom" : "default"}
          onChange={(value) => {
            const next = value === "custom" ? turnOn(own, draft.default, instruments.length) : turnOff(own);
            if (next) setOwn(next);
          }}
          options={[
            { value: "default", label: "Default" },
            { value: "custom", label: "Custom" },
          ]}
        />
      }
    >
      <div className="border-b border-line p-4">
        {custom && own ? (
          <WeightBars instruments={instruments} values={own.values} label={`${competency.code}'s set`} onChange={(values) => setOwn({ custom: true, values })} />
        ) : (
          <Inherited instruments={instruments} values={draft.default} label={`${competency.code}: the default set`} from="From the default set" />
        )}
      </div>
      {competency.key_actions.length > 0 ? (
        <ul aria-label={`${competency.name}: key actions`} className="divide-y divide-line">
          {competency.key_actions.map((action) => (
            <KeyActionWeights key={action.code} competency={competency.code} action={action} instruments={instruments} draft={draft} onChange={onChange} />
          ))}
        </ul>
      ) : (
        <p className="p-4 text-sm text-muted">No key actions.</p>
      )}
    </Panel>
  );
}

function KeyActionWeights({
  competency,
  action,
  instruments,
  draft,
  onChange,
}: {
  competency: string;
  action: { code: string; name: string };
  instruments: InstrumentBrief[];
  draft: LevelDraft;
  onChange: Change;
}) {
  const own = draft.key_actions[action.code];
  const custom = !!own?.custom;
  const inherited = effective(draft, competency);
  const setOwn = (next: SetDraft) => onChange({ key_actions: { ...draft.key_actions, [action.code]: next } });
  return (
    <li className="grid gap-x-6 gap-y-3 px-4 py-3.5 lg:grid-cols-[minmax(0,16rem)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2 lg:flex-col lg:justify-start">
        <div className="min-w-0">
          <div className="text-sm text-ink">{action.name}</div>
          <div className="mono text-2xs text-muted">{action.code}</div>
        </div>
        <Segmented<"competency" | "custom">
          size="sm"
          aria-label={`${action.code}: weights`}
          value={custom ? "custom" : "competency"}
          onChange={(value) => {
            const next = value === "custom" ? turnOn(own, inherited.values, instruments.length) : turnOff(own);
            if (next) setOwn(next);
          }}
          options={[
            { value: "competency", label: "Competency" },
            { value: "custom", label: "Custom" },
          ]}
        />
      </div>
      <div className="min-w-0 self-center">
        {custom && own ? (
          <WeightBars instruments={instruments} values={own.values} label={`${action.code}'s set`} onChange={(values) => setOwn({ custom: true, values })} />
        ) : (
          <Inherited
            instruments={instruments}
            values={inherited.values}
            label={`${action.code}: ${inherited.from === "competency" ? `${competency}'s set` : "the default set"}`}
            from={inherited.from === "competency" ? `From ${competency}'s set` : "From the default set"}
          />
        )}
      </div>
    </li>
  );
}

/** An inherited set, greyed and read-only; without a default set, why the key actions wait. */
function Inherited({ instruments, values, label, from }: { instruments: InstrumentBrief[]; values: number[] | null; label: string; from: string }) {
  if (!values) return <p className="text-sm text-muted">No default set yet: its key actions stay pending.</p>;
  return (
    <div className="space-y-1">
      <p className="text-2xs font-medium text-faint">{from}</p>
      <WeightSummary instruments={instruments} values={values} label={label} />
    </div>
  );
}
