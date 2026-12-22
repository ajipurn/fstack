import { IconCheck, IconCopy } from "@tabler/icons-react";
import { createContext, useContext, useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode, type Ref } from "react";
import { Swap } from "../../lib/swap";
import { Tooltip } from "../../tooltip/tooltip";
import type { AiChatMessage, ChatFeedback, ChatModel, ChatTool } from "./types";
import s from "./ai-chat.module.css";

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(" ");

/** What a turn asks of the block. The value is stable for the block's lifetime, so memoized turns skip re-rendering. */
export interface ChatApi {
  modelOf: (id: string | undefined) => ChatModel | undefined;
  /** Copies and announces the result; resolves to whether it worked. */
  copy: (text: string, what: string) => Promise<boolean>;
  retry: (turnId: string) => void;
  edit: (turnId: string, text: string) => void;
  setEditing: (turnId: string | null) => void;
  switchVersion: (turnId: string, index: number) => void;
  rate: (reply: AiChatMessage, value: ChatFeedback) => void;
  approve: (tool: ChatTool, reply: AiChatMessage) => void;
  deny: (tool: ChatTool, reply: AiChatMessage) => void;
}

export const ChatContext = createContext<ChatApi | null>(null);

export function useChat() {
  const api = useContext(ChatContext);
  if (!api) throw new Error("AI chat parts render inside AiChat.");
  return api;
}

/** The width spring every label shares: critically damped, so the box follows its text without overshoot. */
const LABEL_WIDTH = { omega: 30, eps: 0.05 };

/** A label that crossfades when `swapKey` changes (out 100ms, in 160ms from 2px) while its box springs to the new width. */
export function Label({ swapKey, className, children }: { swapKey: string; className?: string; children: ReactNode }) {
  return (
    <Swap swapKey={swapKey} className={cx(s.swap, className)} itemClassName={s.swapItem} width={LABEL_WIDTH}>
      {children}
    </Swap>
  );
}

/** Content that folds open by height. Closed content is inert. */
export function Fold({ open, id, className, children }: { open: boolean; id?: string; className?: string; children: ReactNode }) {
  return (
    <div id={id} className={s.fold} data-open={open || undefined} inert={!open || undefined}>
      <div className={cx(s.foldInner, className)}>{children}</div>
    </div>
  );
}

interface ActionProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  label: string;
  children: ReactNode;
  ref?: Ref<HTMLButtonElement>;
}

/** A quiet icon button named by `label`, which its tooltip shows too. */
export function Action({ label, className, children, ...button }: ActionProps) {
  return (
    <Tooltip content={label}>
      <button type="button" {...button} aria-label={label} className={cx(s.action, className)}>
        {children}
      </button>
    </Tooltip>
  );
}

/** Copy, then a check for a moment once it worked. */
export function CopyButton({ text, what, withLabel, className }: { text: string; what: string; withLabel?: boolean; className?: string }) {
  const { copy } = useChat();
  const [copied, setCopied] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const run = async () => {
    if (!(await copy(text, what))) return;
    setCopied(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1600);
  };
  const glyph = (
    <Swap swapKey={copied ? "done" : "copy"} className={s.glyph} itemClassName={s.glyphItem}>
      {copied ? <IconCheck size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden /> : <IconCopy size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />}
    </Swap>
  );
  if (withLabel)
    return (
      <button type="button" className={cx(s.labelButton, className)} onClick={run}>
        {glyph}
        <Label swapKey={copied ? "Copied" : "Copy"}>{copied ? "Copied" : "Copy"}</Label>
      </button>
    );
  return (
    <Action label="Copy" className={className} onClick={run}>
      {glyph}
    </Action>
  );
}
