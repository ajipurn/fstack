import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AiChatMessage, ChatStreamEvent } from "./types";

// One reply moves thinking -> streaming -> done | stopped | error. Events from `respond` fold into it here; the
// reveal clock below paces what the screen shows of its text, apart from how fast the text arrives.

const wholeSeconds = (seconds: number) => Math.max(1, Math.round(seconds));

/** Reasoning that ends without a "reasoning-end" event ends when the reply moves on. */
const endThought = (reply: AiChatMessage, elapsed: number): AiChatMessage =>
  reply.reasoning && reply.thoughtFor == null ? { ...reply, thoughtFor: wholeSeconds(elapsed) } : reply;

/** A settled reply has no status line. */
function settled({ statusText: _, ...reply }: AiChatMessage, elapsed: number): AiChatMessage {
  return endThought(reply, elapsed);
}

/** Folds one stream event into the reply. `elapsed` is seconds since the reply started. */
export function foldEvent(reply: AiChatMessage, event: ChatStreamEvent, elapsed: number): AiChatMessage {
  switch (event.type) {
    case "reasoning":
      return { ...reply, reasoning: (reply.reasoning ?? "") + event.delta };
    case "reasoning-end":
      return { ...reply, thoughtFor: event.seconds ?? wholeSeconds(elapsed) };
    case "tool": {
      const tools = reply.tools ?? [];
      const at = tools.findIndex((tool) => tool.id === event.tool.id);
      return { ...reply, tools: at < 0 ? [...tools, event.tool] : tools.map((tool, i) => (i === at ? { ...tool, ...event.tool } : tool)) };
    }
    case "sources":
      return { ...reply, sources: event.sources };
    case "text":
      return { ...endThought(reply, elapsed), content: reply.content + event.delta, status: "streaming" };
    case "status": {
      const { statusText: _, ...rest } = reply;
      return event.text ? { ...rest, statusText: event.text } : rest;
    }
    case "error":
      return failReply(reply, event.message, elapsed);
  }
}

export const finishReply = (reply: AiChatMessage, elapsed: number): AiChatMessage => ({ ...settled(reply, elapsed), status: "done" });

export const failReply = (reply: AiChatMessage, message: string, elapsed: number): AiChatMessage => ({
  ...settled(reply, elapsed),
  status: "error",
  error: message,
});

/** A stopped reply keeps the text that was on screen. */
export const stopReply = (reply: AiChatMessage, shown: number, elapsed: number): AiChatMessage => ({
  ...settled(reply, elapsed),
  content: reply.content.slice(0, shown),
  status: "stopped",
});

export const isActive = (reply: AiChatMessage | undefined) => reply?.status === "thinking" || reply?.status === "streaming";

const isSpace = (c: string) => c === " " || c === "\n" || c === "\t" || c === "\r";

/** End of the word at `start`. Inline code is one word. Null until whitespace follows it, unless the text is final. */
function wordEnd(text: string, start: number, final: boolean): number | null {
  let i = start;
  while (i < text.length && !isSpace(text[i])) {
    if (text[i] === "`" && !text.startsWith("```", i)) {
      const close = text.indexOf("`", i + 1);
      if (close < 0) return final ? text.length : null;
      i = close + 1;
    } else i++;
  }
  return i === text.length && !final ? null : i;
}

/** A list marker, heading marker or opening fence at the start of its line travels with the word after it. */
function isMarker(text: string, start: number, end: number) {
  let line = start;
  while (line > 0 && text[line - 1] === " ") line--;
  if (line > 0 && text[line - 1] !== "\n") return false;
  return /^(?:[-*+]|\d+[.)]|#{1,4}|```[\w+-]*|~~~[\w+-]*)$/.test(text.slice(start, end));
}

/**
 * The end of the next `count` whole words after `from`, trailing whitespace included, so every chunk starts on a word.
 * Null when not one whole word is ready yet.
 */
