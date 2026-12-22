import { useEffect, useRef, useState, type RefObject } from "react";
import { Ticker } from "../../lib/spring";
import type { PromptRunHandler, PromptRunRequest, PromptRunResult, PromptRunStats, PromptRunText } from "./model";
import styles from "./prompt-studio.module.css";

export type RunStatus = "thinking" | "streaming" | "done" | "stopped" | "error";

/** One run as the output panel shows it. Idle is `null`. */
export interface RunView {
  id: number;
  status: RunStatus;
  /** The test case the run used, or an empty string. */
  caseLabel: string;
  /** The reply as far as it was shown, kept for Copy. */
  text: string;
  error?: string;
  /** What `onRun` reported for a finished reply. */
  stats?: PromptRunStats;
}

export interface RunJob {
  request: PromptRunRequest;
  caseLabel: string;
  onRun: PromptRunHandler;
}

const TICK = 0.04;
const BLANK_LINE = /\n[^\S\n]*\n/;

interface Step {
  text: string;
  /** The chunk opens a new paragraph. */
  fresh: boolean;
  end: number;
}

/** Text arriving from the source and how much of it is on screen. */
class Stream {
  text = "";
  ended = false;
  shown = 0;
  paragraph: HTMLParagraphElement | null = null;

  /** Up to `n` whole words after what is shown, stopping at a blank line. */
  next(n: number): Step | null {
    const t = this.text;
    const lead = /^\s*/.exec(t.slice(this.shown))![0];
    const fresh = this.shown > 0 && BLANK_LINE.test(lead);
    const begin = this.shown === 0 || fresh ? this.shown + lead.length : this.shown;
    const re = /(\S+)(\s*)/g;
    re.lastIndex = this.shown + lead.length;
    let end = -1;
    for (let words = 0; words < n; words++) {
      const m = re.exec(t);
      if (!m) break;
      const wordEnd = m.index + m[1].length;
      // At the end of an open stream the word, or the space after it, may still grow.
      const open = !this.ended && m.index + m[0].length === t.length;
      if (open && !m[2]) break;
      const stop = BLANK_LINE.test(m[2]) || (open && m[2].includes("\n"));
      end = stop ? wordEnd : m.index + m[0].length;
      if (stop) break;
    }
    return end < 0 ? null : { text: t.slice(begin, end), fresh, end };
  }

  backlog(): number {
    return this.text.slice(this.shown).match(/\S+/g)?.length ?? 0;
  }
}

const isText = (x: PromptRunResult): x is PromptRunText => typeof x === "string" || Symbol.asyncIterator in x;

/**
 * Runs prompts one at a time. The reply streams into `reply` on a 40ms requestAnimationFrame clock,
 * three to six whole words a tick, wider when a backlog builds; earlier chunks are never touched.
 */
export function useRunner(reply: RefObject<HTMLDivElement | null>, announce: (message: string) => void) {
  const [run, setRun] = useState<RunView | null>(null);
  const seq = useRef(0);
  const current = useRef<{ abort: AbortController; ticker: Ticker; stream: Stream } | null>(null);
  const view = useRef<RunView | null>(null);
  const update = (next: RunView) => {
    view.current = next;
    setRun(next);
  };

  const halt = () => {
    const c = current.current;
    if (!c) return;
    c.abort.abort();
    c.ticker.stop();
    current.current = null;
  };

  useEffect(() => halt, []);

  const start = (job: RunJob) => {
    halt();
    const id = ++seq.current;
    const abort = new AbortController();
    const stream = new Stream();
    let stats: PromptRunStats | undefined;
    reply.current?.replaceChildren();
    const base: RunView = { id, status: "thinking", caseLabel: job.caseLabel, text: "" };
    update(base);
    announce(job.caseLabel ? `Running ${job.caseLabel}` : "Running the prompt");

    const fail = (message: string) => {
      halt();
      update({ ...base, status: "error", error: message });
      announce(`Run failed. ${message}`);
    };

    const finish = () => {
      halt();
      update({ ...base, status: "done", text: stream.text.trim(), stats });
      announce(stats ? `Reply ready, ${stats.inputTokens + stats.outputTokens} tokens` : "Reply ready");
    };

    let clock = 0;
    const tick = (dt: number) => {
      clock += dt;
      if (clock < TICK) return true;
      clock %= TICK;
      const backlog = stream.backlog();
      const width = 3 + Math.floor(Math.random() * 4) + Math.max(0, Math.floor((backlog - 12) / 4));
      const step = stream.next(width);
      if (!step) {
        if (stream.ended) {
          finish();
          return false;
        }
        return true;
      }
      const root = reply.current;
      if (root && step.text) {
        if (!stream.paragraph || step.fresh) {
          stream.paragraph = document.createElement("p");
          stream.paragraph.className = styles.replyParagraph;
          root.append(stream.paragraph);
        }
        const span = document.createElement("span");
        span.className = styles.chunk;
        span.textContent = step.text;
        stream.paragraph.append(span);
      }
      stream.shown = step.end;
      if (view.current?.id === id && view.current.status === "thinking") update({ ...base, status: "streaming" });
      return true;
    };
    const ticker = new Ticker(tick);
    current.current = { abort, ticker, stream };
    ticker.kick();
    (async () => {
      try {
        const result = await job.onRun(job.request, abort.signal);
        const text = isText(result) ? result : result.text;
        if (typeof text === "string") stream.text = text;
        else
          for await (const delta of text) {
            if (abort.signal.aborted) return;
            stream.text += delta;
          }
        if (!isText(result) && result.stats) stats = await result.stats;
        if (abort.signal.aborted) return;
        stream.ended = true;
      } catch (err) {
        if (abort.signal.aborted) return;
        fail(err instanceof Error ? err.message : String(err));
      }
    })();
  };

  const stop = () => {
    const c = current.current;
    const v = view.current;
    if (!c || !v || (v.status !== "thinking" && v.status !== "streaming")) return;
    const text = c.stream.text.slice(0, c.stream.shown).trim();
    halt();
    update({ ...v, status: "stopped", text });
    announce("Run stopped");
  };

  return { run, start, stop };
}
