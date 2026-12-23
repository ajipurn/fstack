import { Button, IconButton } from "@/components/pui/button/button";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { Input } from "@/components/pui/input/input";
import { Select } from "@/components/pui/select/select";
import { Tooltip } from "@/components/pui/tooltip/tooltip";
import { useState } from "react";
import { useCan } from "../../app/session";
import { errorMessage } from "../../lib/api";
import { usePrompts } from "../../lib/hooks";
import { Field } from "../../ui";
import { Plus, Xmark } from "../../ui/icons";
import { checkProblem, KINDS } from "./checks";
import { useSaveEval } from "./hooks";
import type { Check, Eval } from "./types";

const MAX_CHECKS = 10;
const kindOptions = (Object.keys(KINDS) as Check["kind"][]).map((kind) => ({ value: kind, label: KINDS[kind].label }));

/** A new eval (`item` null), or an eval's name, description and checks. Mount it to open it. */
export function EvalDialog({ item, onClose, onSaved }: { item: Eval | null; onClose: () => void; onSaved?: (saved: Eval) => void }) {
  const canViewPrompts = useCan("prompts.view");
  const prompts = usePrompts(!item && canViewPrompts);
  const save = useSaveEval();
  const [name, setName] = useState(item?.name ?? "");
  const [description, setDescription] = useState(item?.description ?? "");
  const [promptKey, setPromptKey] = useState("");
  // Each with a key of its own: a row keeps its field when one above it goes.
  const [checks, setChecks] = useState(() => (item?.checks ?? [{ kind: "contains", value: "" } as Check]).map((check, key) => ({ key, check })));
  const [tried, setTried] = useState(false);
  const ready = !!name.trim() && !!(item || promptKey) && !checks.some(({ check }) => checkProblem(check));

  const setCheck = (key: number, check: Check) => setChecks((was) => was.map((row) => (row.key === key ? { key, check } : row)));

  function submit() {
    setTried(true);
    if (!ready || save.isPending) return;
    const body = {
      name: name.trim(),
      description: description.trim(),
      checks: checks.map(({ check }) => (KINDS[check.kind].value ? check : { ...check, value: "" })),
    };
    save.mutate(item ? { ...body, id: item.id, revision: item.revision } : { ...body, prompt_key: promptKey }, {
      onSuccess: (saved) => {
        onClose();
        onSaved?.(saved);
      },
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={item ? "Edit eval" : "New eval"}
        description={item ? "Runs keep the checks they started with." : "Cases to try a prompt on, and what makes an answer pass."}
        width="38rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" loading={save.isPending} onClick={submit}>
              {item ? "Save eval" : "Create eval"}
            </Button>
          </>
        }
      >
        <div className="grid items-start gap-x-3 gap-y-4">
          <Input
            size="sm"
            label="Name"
            autoFocus
            maxLength={160}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Invoice totals"
            error={tried && !name.trim() ? "Give it a name." : undefined}
          />
          {!item && (
            <Select
              size="sm"
              label="Prompt"
              value={promptKey}
              onValueChange={setPromptKey}
              placeholder="Choose a prompt"
              disabled={!canViewPrompts}
              description={canViewPrompts ? undefined : "Your role can't see prompts: an eval needs one."}
              options={(prompts.data ?? []).map((prompt) => ({ value: prompt.key, label: prompt.name, description: prompt.key }))}
              error={tried && !promptKey ? "Choose the prompt to try." : undefined}
            />
          )}
          <Input size="sm" label="Description" maxLength={500} value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Optional" />
          <Field label="An answer passes when" hint="It has to pass every check.">
            <div className="space-y-3">
              {checks.map(({ key, check }, n) => (
                <CheckRow
                  key={key}
                  n={n + 1}
                  check={check}
                  error={tried ? checkProblem(check) : undefined}
                  onChange={(next) => setCheck(key, next)}
                  onRemove={() => setChecks((was) => was.filter((row) => row.key !== key))}
                />
              ))}
              {checks.length < MAX_CHECKS && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => setChecks((was) => [...was, { key: Math.max(-1, ...was.map((row) => row.key)) + 1, check: { kind: "judge", value: "" } }])}
                >
                  <Plus /> Add check
                </Button>
              )}
            </div>
          </Field>
          {save.isError && (
            <p role="alert" className="text-xs text-danger-ink">
              {errorMessage(save.error)}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function CheckRow({
  n,
  check,
  error,
  onChange,
  onRemove,
}: {
  n: number;
  check: Check;
  error?: string;
  onChange: (check: Check) => void;
  onRemove: () => void;
}) {
  const { about, value } = KINDS[check.kind];
  return (
    <div className="space-y-2">
      <div className="flex items-center gap-2">
        <Select
          size="sm"
          label={`Check ${n}`}
          hideLabel
          rootClassName="min-w-0 flex-1"
          value={check.kind}
          onValueChange={(kind) => onChange({ ...check, kind: kind as Check["kind"] })}
          options={kindOptions}
        />
        <Tooltip content="Remove">
          <IconButton size="sm" variant="ghost" aria-label={`Remove check ${n}`} onClick={onRemove}>
            <Xmark />
          </IconButton>
        </Tooltip>
      </div>
      {value ? (
        <Input
          size="sm"
          label={`${value.label} of check ${n}`}
          hideLabel
          maxLength={2000}
          value={check.value}
          onChange={(e) => onChange({ ...check, value: e.target.value })}
          placeholder={value.placeholder}
          description={error ? undefined : about}
          error={error}
        />
      ) : (
        <p className="text-xs text-muted">{about}</p>
      )}
    </div>
  );
}
