import type { PromptSaveState, PromptTemplate } from "@/components/pui/blocks/prompt-studio/prompt-studio";
import { useCallback, useEffect, useRef, useState } from "react";
import { errorMessage } from "../../lib/api";
import { useSaveDraft } from "../../lib/hooks";
import { keys, queryClient } from "../../lib/query";
import type { PromptDetail, PromptVersion } from "../../lib/types";

type Body = { system: string; user_template: string; note: string };
/** This tab's edits to one draft: what it last saved, at which revision, and what it holds now. */
type Edits = { id: string; revision: number; saved: string; latest: Body };
type Status = { id: string; state: PromptSaveState; error: string };

const bodyOf = (v: PromptVersion): Body => ({ system: v.system, user_template: v.user_template, note: v.note });
const clean = (edits: Edits) => JSON.stringify(edits.latest) === edits.saved;

/**
 * The prompt's draft autosave: debounced, locked on the draft's `revision`, flushed before a run
 * or a publish and when the page goes, and a guard against closing the tab while edits are unsaved.
 * Follows whichever draft the prompt has; edits to one that is gone are never saved over another.
 */
export function useDraft(promptKey: string, draft: PromptVersion | undefined) {
  const { mutateAsync: save } = useSaveDraft(promptKey);
  const edits = useRef<Edits | null>(null);
  const inflight = useRef<Promise<void> | null>(null);
  const [status, setStatus] = useState<Status>({ id: "", state: "saved", error: "" });
  const draftId = draft?.id;

  /** Saves this tab's edits to the current draft. Resolves to the draft's revision after them,
   * or undefined when this tab has saved nothing to it (the draft's own revision then holds). */
  const flush = useCallback(async (): Promise<number | undefined> => {
    for (;;) {
      const mine = edits.current;
      if (!mine || mine.id !== draftId) return undefined;
      if (clean(mine)) {
        setStatus({ id: mine.id, state: "saved", error: "" });
        return mine.revision;
      }
      if (inflight.current) {
        await inflight.current;
        continue;
      }
      const snapshot = mine.latest;
      setStatus({ id: mine.id, state: "saving", error: "" });
      inflight.current = save({ ...snapshot, revision: mine.revision })
        .then((version) => {
          mine.revision = version.revision;
          mine.saved = JSON.stringify(snapshot);
          queryClient.setQueryData<PromptDetail>(keys.prompt(promptKey), (p) =>
            p ? { ...p, versions: p.versions.map((v) => (v.id === version.id ? { ...v, ...version } : v)) } : p,
          );
        })
        .finally(() => {
          inflight.current = null;
        });
      try {
        await inflight.current;
      } catch (e) {
        setStatus({ id: mine.id, state: "error", error: errorMessage(e) });
        throw e;
      }
    }
  }, [draftId, promptKey, save]);

  const change = useCallback(
    (template: PromptTemplate) => {
      if (!draft) return;
      if (edits.current?.id !== draft.id) {
        edits.current = { id: draft.id, revision: draft.revision, saved: JSON.stringify(bodyOf(draft)), latest: bodyOf(draft) };
      }
      edits.current.latest = { ...edits.current.latest, system: template.system, user_template: template.user };
      setStatus({ id: draft.id, state: "unsaved", error: "" });
    },
    [draft],
  );

  /** Drops unsaved edits: the draft is being discarded. */
  const forget = useCallback(() => {
    edits.current = null;
  }, []);

  useEffect(() => {
    if (status.state !== "unsaved") return;
    const timer = setTimeout(() => void flush().catch(() => {}), 800);
    return () => clearTimeout(timer);
  }, [status, flush]);

  // Leaving the page (or the draft) saves what the debounce hasn't yet.
  useEffect(() => () => void flush().catch(() => {}), [flush]);

  useEffect(() => {
    const guard = (e: BeforeUnloadEvent) => {
      if (edits.current && !clean(edits.current)) e.preventDefault();
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, []);

  const current = status.id === draftId ? status : { state: "saved" as const, error: "" };
  return { state: current.state, error: current.error, change, flush, forget };
}
