import { Person } from "@gravity-ui/icons";
import { useState, type FormEvent } from "react";
import { Button, Dialog, Field, Input } from "../../ui";
import { cleanReviewer, MAX_REVIEWER } from "./reviewer";

/** Asks for the reviewer's name (useAsReviewer's `dialog`). */
export function ReviewerDialog({
  open,
  current,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  current: string;
  onOpenChange: (open: boolean) => void;
  onSave: (name: string) => void;
}) {
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      width="26rem"
      title="Who is reviewing?"
      description="Imports, edits and approvals record this name. It stays in this browser."
    >
      {open && <ReviewerForm current={current} onSave={onSave} onCancel={() => onOpenChange(false)} />}
    </Dialog>
  );
}

function ReviewerForm({ current, onSave, onCancel }: { current: string; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(current);
  const ready = cleanReviewer(name).length > 0;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (ready) onSave(name);
  };
  return (
    <form onSubmit={submit} className="space-y-4">
      <Field label="Your name">
        <Input autoFocus value={name} maxLength={MAX_REVIEWER} placeholder="Jordan Lee" onChange={(event) => setName(event.target.value)} />
      </Field>
      <div className="flex justify-end gap-2">
        <Button onPress={onCancel}>Cancel</Button>
        <Button type="submit" variant="primary" isDisabled={!ready}>
          Continue
        </Button>
      </div>
    </form>
  );
}

/** "Reviewing as …" in a page header: who the writes are recorded as, and a way to change it. */
export function ReviewerButton({ reviewer, onPress }: { reviewer: string; onPress: () => void }) {
  return (
    <Button variant="ghost" onPress={onPress} aria-label={reviewer ? `Reviewing as ${reviewer}. Change` : "Set your reviewer name"}>
      <Person />
      <span className="max-w-[10rem] truncate">{reviewer || "Set your name"}</span>
    </Button>
  );
}