export function nextCut(text: string, from: number, count: number, final: boolean): number | null {
  let at = from;
  let cut: number | null = null;
  for (let words = 0; words < count; ) {
    let start = at;
    while (start < text.length && isSpace(text[start])) start++;
    if (start >= text.length) break;
    const end = wordEnd(text, start, final);
    if (end === null) break;
    let after = end;
    while (after < text.length && isSpace(text[after])) after++;
    at = after;
    if (isMarker(text, start, end)) continue;
    words++;
    cut = after;
  }
  return cut;
}

/** Revealing 3 or 4 words per tick of this many ms reads at about 90 to 120 words a second. */
export const CHUNK_MS = 34;
/** After the last chunk the reply settles into plain text. */
export const SETTLE_MS = 240;

export interface RevealTarget {
  id: string;
  content: string;
  /** No more text will arrive. */
  final: boolean;
}

export interface Reveal {
  id: string;
  /** Characters of the content on screen. */
  shown: number;
  /** Chunk boundaries so far, ascending; each chunk renders as its own span that fades in once. */
  cuts: number[];
  /** False once the reply settled. */
  live: boolean;
}

/**
 * Paces one reply's text on a requestAnimationFrame clock, 3 or 4 whole words every 34ms. The clock runs only while
 * there are whole words to show, and calls `onSettle` 240ms after the last chunk of a final reply.
 */
export function useReveal(target: RevealTarget | null, onSettle: (id: string) => void): Reveal | null {
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const source = useRef(target);
  const settled = useRef(onSettle);
  useLayoutEffect(() => {
    source.current = target;
    settled.current = onSettle;
  });
  const clock = useRef({ reveal: null as Reveal | null, raf: 0, timer: 0, last: 0, debt: 0, words: 3 });

  const id = target?.id;
  const length = target?.content.length ?? 0;
  const final = target?.final ?? true;

  // A new reply starts from nothing; leaving it (or unmounting) stops the clock.
  useEffect(() => {
    const c = clock.current;
    if (id && c.reveal?.id !== id) {
      c.reveal = { id, shown: 0, cuts: [0], live: true };
      Object.assign(c, { last: 0, debt: 0, words: 3 });
      setReveal(c.reveal);
    }
    return () => {
      cancelAnimationFrame(c.raf);
      clearTimeout(c.timer);
      c.raf = 0;
      c.timer = 0;
    };
  }, [id]);

  useEffect(() => {
    const c = clock.current;
    if (!id || c.reveal?.id !== id || !c.reveal.live || c.raf || c.timer) return;
    const commit = (next: Reveal) => {
      c.reveal = next;
      setReveal(next);
    };
    const frame = (now: number) => {
      c.raf = 0;
      const s = source.current;
      const r = c.reveal;
      if (!s || !r || s.id !== r.id) return;
      c.debt = Math.min(c.debt + (c.last ? now - c.last : CHUNK_MS), CHUNK_MS * 2);
      c.last = now;
      let shown = r.shown;
      const cuts = [...r.cuts];
      let stuck = false;
      while (c.debt >= CHUNK_MS) {
        c.debt -= CHUNK_MS;
        const cut = nextCut(s.content, shown, c.words, s.final) ?? (s.final && shown < s.content.length ? s.content.length : null);
        if (cut === null) {
          c.debt += CHUNK_MS;
          stuck = true;
          break;
        }
        c.words = c.words === 3 ? 4 : 3;
        shown = cut;
        cuts.push(cut);
      }
      if (shown !== r.shown) commit({ ...r, shown, cuts });
      if (shown < s.content.length && !stuck) c.raf = requestAnimationFrame(frame);
      else if (s.final && shown >= s.content.length) {
        c.timer = window.setTimeout(() => {
          c.timer = 0;
          if (c.reveal?.id !== r.id) return;
          commit({ ...c.reveal, live: false });
          settled.current(r.id);
        }, SETTLE_MS);
      }
    };
    c.raf = requestAnimationFrame(frame);
  }, [id, length, final]);

  return reveal?.id === id ? reveal : null;
}
