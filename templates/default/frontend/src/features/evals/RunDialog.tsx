import { Button, IconButton } from "@/components/pui/button/button";
import type { Effort } from "@/components/pui/blocks/model-picker/model-picker";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { Select } from "@/components/pui/select/select";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useState } from "react";
import { useNavigate } from "react-router";
import { errorMessage } from "../../lib/api";
import { count } from "../../lib/format";
import type { Provider } from "../../lib/types";
import { CatalogModelPicker, Field, type ModelRef } from "../../ui";
import { Plus, Xmark } from "../../ui/icons";
import { versionLabel } from "./checks";
import { useStartEvalRun } from "./hooks";
import type { Eval } from "./types";

const MAX_CANDIDATES = 4;
type Row = { key: number; version: string; model: ModelRef; effort: Effort | null };

/** What a run compares, and who judges. It says how many model calls the run makes before it
 *  starts. `providers` are the enabled ones, one at least. */
export function RunDialog({ item, cases, providers, onClose }: { item: Eval; cases: number; providers: Provider[]; onClose: () => void }) {
  const { versions, active_version_id: active } = item.prompt;
  const first: ModelRef = { provider: providers[0].id, model: providers[0].models[0] ?? "" };
  const judged = item.checks.some((check) => check.kind === "judge");
  const start = useStartEvalRun(item.id);
  const navigate = useNavigate();
  // The version in use, then the draft that would replace it.
  const [rows, setRows] = useState<Row[]>(() =>
    versions
      .filter((version) => version.id === active || version.status === "draft")
      .sort((a, b) => Number(b.id === active) - Number(a.id === active))
      .map((version, key) => ({ key, version: version.id, model: first, effort: null })),
  );
  const [judge, setJudge] = useState<ModelRef>(first);

  const change = (next: (was: Row[]) => Row[]) => {
    setRows(next);
    start.reset(); // the error was about the candidates as they were
  };
  const patch = (key: number, part: Partial<Row>) => change((was) => was.map((row) => (row.key === key ? { ...row, ...part } : row)));
  const add = () =>
    change((was) => {
      const last = was.at(-1);
      return [...was, { version: versions[0].id, model: first, effort: null, ...last, key: (last?.key ?? -1) + 1 }];
    });

  const answers = cases * rows.length;
  const ready = rows.length > 0 && rows.every((row) => row.model.model.trim()) && (!judged || !!judge.model.trim());

  function submit() {
    if (!ready || start.isPending) return;
    start.mutate(
      {
        candidates: rows.map((row) => ({
          prompt_version_id: row.version,
          provider_id: row.model.provider,
          model: row.model.model.trim(),
          reasoning_effort: row.effort,
        })),
        judge: judged ? { provider_id: judge.provider, model: judge.model.trim() } : null,
      },
      { onSuccess: (run) => navigate(`/evals/${item.id}/runs/${run.id}`) },
    );
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Run eval"
        description="Every case is answered by each candidate, on the prompt's text as it is now."
        width="40rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" disabled={!ready} loading={start.isPending} onClick={submit}>
              Start run
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          {rows.map((row, n) => (
            <Field key={row.key} label={n ? `Candidate ${n + 1}` : "Candidate 1: the others are compared with it"}>
              <div className="flex items-center gap-2">
                <Select
                  label={`Version of candidate ${n + 1}`}
                  hideLabel
                  rootClassName="w-32 shrink-0"
                  value={row.version}
                  onValueChange={(version) => patch(row.key, { version })}
                  options={versions.map((version) => ({
                    value: version.id,
                    label: versionLabel({ version: version.version, draft: version.status === "draft" }),
                    description: version.id === active ? "active" : version.note,
                  }))}
                />
                <div className="min-w-0 flex-1">
                  <CatalogModelPicker
                    bare
                    label={`Model of candidate ${n + 1}`}
                    providers={providers}
                    value={row.model}
                    onValueChange={(model) => patch(row.key, { model })}
                    effort={row.effort}
                    onEffortChange={(effort) => patch(row.key, { effort })}
                  />
                </div>
                {rows.length > 1 && (
                  <Tooltip content="Remove">
                    <IconButton
                      size="sm"
                      variant="ghost"
                      aria-label={`Remove candidate ${n + 1}`}
                      onClick={() => change((was) => was.filter(({ key }) => key !== row.key))}
                    >
                      <Xmark />
                    </IconButton>
                  </Tooltip>
                )}
              </div>
            </Field>
          ))}
          {rows.length < MAX_CANDIDATES && (
            <div>
              <Button size="sm" variant="secondary" onClick={add}>
                <Plus /> Add candidate
              </Button>
            </div>
          )}
          {judged && (
            <Field label="Judge">
              <CatalogModelPicker bare label="Judge" providers={providers} value={judge} onValueChange={setJudge} />
            </Field>
          )}
          <p className="text-xs text-muted">
            {count(cases)} {cases === 1 ? "case" : "cases"} × {rows.length} {rows.length === 1 ? "candidate" : "candidates"}
            {judged ? `, each answer judged: about ${count(answers * 2)}` : `: about ${count(answers)}`} model calls.
          </p>
          {start.isError && (
            <p role="alert" className="text-xs text-danger-ink">
              {errorMessage(start.error)}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
