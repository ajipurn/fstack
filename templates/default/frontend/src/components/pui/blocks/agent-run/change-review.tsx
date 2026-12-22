import { isComposing } from "@ui-sdk/core";
import { groupIndex } from "../../lib/keyboard";
import { useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Button } from "../../button/button";
import { Input } from "../../input/input";
import { Icon } from "./icons";
import { useAutoHeight } from "./motion";
import { Swap } from "./swap";
import type { ChangedFile, ProposedChange } from "./types";
import styles from "./agent-run.module.css";

const basename = (path: string) => path.slice(path.lastIndexOf("/") + 1);

/** "+15 −1" with words for screen readers; the signs are decorative. */
export function DiffCount({ additions, deletions }: { additions: number; deletions: number }) {
  return (
    <span className={styles.diffCount}>
      {additions > 0 && (
        <span className={styles.add}>
          <span className={styles.srOnly}>{additions} added</span>
          <span aria-hidden="true">+{additions}</span>
        </span>
      )}
      {deletions > 0 && (
        <span className={styles.del}>
          <span className={styles.srOnly}>
            {additions > 0 ? ", " : ""}
            {deletions} removed
          </span>
          <span aria-hidden="true">−{deletions}</span>
        </span>
      )}
    </span>
  );
}

const count = (file: ChangedFile, type: "add" | "del") => file.lines.filter((l) => l.type === type).length;

/**
 * A proposed change: its summary, a compact unified diff with one tab per file, and, while it waits, the
 * decision footer. Every file shares one grid cell, so switching tabs only crossfades.
 */
export function ChangeReview({ change, waiting, onApprove, onReject }: { change: ProposedChange; waiting: boolean; onApprove: () => void; onReject: (reason: string) => void }) {
  const id = useId();
  const [tab, setTab] = useState(0);
  const tabs = useRef<(HTMLButtonElement | null)[]>([]);
  const outcome = change.outcome;

  const select = (i: number) => {
    const n = change.files.length;
    const next = (i + n) % n;
    setTab(next);
    tabs.current[next]?.focus();
  };
  const onTabKey = (e: KeyboardEvent) => {
    const next = groupIndex(e, tab, change.files.length);
    if (next < 0) return;
    e.preventDefault();
    select(next);
  };

  return (
    <div className={styles.changeBody}>
      <p className={styles.changeSummary}>{change.summary}</p>
      <div className={styles.diffCard}>
        <div>
          <div className={styles.fileTabs} role="tablist" aria-label="Changed files" onKeyDown={onTabKey}>
            {change.files.map((file, i) => (
              <button
                key={file.path}
                ref={(el) => {
                  tabs.current[i] = el;
                }}
                type="button"
                role="tab"
                id={`${id}-tab-${i}`}
                className={styles.fileTab}
                aria-selected={i === tab}
                aria-controls={`${id}-panel-${i}`}
                tabIndex={i === tab ? 0 : -1}
                title={file.path}
                onClick={() => setTab(i)}
              >
                <span className={styles.fileName}>{basename(file.path)}</span>
                <DiffCount additions={count(file, "add")} deletions={count(file, "del")} />
              </button>
            ))}
          </div>
          <div className={styles.panels}>
            {change.files.map((file, i) => (
              <div
                key={file.path}
                role="tabpanel"
                id={`${id}-panel-${i}`}
                aria-labelledby={`${id}-tab-${i}`}
                aria-label={file.path}
                className={styles.panel}
                data-active={i === tab || undefined}
                tabIndex={i === tab ? 0 : -1}
                inert={i !== tab || undefined}
              >
                <div className={styles.code}>
                  {file.lines.map((line, j) => (
                    <div key={j} className={styles.line} data-type={line.type}>
                      <span className={styles.num} aria-hidden="true">
                        {line.new ?? line.old}
                      </span>
                      <span className={styles.marker} aria-hidden="true">
                        {line.type === "add" ? "+" : line.type === "del" ? "−" : ""}
                      </span>
                      <code className={styles.src}>
                        {line.type !== "ctx" && <span className={styles.srOnly}>{line.type === "add" ? "Added: " : "Removed: "}</span>}
                        {line.text || " "}
                      </code>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </div>
        {waiting && <Decide onApprove={onApprove} onReject={onReject} />}
      </div>
      {outcome && (
        <p className={styles.verdict} data-tone={outcome.decision}>
          {outcome.decision === "approved" ? (
            <>
              <Icon name="check" size={14} stroke={2} />
              Approved by you
            </>
          ) : (
            <>
              <Icon name="x" size={14} stroke={2} />
              Sent back: <q>{outcome.reason}</q>
            </>
          )}
        </p>
      )}
    </div>
  );
}

/** Approve or Reject; Reject swaps in a short note in place while the footer height follows. */
function Decide({ onApprove, onReject }: { onApprove: () => void; onReject: (reason: string) => void }) {
  const [noting, setNoting] = useState(false);
  const [reason, setReason] = useState("");
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const rejectButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  useAutoHeight(outer, inner);

  useEffect(() => {
    if (noting) input.current?.focus();
    else if (returnFocus.current) {
      returnFocus.current = false;
      rejectButton.current?.focus();
    }
  }, [noting]);

  const cancel = () => {
    returnFocus.current = true;
    setNoting(false);
  };
  const send = (e: FormEvent) => {
    e.preventDefault();
    const note = reason.trim();
    if (note) onReject(note);
  };

  return (
    <div ref={outer} className={styles.autoHeight}>
      <div ref={inner} className={styles.decideStage}>
        <Swap swapKey={noting ? "note" : "decide"} className={styles.decideSwap}>
          {noting ? (
            <form className={styles.reasonForm} onSubmit={send}>
              <Input
                ref={input}
                label="What should change?"
                autoComplete="off"
                placeholder="For example, make the limit configurable"
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                onKeyDown={(e) => {
                  if (isComposing(e)) return;
                  if (e.key === "Escape") {
                    e.preventDefault();
                    cancel();
                  }
                }}
              />
              <div className={styles.decideActions}>
                <Button type="button" variant="ghost" size="sm" onClick={cancel}>
                  Cancel
                </Button>
                <Button variant="primary" size="sm" type="submit" disabled={!reason.trim()}>
                  Send back
                </Button>
              </div>
            </form>
          ) : (
            <div className={styles.decide}>
              <p className={styles.decideNote}>Nothing is written until you approve.</p>
              <div className={styles.decideActions}>
                <Button ref={rejectButton} type="button" variant="secondary" size="sm" onClick={() => setNoting(true)}>
                  Reject
                </Button>
                <Button type="button" variant="primary" size="sm" onClick={onApprove}>
                  Approve
                </Button>
              </div>
            </div>
          )}
        </Swap>
      </div>
    </div>
  );
}
