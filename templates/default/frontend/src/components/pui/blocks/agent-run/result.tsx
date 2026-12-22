import { useEffect, useMemo, useRef } from "react";
import { Button } from "../../button/button";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import { DiffCount } from "./change-review";
import { Brand, Icon } from "./icons";
import type { PullRequest, RunResult } from "./types";
import styles from "./agent-run.module.css";

/** Words per chunk, in order, cycling. The closing message reveals one chunk every 34ms. */
const CHUNK_WORDS = [4, 6, 3, 5, 7, 4, 5, 4, 6, 3, 5, 7];
const CHUNK_MS = 34;
const STREAM_DELAY_MS = 120;
const BLOCKS = 5;

export function chunk(text: string) {
  const words = text.split(" ");
  const out: string[] = [];
  for (let i = 0, c = 0; i < words.length; c++) {
    const n = CHUNK_WORDS[c % CHUNK_WORDS.length];
    const part = words.slice(i, i + n).join(" ");
    i += n;
    out.push(i < words.length ? `${part} ` : part);
  }
  return out;
}

/** The closing message, laid out in full up front; chunks only flip their opacity, so nothing reflows. */
function StreamedText({ text }: { text: string }) {
  const chunks = useMemo(() => chunk(text), [text]);
  const reduced = useReducedMotion();
  const ref = useRef<HTMLParagraphElement>(null);

  useEffect(() => {
    const spans = ref.current ? [...ref.current.children] : [];
    if (reduced) {
      for (const s of spans) s.setAttribute("data-shown", "true");
      return;
    }
    let shown = 0;
    let timer = window.setTimeout(function tick() {
      spans[shown++]?.setAttribute("data-shown", "true");
      if (shown < spans.length) timer = window.setTimeout(tick, CHUNK_MS);
    }, STREAM_DELAY_MS);
    return () => clearTimeout(timer);
  }, [chunks, reduced]);

  return (
    <p ref={ref} className={styles.summary}>
      {chunks.map((c, i) => (
        <span key={i} className={styles.chunk} data-shown="false">
          {c}
        </span>
      ))}
    </p>
  );
}

function DiffBar({ additions, deletions }: { additions: number; deletions: number }) {
  const total = additions + deletions;
  const add = total ? Math.round((additions / total) * BLOCKS) : 0;
  const del = total ? Math.max(deletions ? 1 : 0, BLOCKS - add) : 0;
  const kinds = [...Array(add).fill("add"), ...Array(Math.min(del, BLOCKS - add)).fill("del")];
  while (kinds.length < BLOCKS) kinds.push("none");
  return (
    <span className={styles.diffBar} aria-hidden="true">
      {kinds.map((k, i) => (
        <span key={i} data-kind={k} />
      ))}
    </span>
  );
}

export type PrState = { status: "idle" } | { status: "opening" } | { status: "opened"; pr: PullRequest } | { status: "failed" };

/** Opens the pull request: a spinner while it opens, then the number it got. */
function PrButton({ pr, onOpen }: { pr: PrState; onOpen: () => void }) {
  const opened = pr.status === "opened";
  return (
    <Button type="button" variant={opened ? "secondary" : "primary"} size="sm" loading={pr.status === "opening"} aria-disabled={opened || undefined} onClick={() => !opened && onOpen()}>
      <Brand name="github" className={styles.ghMark} />
      {opened ? `PR #${pr.pr.number} opened` : "Open pull request"}
    </Button>
  );
}

interface ResultProps {
  result: RunResult;
  /** A run that ended without its result: its summary alone, as an error when it failed. */
  ended?: "stopped" | "failed";
  pr: PrState;
  /** Without it there is no pull request button. */
  onOpenPullRequest?: () => void;
  /** Without it a stopped or failed run has no Run again button. */
  onRunAgain?: () => void;
}

export function Result({ result, ended, pr, onOpenPullRequest, onRunAgain }: ResultProps) {
  if (ended)
    return (
      <div className={styles.result}>
        {ended === "failed" ? (
          <p className={styles.failure}>
            <Icon name="circleAlert" className={styles.failureIcon} />
            <span>{result.summary}</span>
          </p>
        ) : (
          <p className={styles.summary}>{result.summary}</p>
        )}
        {onRunAgain && (
          <div className={styles.resultActions}>
            <Button type="button" variant="secondary" size="sm" onClick={onRunAgain}>
              <Icon name="rotate" />
              Run again
            </Button>
          </div>
        )}
      </div>
    );
  const additions = result.files.reduce((n, f) => n + f.additions, 0);
  const deletions = result.files.reduce((n, f) => n + f.deletions, 0);
  const checks = [...(result.tests ? [`${result.tests.passed} of ${result.tests.total} tests passed`] : []), ...(result.checks ?? [])];
  return (
    <div className={styles.result}>
      <StreamedText text={result.summary} />
      {result.files.length > 0 && (
        <div className={styles.files}>
          <p className={styles.filesHead}>
            <span>
              {result.files.length} {result.files.length === 1 ? "file" : "files"} changed
            </span>
            <DiffCount additions={additions} deletions={deletions} />
          </p>
          <ul className={styles.fileList} aria-label="Files changed">
            {result.files.map((f) => (
              <li key={f.path} className={styles.fileRow}>
                <Icon name="fileCode" className={styles.fileIcon} />
                <span className={styles.filePath} title={f.path}>
                  {f.path}
                </span>
                <DiffCount additions={f.additions} deletions={f.deletions} />
                <DiffBar additions={f.additions} deletions={f.deletions} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {checks.length > 0 && (
        <ul className={styles.checks} aria-label="Checks">
          {checks.map((c) => (
            <li key={c}>
              <Icon name="circleCheck" />
              {c}
            </li>
          ))}
        </ul>
      )}
      {onOpenPullRequest && (
        <div className={styles.resultActions}>
          <PrButton pr={pr} onOpen={onOpenPullRequest} />
        </div>
      )}
    </div>
  );
}
