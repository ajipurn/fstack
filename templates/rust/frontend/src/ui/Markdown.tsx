import { Fragment, type ReactNode } from "react";
import { cn } from "./cn";

/**
 * The little Markdown a model's answer carries, as React elements (never HTML, so nothing in
 * the text can run): paragraphs and line breaks, `-`/`*` and `1.` lists, `#` headings as bold
 * lines, fenced code, and inline `code`, **bold**, *italic* and [links](https://…). Anything
 * else stays as written.
 */
export function Markdown({ text, className }: { text: string; className?: string }) {
  return <div className={cn("markdown space-y-2.5", className)}>{blocks(text).map(render)}</div>;
}

/** One line of Markdown (a step's summary): inline marks only, its lines joined, list and
 * heading markers dropped. */
export function InlineMarkdown({ text }: { text: string }) {
  const lines = text.split(/\r?\n/).map((line) => line.replace(BULLET, "").replace(NUMBER, "").replace(HEADING, "").trim());
  return <>{inline(lines.filter(Boolean).join(" "))}</>;
}

type Block =
  | { kind: "code"; text: string }
  | { kind: "list"; ordered: boolean; items: string[] }
  | { kind: "heading"; text: string }
  | { kind: "paragraph"; text: string };

const BULLET = /^\s*[-*•]\s+/;
const NUMBER = /^\s*\d+[.)]\s+/;
const HEADING = /^\s{0,3}#{1,6}\s+/;
const FENCE = /^\s*```/;

function blocks(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const out: Block[] = [];
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length) out.push({ kind: "paragraph", text: paragraph.join("\n") });
    paragraph = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (FENCE.test(line)) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !FENCE.test(lines[i]); i++) code.push(lines[i]);
      out.push({ kind: "code", text: code.join("\n") });
    } else if (BULLET.test(line) || NUMBER.test(line)) {
      flush();
      const ordered = NUMBER.test(line);
      const marker = ordered ? NUMBER : BULLET;
      const items: string[] = [];
      for (; i < lines.length && marker.test(lines[i]); i++) items.push(lines[i].replace(marker, ""));
      i--;
      out.push({ kind: "list", ordered, items });
    } else if (HEADING.test(line)) {
      flush();
      out.push({ kind: "heading", text: line.replace(HEADING, "").replace(/\s+#+\s*$/, "") });
    } else if (!line.trim()) {
      flush();
    } else {
      paragraph.push(line);
    }
  }
  flush();
  return out;
}

function render(block: Block, key: number) {
  switch (block.kind) {
    case "code":
      return (
        <pre key={key} className="code">
          {block.text}
        </pre>
      );
    case "list": {
      const List = block.ordered ? "ol" : "ul";
      return (
        <List key={key} className={cn("space-y-1 pl-5", block.ordered ? "list-decimal" : "list-disc")}>
          {block.items.map((item, i) => (
            <li key={i}>{inline(item)}</li>
          ))}
        </List>
      );
    }
    case "heading":
      return (
        <p key={key} className="font-semibold">
          {inline(block.text)}
        </p>
      );
    case "paragraph":
      return (
        <p key={key}>
          {block.text.split("\n").map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {inline(line)}
            </Fragment>
          ))}
        </p>
      );
  }
}

// `code` first, so marks inside it stay as written.
const INLINE = /`([^`\n]+)`|\*\*(?=\S)([^*\n]+?)\*\*|__(?=\S)([^_\n]+?)__|\*(?=\S)([^*\n]+?)\*|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;

function inline(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const match of text.matchAll(INLINE)) {
    const index = match.index ?? 0;
    if (index > at) out.push(text.slice(at, index));
    const [, code, bold, underscored, italic, label, href] = match;
    const key = out.length;
    if (code !== undefined) out.push(<code key={key} className="markdown-code">{code}</code>);
    else if (bold !== undefined || underscored !== undefined)
      out.push(<strong key={key} className="font-semibold">{inline(bold ?? underscored)}</strong>);
    else if (italic !== undefined) out.push(<em key={key}>{inline(italic)}</em>);
    else
      out.push(
        <a key={key} href={href} target="_blank" rel="noopener noreferrer">
          {label}
        </a>,
      );
    at = index + match[0].length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}
