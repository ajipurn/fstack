import { Button } from "@/components/pui/button/button";
import { Dialog, DialogContent } from "@/components/pui/dialog/dialog";
import { Input } from "@/components/pui/input/input";
import { Textarea } from "@/components/pui/textarea/textarea";
import { useRef, useState } from "react";
import { errorMessage } from "../../lib/api";
import { saveBlob } from "../../lib/download";
import { DetailSkeleton } from "../../ui";
import { ArrowDownToLine, ArrowUpFromLine } from "../../ui/icons";
import { templateCsv, usesExpected, variablesOf } from "./checks";
import { useEvalCase, useImportCases, useSaveCase } from "./hooks";
import type { Eval, EvalCase } from "./types";

/** A new case (`caseId` null), or one of the eval's: to edit, or only to read. */
export function CaseDialog({ item, caseId, canEdit, onClose }: { item: Eval; caseId: string | null; canEdit: boolean; onClose: () => void }) {
  const there = useEvalCase(item.id, caseId);
  if (caseId && !there.data) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent title="Case" width="38rem">
          {there.isError ? <p className="text-sm text-danger-ink">{errorMessage(there.error)}</p> : <DetailSkeleton />}
        </DialogContent>
      </Dialog>
    );
  }
  return <CaseForm item={item} there={there.data ?? null} canEdit={canEdit} onClose={onClose} />;
}

function CaseForm({ item, there, canEdit, onClose }: { item: Eval; there: EvalCase | null; canEdit: boolean; onClose: () => void }) {
  const save = useSaveCase(item.id);
  const names = variablesOf(item.prompt, there?.variables);
  const [name, setName] = useState(there?.name ?? "");
  const [variables, setVariables] = useState<Record<string, string>>(() => Object.fromEntries(names.map((key) => [key, there?.variables[key] ?? ""])));
  const [expected, setExpected] = useState(there?.expected ?? "");
  const needed = item.checks.some(usesExpected);

  const submit = () => save.mutate({ caseId: there?.id, name: name.trim(), variables, expected }, { onSuccess: onClose });

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title={!there ? "Add case" : canEdit ? "Edit case" : "Case"}
        description={there && canEdit ? "Runs keep the cases they started with." : undefined}
        width="38rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={onClose}>
              {canEdit ? "Cancel" : "Close"}
            </Button>
            {canEdit && (
              <Button size="sm" loading={save.isPending} onClick={submit}>
                {there ? "Save case" : "Add case"}
              </Button>
            )}
          </>
        }
      >
        <div className="grid items-start gap-x-3 gap-y-4">
          {names.map((key, n) => (
            <Textarea
              key={key}
              size="sm"
              label={key}
              rows={n === names.length - 1 ? 5 : 2}
              autoFocus={canEdit && n === 0}
              readOnly={!canEdit}
              maxLength={100_000}
              value={variables[key]}
              onChange={(e) => setVariables((was) => ({ ...was, [key]: e.target.value }))}
            />
          ))}
          {!names.length && <p className="text-xs text-muted">This prompt has no variables: every case asks the same.</p>}
          <Textarea
            size="sm"
            label="Expected answer"
            description={needed ? "The eval's checks compare the answer with it." : "Optional: none of the eval's checks needs it, and the judge reads it."}
            rows={3}
            readOnly={!canEdit}
            maxLength={100_000}
            value={expected}
            onChange={(e) => setExpected(e.target.value)}
          />
          <Input
            size="sm"
            label="Case name"
            readOnly={!canEdit}
            maxLength={160}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Optional: what is special about it"
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** Add the cases of a CSV file: what its columns are, an empty one to fill in, and what is off
 *  in the one picked. */
export function ImportDialog({ item, onClose }: { item: Eval; onClose: () => void }) {
  const add = useImportCases(item.id);
  const input = useRef<HTMLInputElement>(null);
  const variables = variablesOf(item.prompt);
  const columns = [...variables, "expected answer", "case name"];
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        title="Import cases"
        description="A CSV file with a case per row. Its first row names the columns."
        width="32rem"
        footer={
          <>
            <Button size="sm" variant="secondary" onClick={() => saveBlob(new Blob([templateCsv(variables)], { type: "text/csv" }), "cases.csv")}>
              <ArrowDownToLine /> Empty file
            </Button>
            <Button size="sm" loading={add.isPending} onClick={() => input.current?.click()}>
              <ArrowUpFromLine /> Choose file
            </Button>
          </>
        }
      >
        <div className="space-y-3 text-sm">
          <ul className="flex flex-wrap gap-1.5" aria-label="Columns">
            {columns.map((column) => (
              <li key={column} className="chip mono">
                {column}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted">
            <span className="mono">expected answer</span> and <span className="mono">case name</span> can be left out. The file's cases are added after the ones here: all of
            them, or none when something in it is off.
          </p>
          {add.isError && (
            <p role="alert" className="text-xs text-danger-ink">
              {errorMessage(add.error)}
            </p>
          )}
          <input
            ref={input}
            type="file"
            accept=".csv,text/csv"
            hidden
            aria-label="CSV file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = ""; // the same file, mended, can be picked again
              if (file) add.mutate(file, { onSuccess: onClose });
            }}
          />
        </div>
      </DialogContent>
    </Dialog>
  );
}
