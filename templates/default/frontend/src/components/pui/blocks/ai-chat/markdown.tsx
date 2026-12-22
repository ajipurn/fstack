import * as Hint from "@radix-ui/react-tooltip";
import { memo, useMemo, type ReactNode } from "react";
import { usePuiPortalProps } from "../../theme/theme";
import { CopyButton } from "./parts";
import type { ChatSource } from "./types";
import s from "./ai-chat.module.css";

// A deliberately small markdown: paragraphs, ordered and bulleted lists, short headings, **bold**, `inline code`,
// fenced code blocks and [n] citations. Every node keeps its offset in the source, so a streaming reply can split its
// text at the reveal clock's chunk boundaries and key each chunk by where it starts.

type Inline =
  | { kind: "text"; at: number; text: string }
  | { kind: "strong"; at: number; children: Inline[] }
  | { kind: "code"; at: number; text: string }
  | { kind: "cite"; at: number; n: number };

interface Item {
  at: number;
  inlines: Inline[];
}

type Block =
  | { kind: "paragraph"; at: number; inlines: Inline[] }
  | { kind: "heading"; at: number; inlines: Inline[] }
  | { kind: "list"; at: number; ordered: boolean; start: number; items: Item[] }
  | { kind: "code"; at: number; lang: string; code: string; codeAt: number };

/** Inline nodes of `src` between `from` and `to`. An open slice (text still arriving) treats an unclosed ** as bold to its end. */
export function parseInline(src: string, from: number, to: number, open = false): Inline[] {
  const out: Inline[] = [];
  let text = from;
  const flush = (end: number) => {
    if (end > text) out.push({ kind: "text", at: text, text: src.slice(text, end) });
  };
  for (let i = from; i < to; ) {
    if (src.startsWith("**", i)) {
      const close = src.indexOf("**", i + 2);
      const closed = close >= 0 && close + 2 <= to;
      if (closed || (open && i + 2 < to)) {
        const end = closed ? close : to;
        flush(i);
        out.push({ kind: "strong", at: i, children: parseInline(src, i + 2, end, open) });
        i = text = Math.min(to, end + 2);
        continue;
      }
    } else if (src[i] === "`") {
      const close = src.indexOf("`", i + 1);
      if (close > i + 1 && close < to) {
        flush(i);
        out.push({ kind: "code", at: i, text: src.slice(i + 1, close) });
        i = text = close + 1;
        continue;
      }
    } else if (src[i] === "[") {
      const cite = /^\[(\d{1,2})\]/.exec(src.slice(i, Math.min(to, i + 4)));
      if (cite) {
        flush(i);
        out.push({ kind: "cite", at: i, n: Number(cite[1]) });
        i = text = i + cite[0].length;
        continue;
      }
    }
    i++;
  }
  flush(to);
  // Citations side by side keep together, with no space to break at between them.
  return out.filter((node, i) => !(node.kind === "text" && !node.text.trim() && out[i - 1]?.kind === "cite" && out[i + 1]?.kind === "cite"));
}

