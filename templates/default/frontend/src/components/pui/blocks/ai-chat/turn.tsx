import {
  IconAlertCircle, IconChevronLeft, IconChevronRight, IconClock, IconLoader2, IconPencil, IconRotate,
  IconShieldQuestion, IconThumbDown, IconThumbUp, IconTool,
} from "@tabler/icons-react";
import { Fragment, memo, useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button } from "../../button/button";
import { TextShimmer } from "../../lib/text-shimmer";
import { Swap } from "../../lib/swap";
import { SentAttachment } from "./attachments";
import { AutoField, sendsOnEnter } from "./composer";
import { Markdown, domainOf, parseInline } from "./markdown";
import { Action, CopyButton, Fold, Label, cx, useChat } from "./parts";
import { isActive, type Reveal } from "./stream";
import type { AiChatMessage, ChatFeedback, ChatTool } from "./types";
import s from "./ai-chat.module.css";

export const formatSeconds = (seconds: number) => (seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`);

/** User text keeps its line breaks and shows `inline code` and **bold**; a [1] stays as typed. */
function UserText({ nodes }: { nodes: ReturnType<typeof parseInline> }): ReactNode {
  return nodes.map((node) => {
    switch (node.kind) {
      case "code":
        return (
          <code key={node.at} className={s.inlineCode}>
            {node.text}
          </code>
        );
      case "strong":
        return (
          <strong key={node.at} className={s.strong}>
            <UserText nodes={node.children} />
          </strong>
        );
      case "cite":
        return <Fragment key={node.at}>[{node.n}]</Fragment>;
      case "text":
        return <Fragment key={node.at}>{node.text}</Fragment>;
    }
  });
}

function EditCard({ initial, onCancel, onSend }: { initial: string; onCancel: () => void; onSend: (text: string) => void }) {
  const [text, setText] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const el = field.current;
    el?.focus();
    el?.setSelectionRange(el.value.length, el.value.length);
  }, []);
  const send = () => {
    if (text.trim()) onSend(text.trim());
  };
  return (
    <form
      className={s.editCard}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <AutoField
        value={text}
        onChange={setText}
        label="Edit message"
        fieldRef={field}
        className={s.editField}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            onCancel();
          } else if (sendsOnEnter(event)) {
            event.preventDefault();
            send();
          }
        }}
      />
      <div className={s.editActions}>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" size="sm" disabled={!text.trim()}>
          Send
        </Button>
      </div>
    </form>
  );
}

function UserMessage({ turnId, message, editing }: { turnId: string; message: AiChatMessage; editing: boolean }) {
  const api = useChat();
  const editButton = useRef<HTMLButtonElement>(null);
  const cancelled = useRef(false);
  useEffect(() => {
    if (editing || !cancelled.current) return;
    cancelled.current = false;
    editButton.current?.focus();
  }, [editing]);

  if (editing)
    return (
      <div className={s.userRow}>
        <EditCard
          initial={message.content}
          onCancel={() => {
            cancelled.current = true;
            api.setEditing(null);
          }}
          onSend={(text) => api.edit(turnId, text)}
        />
      </div>
    );
  return (
    <div className={s.userRow}>
      {message.attachments?.length ? (
        <ul className={s.sentAttachments} aria-label="Attachments">
          {message.attachments.map((file, i) => (
            <li key={file.id ?? `${file.name}-${i}`}>
              <SentAttachment file={file} />
            </li>
          ))}
        </ul>
      ) : null}
      <div className={s.userLine}>
        <div className={cx(s.userActions, s.hoverable)}>
          <CopyButton text={message.content} what="Message" />
          <Action label="Edit" ref={editButton} onClick={() => api.setEditing(turnId)}>
            <IconPencil size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
          </Action>
        </div>
        <div className={s.bubble}>
          <p className={s.bubbleText}>
            <UserText nodes={parseInline(message.content, 0, message.content.length)} />
          </p>
        </div>
      </div>
    </div>
  );
}

/** Approve and Deny for a tool that waits on a person. After a click both wait until the stream moves the tool on. */
function Approval({ tool, reply }: { tool: ChatTool; reply: AiChatMessage }) {
  const api = useChat();
  const [choice, setChoice] = useState<"approve" | "deny" | null>(null);
  const decide = (next: "approve" | "deny") => {
    if (choice) return;
    setChoice(next);
    if (next === "approve") api.approve(tool, reply);
    else api.deny(tool, reply);
  };
  return (
    <span role="group" aria-label={`Approve ${tool.label}?`} className={s.approval}>
      <Button size="xs" loading={choice === "approve"} aria-disabled={choice ? true : undefined} onClick={() => decide("approve")}>
        Approve
      </Button>
      <Button size="xs" variant="secondary" loading={choice === "deny"} aria-disabled={choice ? true : undefined} onClick={() => decide("deny")}>
        Deny
      </Button>
    </span>
  );
}

function ToolChip({ tool, reply, approvable }: { tool: ChatTool; reply: AiChatMessage; approvable: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const running = tool.status === "running";
  const waiting = tool.status === "approval";
  const label = running || waiting ? tool.label : (tool.doneLabel ?? tool.label);
  // One mark per site, at most three.
  const marks = [...new Map((tool.sources ?? []).filter((source) => source.mark != null).map((source) => [source.domain ?? source.url, source])).values()].slice(0, 3);
  const detail = Boolean(tool.sources?.length || tool.input || tool.output);
  const body = (
    <>
      <Swap swapKey={tool.status} className={cx(s.glyph, s.toolIcon)} itemClassName={s.glyphItem} aria-hidden="true">
        {running ? (
          <IconLoader2 size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.spinner} />
        ) : waiting ? (
          <IconShieldQuestion size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.toolWaiting} />
        ) : tool.status === "error" ? (
          <IconAlertCircle size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.toolError} />
        ) : (
          (tool.icon ?? <IconTool size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />)
        )}
      </Swap>
      <Label swapKey={label} className={s.toolName}>
        {running ? <TextShimmer display="inline-block">{label}</TextShimmer> : label}
      </Label>
      {marks.length > 0 && (
        <span className={s.toolMarks} aria-hidden>
          {marks.map((source, i) => (
            <span key={i} className={s.toolMark}>
              {source.mark}
            </span>
          ))}
        </span>
      )}
      {tool.status === "error" && <span className={s.srOnly}>, failed</span>}
      {waiting ? <span className={s.toolSummary}>Awaiting approval</span> : tool.summary && <span className={s.toolSummary}>{tool.summary}</span>}
    </>
  );
  const chip = detail ? (
    <button type="button" className={s.toolChip} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
      {body}
    </button>
  ) : (
    <span className={s.toolChip}>{body}</span>
  );
  // A stopped or failed reply has no stream left to take the answer.
  const asking = waiting && approvable && isActive(reply);
  return (
    <div className={s.tool}>
      {asking ? (
        <div className={s.toolRow}>
          {chip}
          <Approval tool={tool} reply={reply} />
        </div>
      ) : (
        chip
      )}
      {detail && (
        <Fold open={open} id={id}>
          <div className={s.toolDetail}>
            {tool.sources?.length ? (
              <ol className={s.sourceList}>
                {tool.sources.map((source, i) => (
                  <li key={i}>
                    <a className={s.sourceRow} href={source.url} target="_blank" rel="noreferrer">
                      <span className={s.sourceRowIndex}>{i + 1}</span>
                      {source.mark != null && <span className={s.sourceMark} aria-hidden="true">{source.mark}</span>}
                      <span className={s.sourceRowTitle}>{source.title}</span>
                      <span className={s.sourceRowDomain}>{domainOf(source)}</span>
                    </a>
                  </li>
                ))}
              </ol>
            ) : null}
            {tool.input && (
              <div className={s.io}>
                <span className={s.ioLabel}>Input</span>
                <pre className={s.ioPre} tabIndex={0}>
                  {tool.input}
                </pre>
              </div>
            )}
            {tool.output && (
              <div className={s.io}>
                <span className={s.ioLabel}>Output</span>
                <pre className={s.ioPre} tabIndex={0}>
                  {tool.output}
                </pre>
              </div>
            )}
          </div>
        </Fold>
      )}
    </div>
  );
}

/** What the block's props add to every reply. */
export interface ReplyOptions {
  /** Thumbs show only when ratings go somewhere. */
  rateable: boolean;
  /** Approve and Deny show only when the answers go somewhere. */
  approvable: boolean;
  renderMeta?: (message: AiChatMessage) => ReactNode;
}

interface ReplyProps {
  turnId: string;
  active: number;
  count: number;
  reply: AiChatMessage;
  reveal: Reveal | null;
  feedback: ChatFeedback;
  options: ReplyOptions;
}

/** The reply's status line, such as a queued run, while it thinks or streams. Keeps its last text while it folds away. */
function StatusLine({ text }: { text?: string }) {
  const [shown, setShown] = useState(text);
  if (text && text !== shown) setShown(text);
  return (
    <Fold open={Boolean(text)}>
      <p className={s.statusLine}>
        <IconClock size={13} strokeWidth={2} aria-hidden className={s.statusIcon} />
        {shown && <Label swapKey={shown}>{shown}</Label>}
      </p>
    </Fold>
  );
}

function ReplyHead({ reply }: { reply: AiChatMessage }) {
  const { modelOf } = useChat();
  const model = modelOf(reply.model);
  const [open, setOpen] = useState(false);
  const id = useId();
  const thinking = reply.status === "thinking" && reply.thoughtFor == null;
  const label = thinking ? "Thinking" : reply.thoughtFor != null ? `Thought for ${formatSeconds(reply.thoughtFor)}` : reply.reasoning ? "Reasoning" : null;
  const text = label && (
    <Label swapKey={label} className={s.thoughtLabel}>
      {thinking ? <TextShimmer display="inline-block">{label}</TextShimmer> : label}
    </Label>
  );
  // The head shows only with a label, so a mark never stands alone above the answer. A reply whose model the block
  // doesn't know shows no mark; its label lines up with the text instead. The model's name stays for screen readers.
  return (
    <div className={s.reasoning}>
      <span className={s.srOnly}>{model?.name ?? "Assistant"}</span>
      <div className={s.replyHead} data-unmarked={!model || undefined} hidden={!text}>
        {model && (
          <span className={s.replyMark} aria-hidden>
            {model.mark ?? <span className={s.markDot} />}
          </span>
        )}
        {reply.reasoning ? (
          <button type="button" className={s.thought} aria-expanded={open} aria-controls={id} onClick={() => setOpen((o) => !o)}>
            {text}
            <IconChevronRight size="var(--pui-icon-xs)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.thoughtChevron} />
          </button>
        ) : (
          text && <span className={s.thoughtStatic}>{text}</span>
        )}
      </div>
      {isActive(reply) && <StatusLine text={reply.statusText} />}
      {reply.reasoning && (
        <Fold open={open} id={id}>
          <div className={s.reasoningText}>
            <Markdown text={reply.reasoning} cuts={null} open={thinking} />
          </div>
        </Fold>
      )}
    </div>
  );
}

function ReplyActions({
  turnId,
  active,
  count,
  reply,
  feedback,
  rateable,
  meta,
  versionsOnly,
}: Omit<ReplyProps, "reveal" | "options"> & { rateable: boolean; meta: ReactNode; versionsOnly: boolean }) {
  const api = useChat();
  const rate = (value: "up" | "down") => api.rate(reply, feedback === value ? null : value);
  return (
    <div className={s.actions}>
      {count > 1 && (
        <div role="group" aria-label={`Version ${active + 1} of ${count}`} className={s.versions}>
          <Action label="Previous version" disabled={active === 0} onClick={() => api.switchVersion(turnId, active - 1)}>
            <IconChevronLeft size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
          </Action>
          <span className={s.versionCount} aria-hidden>
            {active + 1} / {count}
          </span>
          <Action label="Next version" disabled={active === count - 1} onClick={() => api.switchVersion(turnId, active + 1)}>
            <IconChevronRight size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
          </Action>
        </div>
      )}
      {!versionsOnly && (
        <div className={cx(s.actionGroup, s.hoverable)}>
          <CopyButton text={reply.content} what="Reply" />
          <Action label="Retry" onClick={() => api.retry(turnId)}>
            <IconRotate size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
          </Action>
          {rateable && (
            <>
              <Action label="Good response" aria-pressed={feedback === "up"} onClick={() => rate("up")}>
                <IconThumbUp size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
              </Action>
              <Action label="Bad response" aria-pressed={feedback === "down"} onClick={() => rate("down")}>
                <IconThumbDown size="var(--pui-icon-sm)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
              </Action>
            </>
          )}
        </div>
      )}
      {/* Always shown, never behind hover: it can hold links people need. */}
      {meta != null && meta !== false && <div className={s.meta}>{meta}</div>}
    </div>
  );
}

function Reply({ turnId, active, count, reply, reveal, feedback, options }: ReplyProps) {
  const api = useChat();
  const live = reveal?.live ? reveal : null;
  const text = live ? reply.content.slice(0, live.shown) : reply.content;
  const settled = !isActive(reply) && !live;
  const meta = settled ? options.renderMeta?.(reply) : null;
  const failed = reply.status === "error";
  return (
    <div className={s.reply}>
      <ReplyHead reply={reply} />
      {reply.tools?.length ? (
        <div className={s.tools}>
          {reply.tools.map((tool) => (
            <ToolChip key={tool.id} tool={tool} reply={reply} approvable={options.approvable} />
          ))}
        </div>
      ) : null}
      {text && <Markdown text={text} sources={reply.sources} cuts={live ? live.cuts : null} />}
      {reply.status === "error" && (
        <div className={s.error}>
          <IconAlertCircle size="var(--pui-icon-md)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden className={s.errorIcon} />
          <div className={s.errorText}>
            <span className={s.errorTitle}>Reply failed</span>
            {reply.error && <span className={s.errorMessage}>{reply.error}</span>}
          </div>
          <Button variant="secondary" size="xs" onClick={() => api.retry(turnId)}>
            Retry
          </Button>
        </div>
      )}
      {reply.status === "stopped" && settled && <p className={s.stopped}>Stopped</p>}
      {settled && (!failed || count > 1 || (meta != null && meta !== false)) && (
        <ReplyActions
          turnId={turnId}
          active={active}
          count={count}
          reply={reply}
          feedback={feedback}
          rateable={options.rateable}
          meta={meta}
          versionsOnly={failed}
        />
      )}
    </div>
  );
}

export interface TurnViewProps {
  turnId: string;
  versionId: string;
  active: number;
  count: number;
  user: AiChatMessage;
  reply?: AiChatMessage;
  index: number;
  last: boolean;
  /** Only the turn whose reply is revealing gets one. */
  reveal: Reveal | null;
  feedback: ChatFeedback;
  editing: boolean;
  options: ReplyOptions;
}

/** One turn: the user's message and the reply to it, for the version on screen. */
export const TurnView = memo(function TurnView({
  turnId,
  versionId,
  active,
  count,
  user,
  reply,
  index,
  last,
  reveal,
  feedback,
  editing,
  options,
}: TurnViewProps) {
  const busy = isActive(reply) || Boolean(reveal?.live);
  return (
    <article className={s.turn} aria-label={`Message ${index + 1}`} aria-busy={busy || undefined} data-last={last || undefined}>
      <div key={versionId} className={s.turnBody}>
        <UserMessage turnId={turnId} message={user} editing={editing} />
        {reply && <Reply turnId={turnId} active={active} count={count} reply={reply} reveal={reveal} feedback={feedback} options={options} />}
      </div>
    </article>
  );
});
