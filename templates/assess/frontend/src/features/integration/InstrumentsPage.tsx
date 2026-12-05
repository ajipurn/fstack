import { ArrowDown, ArrowUp, Layers, PencilToLine, Plus, TrashBin } from "@gravity-ui/icons";
import { useMemo, useState } from "react";
import { ago, count } from "../../lib/format";
import { Button, Chip, ConfirmDialog, Dialog, Empty, Field, Input, PageHeader, Panel, SaveBar, Segmented, Select, Skeleton, Switch, Textarea, Tooltip } from "../../ui";
import { Problems } from "../narratives/parts";
import { useAsReviewer, type As } from "../narratives/reviewer";
import { ReviewerButton, ReviewerDialog } from "../narratives/ReviewerDialog";
import { useInstruments, useSaveInstruments, useSaveSource, useSource } from "./hooks";
import { bands, blankDraft, changed, checkAll, checkDraft, KIND_HINT, MAX_INSTRUMENTS, move, SCOPE_HINT, toDrafts, toInput, type InstrumentDraft } from "./instruments";
import { KIND_LABEL, SCOPE_LABEL, switchText } from "./labels";
import type { Kind, RatingSource, Scope } from "./types";

/**
 * Configure → Instruments: the assessment instruments whose results integration weighs into
 * each key action's mark and each competency's rating, in order (the last takes the rest of
 * each weight set); and where participants' ratings come from.
 */