const FENCE = /^\s*(```|~~~)\s*([\w+-]*)\s*$/;
const ITEM = /^\s*([-*+]|(\d{1,3})[.)])\s+/;
const HEADING = /^#{1,4}\s+/;

export function parseMarkdown(src: string, open = false): Block[] {
  const lines: { at: number; text: string }[] = [];
  let offset = 0;
  for (const text of src.split("\n")) {
    lines.push({ at: offset, text });
    offset += text.length + 1;
  }
  const blocks: Block[] = [];
  let paragraph: { at: number; end: number } | null = null;
  let list: { at: number; ordered: boolean; start: number; items: { at: number; end: number }[] } | null = null;
  const flush = () => {
    if (paragraph) blocks.push({ kind: "paragraph", at: paragraph.at, inlines: parseInline(src, paragraph.at, paragraph.end, open) });
    if (list) {
      const items = list.items.filter((item) => item.end > item.at).map((item) => ({ at: item.at, inlines: parseInline(src, item.at, item.end, open) }));
      if (items.length) blocks.push({ kind: "list", at: list.at, ordered: list.ordered, start: list.start, items });
    }
    paragraph = list = null;
  };
  for (let i = 0; i < lines.length; i++) {
    const { at, text } = lines[i];
    const fence = FENCE.exec(text);
    if (fence) {
      flush();
      let j = i + 1;
      while (j < lines.length && !FENCE.test(lines[j].text)) j++;
      const code = lines.slice(i + 1, j).map((line) => line.text).join("\n");
      // A fence shows only once its first word has arrived.
      if (code.trim()) blocks.push({ kind: "code", at, lang: fence[2], code, codeAt: lines[i + 1].at });
      i = j;
      continue;
    }
    if (!text.trim()) {
      flush();
      continue;
    }
    const heading = HEADING.exec(text);
    if (heading) {
      flush();
      blocks.push({ kind: "heading", at, inlines: parseInline(src, at + heading[0].length, at + text.length, open) });
      continue;
    }
    const item = ITEM.exec(text);
    if (item) {
      const ordered = item[2] != null;
      if (paragraph || (list && list.ordered !== ordered)) flush();
      list ??= { at, ordered, start: ordered ? Number(item[2]) : 1, items: [] };
      list.items.push({ at: at + item[0].length, end: at + text.length });
      continue;
    }
    // A line under a list item continues it; any other line continues the paragraph.
    if (list) list.items[list.items.length - 1].end = at + text.length;
    else if (paragraph) paragraph.end = at + text.length;
    else paragraph = { at, end: at + text.length };
  }
  flush();
  return blocks;
}

/** Text split at the chunk boundaries inside it, each chunk a span keyed by its offset that fades in once. */
function Chunks({ at, text, cuts }: { at: number; text: string; cuts: number[] | null }): ReactNode {
  if (!cuts) return text;
  const end = at + text.length;
  let lo = 0;
  let hi = cuts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (cuts[mid] <= at) lo = mid + 1;
    else hi = mid;
  }
  const pieces: ReactNode[] = [];
  for (let from = at, k = lo; from < end; k++) {
    const to = k < cuts.length && cuts[k] < end ? cuts[k] : end;
    pieces.push(
      <span key={from} className={s.chunk}>
        {text.slice(from - at, to - at)}
      </span>,
    );
    from = to;
  }
  return pieces;
}

export const domainOf = (source: ChatSource) => {
  if (source.domain) return source.domain;
  try {
    return new URL(source.url).hostname.replace(/^www\./, "");
  } catch {
    return undefined;
  }
};

/** A numbered citation: a link to its source that previews it on hover or keyboard focus. With no source it is a plain number. */
function Cite({ n, source }: { n: number; source?: ChatSource }) {
  const portal = usePuiPortalProps();
  if (!source) return <span className={s.cite}>{n}</span>;
  const domain = domainOf(source);
  return (
    <Hint.Root disableHoverableContent>
      <Hint.Trigger asChild>
        <a className={s.cite} href={source.url} target="_blank" rel="noreferrer" aria-label={`Source ${n}: ${source.title}${domain ? `, ${domain}` : ""}`}>
          {n}
        </a>
      </Hint.Trigger>
      <Hint.Portal>
        <Hint.Content {...portal} side="top" align="center" sideOffset={6} collisionPadding={12} className={s.sourceCard} aria-label={source.title}>
          <span className={s.sourceHead}>
            {source.mark != null && <span className={s.sourceMark} aria-hidden="true">{source.mark}</span>}
            <span className={s.sourceDomain}>{domain}</span>
            <span className={s.sourceIndex}>{n}</span>
          </span>
          <span className={s.sourceTitle}>{source.title}</span>
          {source.snippet && <span className={s.sourceSnippet}>{source.snippet}</span>}
        </Hint.Content>
      </Hint.Portal>
    </Hint.Root>
  );
}

function Inlines({ nodes, sources, cuts }: { nodes: Inline[]; sources?: ChatSource[]; cuts: number[] | null }): ReactNode {
  const out: ReactNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (node.kind !== "cite") {
      out.push(<InlineNode key={node.at} node={node} sources={sources} cuts={cuts} />);
      continue;
    }
    // A run of citations wraps as one group, which keeps its key as more citations join it.
    const run: Extract<Inline, { kind: "cite" }>[] = [];
    for (; nodes[i]?.kind === "cite"; i++) run.push(nodes[i] as Extract<Inline, { kind: "cite" }>);
    i--;
    out.push(
      <span key={node.at} className={s.cites}>
        {run.map((cite) => (
          <span key={cite.at} className={cuts ? s.chunk : undefined}>
            <Cite n={cite.n} source={sources?.[cite.n - 1]} />
          </span>
        ))}
      </span>,
    );
  }
  return out;
}

function InlineNode({ node, sources, cuts }: { node: Exclude<Inline, { kind: "cite" }>; sources?: ChatSource[]; cuts: number[] | null }) {
  switch (node.kind) {
    case "text":
      return <Chunks at={node.at} text={node.text} cuts={cuts} />;
    case "strong":
      return (
        <strong className={s.strong}>
          <Inlines nodes={node.children} sources={sources} cuts={cuts} />
        </strong>
      );
    case "code":
      return <code className={cuts ? `${s.inlineCode} ${s.chunk}` : s.inlineCode}>{node.text}</code>;
  }
}

const KEYWORDS: Record<string, Set<string>> = {
  sql: new Set(
    "add alter and as asc begin between by case check column commit constraint create default delete desc distinct drop else end exists foreign from group having if in index insert into is join key left limit not null on or order primary references returning right rollback select set table text then transaction union unique update using valid validate values when where with integer bigint boolean timestamp varchar concurrently lock_timeout".split(" "),
  ),
  js: new Set(
    "async await break case catch class const continue default delete do else export extends false finally for from function if import in instanceof interface let new null of return static super switch this throw true try type typeof undefined var void while yield".split(" "),
  ),
};
const keywordsFor = (lang: string) => (/^(sql|psql|postgres(ql)?)$/i.test(lang) ? KEYWORDS.sql : /^(js|jsx|ts|tsx|javascript|typescript)$/i.test(lang) ? KEYWORDS.js : null);
const TOKEN = /(--[^\n]*|\/\/[^\n]*)|('(?:[^'\\\n]|\\.)*'?|"(?:[^"\\\n]|\\.)*"?)|(\$\d+|\b\d[\d_]*(?:\.\d+)?\b)|([A-Za-z_]\w*)/g;
type Tone = "keyword" | "string" | "number" | "comment";
const TONE_CLASS: Record<Tone, string> = { keyword: s.tokKeyword, string: s.tokString, number: s.tokNumber, comment: s.tokComment };

function highlight(code: string, codeAt: number, lang: string): { at: number; text: string; tone?: Tone }[] {
  const keywords = keywordsFor(lang);
  if (!keywords) return [{ at: codeAt, text: code }];
  const out: { at: number; text: string; tone?: Tone }[] = [];
  let last = 0;
  for (const m of code.matchAll(TOKEN)) {
    const tone: Tone | undefined = m[1] ? "comment" : m[2] ? "string" : m[3] ? "number" : keywords.has(m[4].toLowerCase()) ? "keyword" : undefined;
    if (!tone) continue;
    if (m.index > last) out.push({ at: codeAt + last, text: code.slice(last, m.index) });
    out.push({ at: codeAt + m.index, text: m[0], tone });
    last = m.index + m[0].length;
  }
  if (last < code.length) out.push({ at: codeAt + last, text: code.slice(last) });
  return out;
}

function CodeBlock({ block, cuts }: { block: Extract<Block, { kind: "code" }>; cuts: number[] | null }) {
  const tokens = useMemo(() => highlight(block.code, block.codeAt, block.lang), [block.code, block.codeAt, block.lang]);
  return (
    <div className={s.codeBlock}>
      <div className={s.codeHead}>
        <span className={s.codeLang}>{block.lang || "code"}</span>
        <CopyButton text={block.code} what="Code" withLabel className={s.codeCopy} />
      </div>
      <pre className={s.codePre} tabIndex={0} aria-label={`${block.lang || "Code"} code`}>
        <code>
          {tokens.map((token) =>
            token.tone ? (
              <span key={token.at} className={TONE_CLASS[token.tone]}>
                <Chunks at={token.at} text={token.text} cuts={cuts} />
              </span>
            ) : (
              <Chunks key={token.at} at={token.at} text={token.text} cuts={cuts} />
            ),
          )}
        </code>
      </pre>
    </div>
  );
}

export interface MarkdownProps {
  text: string;
  sources?: ChatSource[];
  /** Chunk boundaries while the text streams; null once it settled into plain text. */
  cuts: number[] | null;
  /** The text is still arriving, so an unclosed ** is bold to its end. Defaults to whether there are cuts. */
  open?: boolean;
}

export const Markdown = memo(function Markdown({ text, sources, cuts, open = cuts != null }: MarkdownProps) {
  const blocks = useMemo(() => parseMarkdown(text, open), [text, open]);
  return (
    <div className={s.markdown}>
      {blocks.map((block) => {
        switch (block.kind) {
          case "paragraph":
            return (
              <p key={block.at} className={s.paragraph}>
                <Inlines nodes={block.inlines} sources={sources} cuts={cuts} />
              </p>
            );
          case "heading":
            return (
              <h3 key={block.at} className={s.heading}>
                <Inlines nodes={block.inlines} sources={sources} cuts={cuts} />
              </h3>
            );
          case "list": {
            const Tag = block.ordered ? "ol" : "ul";
            return (
              <Tag key={block.at} className={s.list} start={block.ordered && block.start !== 1 ? block.start : undefined}>
                {block.items.map((item) => (
                  <li key={item.at}>
                    <Inlines nodes={item.inlines} sources={sources} cuts={cuts} />
                  </li>
                ))}
              </Tag>
            );
          }
          case "code":
            return <CodeBlock key={block.at} block={block} cuts={cuts} />;
        }
      })}
    </div>
  );
});