export function InstrumentsPage() {
  const instruments = useInstruments();
  const save = useSaveInstruments();
  const { reviewer, as, change, dialog } = useAsReviewer();
  const [edited, setEdited] = useState<InstrumentDraft[] | null>(null);
  const [editing, setEditing] = useState<InstrumentDraft | null>(null);
  const saved = useMemo(() => instruments.data ?? [], [instruments.data]);
  const base = useMemo(() => toDrafts(saved), [saved]);
  const rows = edited ?? base;
  const dirty = edited !== null && changed(edited, saved);
  const problems = checkAll(rows);
  const latest = saved.reduce<string | null>((at, item) => (item.updated_at && (!at || item.updated_at > at) ? item.updated_at : at), null);
  const by = saved.find((item) => item.updated_at === latest)?.updated_by;

  const update = (key: string, patch: Partial<InstrumentDraft>) => setEdited(rows.map((row) => (row.key === key ? { ...row, ...patch } : row)));
  const place = (draft: InstrumentDraft) =>
    setEdited(rows.some((row) => row.key === draft.key) ? rows.map((row) => (row.key === draft.key ? draft : row)) : [...rows, draft]);
  const submit = () => {
    if (problems.length) return;
    as((name) => save.mutate({ instruments: rows.map(toInput), reviewer: name }, { onSuccess: () => setEdited(null) }));
  };
  const add = () => setEditing(blankDraft());

  return (
    <>
      <PageHeader
        title="Instruments"
        description="The assessment instruments whose results are weighed into each key action's mark and each competency's rating. Their order is the order of every weight set: the last one takes the rest."
        actions={
          <>
            <ReviewerButton reviewer={reviewer} onPress={change} />
            <Button variant="primary" isDisabled={rows.length >= MAX_INSTRUMENTS} onPress={add}>
              <Plus /> Add an instrument
            </Button>
          </>
        }
      />
      <SourcePanel as={as} hasInstruments={saved.length > 0} />
      {instruments.isPending ? (
        <Skeleton className="h-64" />
      ) : instruments.isError ? (
        <Problems error={instruments.error} title="Can't read the instruments" />
      ) : !rows.length ? (
        <Panel>
          <Empty
            icon={<Layers />}
            title="No instruments yet"
            action={
              <Button onPress={add}>
                <Plus /> Add an instrument
              </Button>
            }
          >
            A simulation, an interview or a questionnaire: each gives results per key action (or per competency), as a colour, a level or a score.
          </Empty>
        </Panel>
      ) : (
        <Panel
          title={`${count(rows.length)} ${rows.length === 1 ? "instrument" : "instruments"}`}
          footer={latest ? <span>Last changed by {by} {ago(latest)}</span> : undefined}
        >
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col" className="w-0">
                    <span className="sr-only">Order</span>
                  </th>
                  <th scope="col">Instrument</th>
                  <th scope="col">Assesses</th>
                  <th scope="col">Result</th>
                  <th scope="col">Required</th>
                  <th scope="col" className="num">
                    Results
                  </th>
                  <th scope="col" className="w-0">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, index) => {
                  const input = toInput(row);
                  const held = row.participants > 0 && row.saved !== null;
                  return (
                    <tr key={row.key}>
                      <td className="w-0">
                        <span className="flex gap-0.5">
                          <Button size="xs" variant="ghost" icon aria-label={`Move ${input.code} up`} isDisabled={index === 0} onPress={() => setEdited(move(rows, index, -1))}>
                            <ArrowUp />
                          </Button>
                          <Button
                            size="xs"
                            variant="ghost"
                            icon
                            aria-label={`Move ${input.code} down`}
                            isDisabled={index === rows.length - 1}
                            onPress={() => setEdited(move(rows, index, 1))}
                          >
                            <ArrowDown />
                          </Button>
                        </span>
                      </td>
                      <td className="min-w-[12rem]">
                        <div className="font-medium text-ink">
                          {input.name || <span className="text-faint">No name</span>} <span className="mono text-xs font-normal text-muted">{input.code}</span>
                        </div>
                        {input.description && <div className="line-clamp-2 max-w-md text-xs text-muted">{input.description}</div>}
                        {checkDraft(row, rows).length > 0 && (
                          <Chip tone="danger" className="mt-1">
                            needs a fix
                          </Chip>
                        )}
                      </td>
                      <td className="text-ink-2">{SCOPE_LABEL[row.scope]}</td>
                      <td>
                        <div className="text-ink-2">{KIND_LABEL[row.kind]}</div>
                        {row.kind === "level" && <div className="text-xs whitespace-nowrap text-muted">{bands(input)}</div>}
                      </td>
                      <td>
                        <Switch aria-label={`${input.code || "Instrument"} is required`} checked={row.required} onChange={(required) => update(row.key, { required })} />
                      </td>
                      <td className="num text-ink-2">
                        {row.participants ? `${count(row.participants)} ${row.participants === 1 ? "participant" : "participants"}` : <span className="text-faint">none</span>}
                      </td>
                      <td className="w-0">
                        <span className="flex gap-0.5">
                          <Button size="xs" variant="ghost" onPress={() => setEditing(row)}>
                            <PencilToLine /> Edit
                          </Button>
                          {held ? (
                            <Tooltip content="It has results: delete their imports before removing it.">
                              <Button size="xs" variant="ghost" icon aria-label={`Remove ${input.code} (it has results)`} isDisabled>
                                <TrashBin />
                              </Button>
                            </Tooltip>
                          ) : (
                            <Button size="xs" variant="ghost" icon aria-label={`Remove ${input.code || "instrument"}`} onPress={() => setEdited(rows.filter((other) => other.key !== row.key))}>
                              <TrashBin />
                            </Button>
                          )}
                        </span>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="border-t border-line px-4 py-3 text-xs text-muted">
            A required instrument's missing result keeps the key action pending; an optional one's is left out, and its weight goes to the others (the mark is
            provisional).
          </p>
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
      <InstrumentDialog draft={editing} others={rows} onClose={() => setEditing(null)} onDone={place} />
      <ReviewerDialog {...dialog} />
    </>
  );
}

// ── one instrument ──────────────────────────────────────────────────────────

const SCOPES: { value: Scope; label: string; description: string }[] = (["key_action", "competency"] as const).map((value) => ({
  value,
  label: SCOPE_LABEL[value],
  description: SCOPE_HINT[value],
}));
const KINDS: { value: Kind; label: string; description: string }[] = (["colour", "level", "score"] as const).map((value) => ({
  value,
  label: KIND_LABEL[value],
  description: KIND_HINT[value],
}));
const BOUNDS: { key: "level_min" | "level_max" | "red_to" | "green_from"; label: string }[] = [
  { key: "level_min", label: "Lowest level" },
  { key: "level_max", label: "Highest level" },
  { key: "red_to", label: "Red up to" },
  { key: "green_from", label: "Green from" },
];

/** Adds or edits one instrument in the list: nothing is saved until the page's Save. */
function InstrumentDialog({
  draft,
  others,
  onClose,
  onDone,
}: {
  draft: InstrumentDraft | null;
  others: InstrumentDraft[];
  onClose: () => void;
  onDone: (draft: InstrumentDraft) => void;
}) {
  return (
    <Dialog
      open={!!draft}
      onOpenChange={(next) => !next && onClose()}
      width="34rem"
      title={draft?.saved ? `Edit ${draft.code}` : "Add an instrument"}
      description="Changes join the list's other unsaved changes: Save changes on the page keeps them."
    >
      {draft && <InstrumentForm key={draft.key} initial={draft} others={others} onCancel={onClose} onDone={(next) => {
            onDone(next);
            onClose();
          }} />}
    </Dialog>
  );
}

function InstrumentForm({
  initial,
  others,
  onCancel,
  onDone,
}: {
  initial: InstrumentDraft;
  others: InstrumentDraft[];
  onCancel: () => void;
  onDone: (draft: InstrumentDraft) => void;
}) {
  const [form, setForm] = useState(initial);
  const [tried, setTried] = useState(false);
  const problems = checkDraft(form, others);
  // While it holds results, the API keeps its code, scope and kind.
  const held = initial.participants > 0 && initial.saved !== null;
  const set = (patch: Partial<InstrumentDraft>) => setForm((current) => ({ ...current, ...patch }));
  const submit = () => {
    setTried(true);
    if (!problems.length) onDone(form);
  };
  return (
    <form
      className="grid grid-cols-2 gap-x-3 gap-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Field label="Code" hint={held ? "It has results: the code stays." : "Names its sheet in a results workbook."}>
        <Input
          autoFocus={!held}
          className="mono"
          value={form.code}
          maxLength={40}
          disabled={held}
          placeholder="SIM"
          onChange={(event) => set({ code: event.target.value.toUpperCase() })}
        />
      </Field>
      <Field label="Name">
        <Input value={form.name} maxLength={160} placeholder="Simulation" onChange={(event) => set({ name: event.target.value })} />
      </Field>
      <Field label="Description" className="col-span-2" hint="Optional.">
        <Textarea rows={2} value={form.description} maxLength={1000} onChange={(event) => set({ description: event.target.value })} />
      </Field>
      <Field label="Assesses" hint={held ? "It has results: this stays." : SCOPE_HINT[form.scope]}>
        <Select<Scope> value={form.scope} disabled={held} onChange={(scope) => set({ scope })} options={SCOPES} />
      </Field>
      <Field label="Result" hint={held ? "It has results: this stays." : KIND_HINT[form.kind]}>
        <Select<Kind> value={form.kind} disabled={held} onChange={(kind) => set({ kind })} options={KINDS} />
      </Field>
      {form.kind === "level" && (
        <div className="col-span-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
          {BOUNDS.map((bound) => (
            <Field key={bound.key} label={bound.label}>
              <Input type="number" step={1} value={form[bound.key]} onChange={(event) => set({ [bound.key]: event.target.value } as Partial<InstrumentDraft>)} />
            </Field>
          ))}
          <p className="col-span-2 text-xs text-muted sm:col-span-4">At or below “red up to” is red, at or above “green from” is green, yellow between.</p>
        </div>
      )}
      <div className="col-span-2">
        <Switch checked={form.required} onChange={(required) => set({ required })}>
          <span className="block font-medium text-ink">Required</span>
          <span className="block text-xs text-muted">
            {form.required ? "A missing result keeps the key action pending." : "A missing result is left out; its weight goes to the others."}
          </span>
        </Switch>
      </div>
      {tried && problems.length > 0 && (
        <ul role="alert" className="col-span-2 list-disc space-y-0.5 rounded-md bg-danger-soft py-3 pr-3.5 pl-8 text-xs text-danger-ink">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      <div className="col-span-2 flex justify-end gap-2">
        <Button onPress={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary">
          {initial.saved || others.some((other) => other.key === initial.key) ? "Done" : "Add"}
        </Button>
      </div>
    </form>
  );
}

// ── where ratings come from ─────────────────────────────────────────────────

const SOURCES: { value: RatingSource; label: string }[] = [
  { value: "import", label: "Imported final ratings" },
  { value: "integration", label: "Integration of instrument results" },
];

function SourcePanel({ as, hasInstruments }: { as: As; hasInstruments: boolean }) {
  const source = useSource();
  const saveSource = useSaveSource();
  const [asking, setAsking] = useState<RatingSource | null>(null);
  const current = source.data?.rating_source ?? "import";
  return (
    <Panel title="Ratings come from" className="mb-6">
      <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
        {source.isPending ? (
          <Skeleton className="h-8 w-80" />
        ) : source.isError ? (
          <Problems error={source.error} title="Can't read the rating source" />
        ) : (
          <>
            <Segmented<RatingSource> aria-label="Ratings come from" value={current} onChange={(next) => next !== current && setAsking(next)} options={SOURCES} />
            <p className="min-w-0 text-xs text-muted">
              {current === "integration"
                ? "Each participant's marks and ratings are computed from their instrument results with the weights and the rating lookup."
                : hasInstruments
                  ? "Ratings workbooks give the final ratings. Integration is still computed from instrument results, to look at."
                  : "Ratings workbooks give the final ratings. Add instruments to compute them from instrument results instead."}
            </p>
          </>
        )}
      </div>
      <ConfirmDialog
        open={!!asking && !!source.data}
        onOpenChange={(next) => !next && setAsking(null)}
        title={asking === "integration" ? "Compute ratings from instrument results?" : "Use imported final ratings?"}
        description={asking && source.data ? switchText(source.data, asking) : undefined}
        confirmLabel="Switch"
        destructive
        pending={saveSource.isPending}
        onConfirm={() => {
          const to = asking;
          if (to) as((name) => saveSource.mutate({ rating_source: to, reviewer: name }, { onSuccess: () => setAsking(null) }));
        }}
      />
    </Panel>
  );
}
