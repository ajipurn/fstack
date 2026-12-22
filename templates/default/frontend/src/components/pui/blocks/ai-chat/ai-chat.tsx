"use client";

import * as Hint from "@radix-ui/react-tooltip";
import { IconArrowDown } from "@tabler/icons-react";
import "../../lib/pui-foundation.css";
import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from "react";
import { flushSync } from "react-dom";
import { overlayScrollbars } from "../../lib/overlay-scrollbars";
import { useReducedMotion } from "../../lib/use-reduced-motion";
import { Composer, type ComposerProps } from "./composer";
import { useFollow } from "./follow";
import { Header, type ChatListing } from "./header";
import { ChatContext, cx, type ChatApi } from "./parts";
import { failReply, finishReply, foldEvent, isActive, stopReply, useReveal, type Reveal } from "./stream";
import { addVersion, answer, appendTurn, branchMessages, findReply, newTurn, setActive, threadFrom, updateReply, visibleTurns, type Thread } from "./thread";
import { TurnView, type ReplyOptions } from "./turn";
import type { AiChatHistoryItem, AiChatMessage, ChatAttachment, ChatFeedback, ChatModel, ChatRespond, ChatSuggestion, ChatTool } from "./types";
import s from "./ai-chat.module.css";

export type {
  AiChatHistoryItem,
  AiChatMessage,
  ChatAttachment,
  ChatFeedback,
  ChatModel,
  ChatReplyStatus,
  ChatRespond,
  ChatRespondOptions,
  ChatRole,
  ChatSource,
  ChatStreamEvent,
  ChatSuggestion,
  ChatTool,
  ChatToolStatus,
} from "./types";

export interface AiChatProps {
  /** Streams one reply for the messages on screen. Stop, a new message and unmounting abort its signal. */
  respond: ChatRespond;
  /** Models in the header menu. They also name and mark the model of each reply. */
  models?: ChatModel[];
  /** Id of the selected model. Controlled: pair it with `onModelChange`. */
  model?: string;
  /** Id of the model selected first. Defaults to the first model. */
  defaultModel?: string;
  /** Takes the place of the model chip and its menu, such as a pui ModelPicker. */
  modelPicker?: ReactNode;
  /** Identifies the open conversation. A new id starts the block over from `initialMessages` and `title`. */
  chatId?: string;
  /** The open conversation, read on mount. A trailing user message is answered once the block first scrolls into view. */
  initialMessages?: AiChatMessage[];
  /** Title of the open conversation. Defaults to one taken from its first message. */
  title?: string;
  /** Earlier conversations in the chat menu, read on mount. Each opens settled at its latest message. Without it the title is plain text. */
  history?: AiChatHistoryItem[];
  /** Up to three prompts in the empty state. */
  suggestions?: ChatSuggestion[];
  /** Heading of the empty state. */
  greeting?: string;
  /** Composer placeholder. */
  placeholder?: string;
  /** Stores picked, dropped or pasted files; the chips become the attachments it resolves to. */
  onAttach?: (files: File[]) => Promise<ChatAttachment[]>;
  /** File types the composer takes, as a file input's `accept`. Other files are refused and announced. */
  accept?: string;
  /** The visible branch, each time it settles: a message sent, a reply finished, an edit, a retry, a version or chat switch, New chat. */
  onMessagesChange?: (messages: AiChatMessage[]) => void;
  /** Muted content at the end of a settled reply's actions row, such as pui GenerationStats or a link. Always visible. */
  renderMeta?: (message: AiChatMessage) => ReactNode;
  /** A reply was rated, or its rating cleared (null). Without it the thumbs are not shown. */
  onFeedback?: (message: AiChatMessage, value: ChatFeedback) => void;
  /** A model was picked. New replies use it; earlier replies keep the mark of the model that wrote them. */
  onModelChange?: (model: ChatModel) => void;
  /** The New chat button or menu item. */
  onNewChat?: () => void;
  /** A tool waiting in "approval" was approved. With `onDeny`, the chip shows Approve and Deny. */
  onApprove?: (tool: ChatTool, message: AiChatMessage) => void;
  /** A tool waiting in "approval" was denied. */
  onDeny?: (tool: ChatTool, message: AiChatMessage) => void;
  /**
   * Draws the composer. Pass false to send from outside through `ref`, such as one ChatComposer under two chats side
   * by side; the empty state then shows the greeting without suggestions.
   */
  composer?: boolean;
  /** A reply started, or settled once its text is all on screen. An outside composer switches Send and Stop on it. */
  onBusyChange?: (busy: boolean) => void;
  /** Sends and stops from outside the block. */
  ref?: Ref<AiChatHandle>;
  /** Accessible name of the card. Name each one when a page holds several, such as two chats compared side by side. */
  label?: string;
  /** Fills a flex column or sized parent (`height: 100%`) instead of `var(--chat-height, 100dvh)`. */
  fill?: boolean;
  className?: string;
}

/** What `ref` gets: the composer's two commands. */
export interface AiChatHandle {
  /** Sends a message in the open chat, as the composer does. A reply still on its way stops first. */
  send: (text: string, attachments?: ChatAttachment[]) => void;
  /** Stops the reply on its way, keeping what is on screen. */
  stop: () => void;
}

interface Chat {
  id: string;
  title?: string;
  group?: string;
  thread: Thread;
  /** Where to reopen it; null for its bottom. */
  scroll: number | null;
}

interface Run {
  chatId: string;
  replyId: string;
  controller: AbortController;
  started: number;
}

let serial = 0;
const uid = (prefix: string) => `${prefix}-${Date.now().toString(36)}${(serial++).toString(36)}`;
const INITIAL_CHAT = "chat-open";

/** The first words of the first question, short enough for the header. */
function titleOf(chat: Chat) {
  if (chat.title) return chat.title;
  const first = chat.thread?.versions[chat.thread.active].user.content.replace(/[`*]/g, "").trim();
  if (!first) return "New chat";
  const words = first.split(/\s+/).slice(0, 6).join(" ");
  return words.length > 40 ? `${words.slice(0, 39).trimEnd()}…` : words.length < first.length ? `${words}…` : words;
}

function useAnnouncer() {
  const [text, setText] = useState("");
  const flip = useRef(false);
  // A trailing no-break space alternates, so the same message twice is still a change to announce.
  const announce = useCallback((message: string) => {
    flip.current = !flip.current;
    setText(flip.current ? `${message}\u00a0` : message);
  }, []);
  return [text, announce] as const;
}

/**
 * A full AI chat: a header with the chat and model menus, a thread of turns that stream in as markdown with reasoning,
 * tools and citations, and a composer. Edits and retries make versions of a turn; `respond` sees the visible branch.
 */
export function AiChat(props: AiChatProps) {
  // A new chatId starts the block over: every piece of its state belongs to one conversation.
  return <ChatBlock key={props.chatId} {...props} />;
}

function ChatBlock({
  respond,
  models,
  model: modelProp,
  defaultModel,
  modelPicker,
  initialMessages,
  title,
  history,
  suggestions,
  greeting = "What are we working on?",
  placeholder = "Ask anything",
  onAttach,
  accept,
  onMessagesChange,
  renderMeta,
  onFeedback,
  onModelChange,
  onNewChat,
  onApprove,
  onDeny,
  composer = true,
  onBusyChange,
  ref,
  label = "AI chat",
  fill,
  className,
}: AiChatProps) {
  const reduced = useReducedMotion();
  const store = useRef<Chat[]>(null);
  store.current ??= [
    { id: INITIAL_CHAT, title, group: history?.[0]?.group, thread: threadFrom(initialMessages ?? []), scroll: null },
    ...(history ?? []).map((item) => ({ id: item.id, title: item.title, group: item.group, thread: threadFrom(item.messages), scroll: null })),
  ];
  const [chats, setChats] = useState(store.current);
  // Every change goes through the store first, so a stop and the question after it in one event both see the latest tree.
  const commit = useCallback((change: (chats: Chat[]) => Chat[]) => {
    store.current = change(store.current!);
    setChats(store.current);
  }, []);
  const changeThread = useCallback(
    (chatId: string, change: (thread: Thread) => Thread) =>
      commit((list) => list.map((chat) => (chat.id === chatId ? { ...chat, thread: change(chat.thread) } : chat))),
    [commit],
  );

  const [openId, setOpenId] = useState(INITIAL_CHAT);
  // The chat on screen, from the moment a switch starts.
  const shownId = useRef(INITIAL_CHAT);
  const [leaving, setLeaving] = useState(false);
  const [chosenId, setChosenId] = useState(defaultModel ?? models?.[0]?.id);
  const modelId = modelProp ?? chosenId;
  const model = models?.find((m) => m.id === modelId);
  const [feedback, setFeedback] = useState<Record<string, ChatFeedback>>({});
  const [editing, setEditing] = useState<string | null>(null);
  const [live, setLive] = useState<{ chatId: string; replyId: string } | null>(null);
  const run = useRef<Run | null>(null);
  const [status, announce] = useAnnouncer();

  const root = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const follow = useFollow(scroller, content, reduced);
  const attachScroller = useCallback((el: HTMLDivElement | null) => {
    scroller.current = el;
    return overlayScrollbars(el);
  }, []);

  const openChat = chats.find((chat) => chat.id === openId) ?? chats[0];
  const liveThread = live && chats.find((chat) => chat.id === live.chatId)?.thread;
  const liveReply = live && liveThread ? findReply(liveThread, live.replyId) : undefined;
  const target = useMemo(
    () => (liveReply ? { id: liveReply.id, content: liveReply.content, final: !isActive(liveReply) } : null),
    [liveReply],
  );
  const settle = useCallback(
    (id: string) => {
      const reply = store.current!.map((chat) => findReply(chat.thread, id)).find(Boolean);
      if (reply?.status === "done") announce("Reply finished");
      if (run.current?.replyId === id) run.current = null;
      setLive((current) => (current?.replyId === id ? null : current));
    },
    [announce],
  );
  const reveal = useReveal(target, settle);
  const revealNow = useRef<Reveal | null>(reveal);

  const elapsedOf = (r: Run) => (performance.now() - r.started) / 1000;

  /** Tells the app the visible branch of a chat on screen, without a reply still on its way: what `respond` would get. */
  const report = (chatId: string) => {
    if (chatId !== shownId.current || !onMessagesChange) return;
    const thread = store.current!.find((chat) => chat.id === chatId)?.thread ?? null;
    onMessagesChange(branchMessages(thread).filter((message) => !isActive(message)));
  };

  /** Stops the reply on its way, keeping what was on screen. */
  const stop = () => {
    const current = run.current;
    if (!current) return;
    current.controller.abort();
    const reply = findReply(store.current!.find((chat) => chat.id === current.chatId)?.thread ?? null, current.replyId);
    const revealing = revealNow.current?.id === current.replyId && revealNow.current.live;
    if (!reply || (!isActive(reply) && !revealing)) return;
    const shown = revealNow.current?.id === current.replyId ? revealNow.current.shown : 0;
    changeThread(current.chatId, (thread) => updateReply(thread, current.replyId, (r) => stopReply(r, shown, elapsedOf(current))));
    announce("Reply stopped");
    report(current.chatId);
  };

  /** Puts a new reply into a chat's tree with `change` and streams it from `respond`. */
  const ask = (chatId: string, change: (thread: Thread, reply: AiChatMessage) => Thread) => {
    stop();
    const reply: AiChatMessage = { id: uid("reply"), role: "assistant", content: "", ...(modelId ? { model: modelId } : {}), status: "thinking" };
    let thread: Thread = null;
    changeThread(chatId, (current) => (thread = change(current, reply)));
    setEditing(null);
    follow.stick();
    const current: Run = { chatId, replyId: reply.id, controller: new AbortController(), started: performance.now() };
    run.current = current;
    setLive({ chatId, replyId: reply.id });
    announce(model ? `${model.name} is replying` : "Replying");
    report(chatId);
    const messages = branchMessages(thread).filter((message) => message.id !== reply.id);
    const read = () => findReply(store.current!.find((chat) => chat.id === chatId)?.thread ?? null, reply.id);
    const patch = (update: (r: AiChatMessage) => AiChatMessage) => changeThread(chatId, (t) => updateReply(t, reply.id, update));
    const conclude = (update: (r: AiChatMessage) => AiChatMessage) => {
      patch(update);
      latest.current.report(chatId);
    };
    const { signal } = current.controller;
    void (async () => {
      try {
        for await (const event of respond(messages, { signal, model, replyId: reply.id })) {
          if (signal.aborted) return;
          if (event.type === "tool" && event.tool.status === "approval") {
            const before = read()?.tools?.find((tool) => tool.id === event.tool.id);
            if (before?.status !== "approval") announce(`Approval needed: ${event.tool.label}`);
          }
          if (event.type === "error") {
            conclude((r) => foldEvent(r, event, elapsedOf(current)));
            announce(`Reply failed: ${event.message}`);
            return;
          }
          patch((r) => foldEvent(r, event, elapsedOf(current)));
        }
        if (!signal.aborted) conclude((r) => finishReply(r, elapsedOf(current)));
      } catch (error) {
        if (signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        conclude((r) => failReply(r, message, elapsedOf(current)));
        announce(`Reply failed: ${message}`);
      }
    })();
  };

  const visibleOf = (chatId: string, turnId: string) =>
    visibleTurns(store.current!.find((chat) => chat.id === chatId)?.thread ?? null).find((v) => v.turn.id === turnId);

  const send = (text: string, attachments: ChatAttachment[] = []) => {
    const user: AiChatMessage = { id: uid("user"), role: "user", content: text, ...(attachments.length ? { attachments } : {}) };
    ask(openId, (thread, reply) => appendTurn(thread, newTurn(user, reply)));
  };

  const switchTo = (id: string, announcement: string) => {
    if (id === openId) return;
    const position = follow.position();
    // An untouched new chat goes away once left.
    commit((list) =>
      list.flatMap((chat) => (chat.id !== openId ? [chat] : chat.thread || chat.id === INITIAL_CHAT ? [{ ...chat, scroll: position }] : [])),
    );
    setEditing(null);
    announce(announcement);
    shownId.current = id;
    report(id);
    if (reduced) setOpenId(id);
    else {
      setLeaving(true);
      window.setTimeout(() => {
        setOpenId(id);
        setLeaving(false);
      }, 100);
    }
  };

  const newChat = () => {
    onNewChat?.();
    // With no chat menu the chat left behind can't be reopened, so its reply stops.
    if (!history) stop();
    if (!openChat.thread) {
      report(openId);
      field.current?.focus();
      return;
    }
    const chat: Chat = { id: uid("chat"), group: history?.[0]?.group, thread: null, scroll: null };
    commit((list) => [chat, ...list]);
    switchTo(chat.id, "New chat");
  };

  const handlers = {
    modelOf: (id: string | undefined) => models?.find((m) => m.id === id),
    report,
    copy: async (text: string, what: string) => {
      try {
        await navigator.clipboard.writeText(text);
        announce(`${what} copied`);
        return true;
      } catch {
        announce(`Couldn't copy the ${what.toLowerCase()}`);
        return false;
      }
    },
    retry: (turnId: string) => {
      const visible = visibleOf(openId, turnId);
      if (!visible) return;
      const user = { ...visible.version.user, id: uid("user") };
      ask(openId, (thread, reply) => addVersion(thread, turnId, user, reply));
    },
    edit: (turnId: string, text: string) => {
      const visible = visibleOf(openId, turnId);
      if (!visible) return;
      const user = { ...visible.version.user, id: uid("user"), content: text };
      ask(openId, (thread, reply) => addVersion(thread, turnId, user, reply));
      field.current?.focus();
    },
    setEditing,
    switchVersion: (turnId: string, index: number) => {
      const visible = visibleOf(openId, turnId);
      if (!visible) return;
      changeThread(openId, (thread) => setActive(thread, turnId, index));
      announce(`Version ${index + 1} of ${visible.turn.versions.length}`);
      report(openId);
    },
    rate: (reply: AiChatMessage, value: ChatFeedback) => {
      setFeedback((all) => ({ ...all, [reply.id]: value }));
      onFeedback?.(reply, value);
      announce(value === "up" ? "Marked as a good response" : value === "down" ? "Marked as a bad response" : "Rating cleared");
    },
    busyChange: (busy: boolean) => onBusyChange?.(busy),
    approve: (tool: ChatTool, reply: AiChatMessage) => onApprove?.(tool, reply),
    deny: (tool: ChatTool, reply: AiChatMessage) => onDeny?.(tool, reply),
    send,
    stop,
    openChat: (id: string) => {
      const chat = store.current!.find((c) => c.id === id);
      if (chat) switchTo(id, `Opened ${titleOf(chat)}`);
    },
    newChat,
    answerTrailing: (versionId: string) => ask(INITIAL_CHAT, (thread, reply) => answer(thread, versionId, reply)),
    pickModel: (id: string) => {
      const next = models?.find((m) => m.id === id);
      if (!next || next.id === modelId) return;
      if (modelProp === undefined) setChosenId(id);
      onModelChange?.(next);
      announce(`Model: ${next.name}`);
    },
  };
  const latest = useRef(handlers);
  useLayoutEffect(() => {
    latest.current = handlers;
    revealNow.current = reveal;
  });
  // Stable entry points for memoized children; each calls the handlers of the latest render.
  const api = useMemo<ChatApi & Pick<typeof handlers, "send" | "stop" | "openChat" | "newChat" | "pickModel">>(
    () => ({
      modelOf: (id) => latest.current.modelOf(id),
      copy: (text, what) => latest.current.copy(text, what),
      retry: (turnId) => latest.current.retry(turnId),
      edit: (turnId, text) => latest.current.edit(turnId, text),
      setEditing: (turnId) => latest.current.setEditing(turnId),
      switchVersion: (turnId, index) => latest.current.switchVersion(turnId, index),
      rate: (reply, value) => latest.current.rate(reply, value),
      approve: (tool, reply) => latest.current.approve(tool, reply),
      deny: (tool, reply) => latest.current.deny(tool, reply),
      send: (text, attachments) => latest.current.send(text, attachments),
      stop: () => latest.current.stop(),
      openChat: (id) => latest.current.openChat(id),
      newChat: () => latest.current.newChat(),
      pickModel: (id) => latest.current.pickModel(id),
    }),
    [],
  );

  // A chat reopens where it was left, or at its latest message.
  useLayoutEffect(() => {
    follow.place(store.current!.find((chat) => chat.id === openId)?.scroll ?? null);
  }, [openId, follow.place]);

  // A trailing question in the opening chat is answered once the block first comes into view.
  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return;
        observer.disconnect();
        const chat = store.current!.find((c) => c.id === INITIAL_CHAT);
        const last = visibleTurns(chat?.thread ?? null).at(-1);
        if (last && !last.version.reply) latest.current.answerTrailing(last.version.id);
      },
      { threshold: 0.2 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useImperativeHandle(ref, () => ({ send: (text, attachments = []) => api.send(text, attachments), stop: api.stop }), [api]);

  // Busy covers the reveal too, so an outside composer turns back to Send when the reply is all on screen.
  const busy = live != null;
  const told = useRef(false);
  useEffect(() => {
    if (busy === told.current) return;
    told.current = busy;
    latest.current.busyChange(busy);
  }, [busy]);

  useEffect(
    () => () => {
      run.current?.controller.abort();
      // A new chatId or an unmount ends the reply, so an outside composer must not stay on Stop.
      if (told.current) latest.current.busyChange(false);
    },
    [],
  );

  const listing = useMemo<ChatListing[]>(
    () => chats.filter((chat) => chat.thread).map((chat) => ({ id: chat.id, title: titleOf(chat), group: chat.group })),
    [chats],
  );
  const visible = visibleTurns(openChat.thread);
  const rateable = onFeedback != null;
  const approvable = onApprove != null && onDeny != null;
  const options = useMemo<ReplyOptions>(() => ({ rateable, approvable, renderMeta }), [rateable, approvable, renderMeta]);

  return (
    <ChatContext value={api}>
      <Hint.Provider delayDuration={180} skipDelayDuration={300}>
        <section ref={root} aria-label={label} className={cx(s.root, className)} data-fill={fill || undefined}>
          <Header
            title={titleOf(openChat)}
            chats={history ? listing : null}
            openId={openChat.id}
            modelPicker={modelPicker}
            model={model}
            models={models}
            onOpenChat={api.openChat}
            onNewChat={api.newChat}
            onModel={api.pickModel}
          />
          <div className={s.body}>
            <div ref={attachScroller} className={s.scroller}>
              <div ref={content} className={s.content}>
                <div key={openChat.id} className={s.pane} data-leaving={leaving || undefined}>
                  {visible.length ? (
                    <div className={s.thread}>
                      {visible.map(({ turn, version }, index) => (
                        <TurnView
                          key={turn.id}
                          turnId={turn.id}
                          versionId={version.id}
                          active={turn.active}
                          count={turn.versions.length}
                          user={version.user}
                          reply={version.reply}
                          index={index}
                          last={index === visible.length - 1}
                          reveal={reveal && version.reply?.id === reveal.id ? reveal : null}
                          feedback={version.reply ? (feedback[version.reply.id] ?? null) : null}
                          editing={editing === turn.id}
                          options={options}
                        />
                      ))}
                    </div>
                  ) : (
                    <div className={s.empty}>
                      <h2 className={s.greeting}>{greeting}</h2>
                      {composer && suggestions?.length ? (
                        <div className={s.suggestions}>
                          {suggestions.slice(0, 3).map((suggestion) => (
                            <button
                              key={suggestion.label}
                              type="button"
                              className={s.suggestion}
                              onClick={() => {
                                // State the hook sets, such as the model, applies to the prompt it precedes.
                                if (suggestion.onSelect) flushSync(suggestion.onSelect);
                                api.send(suggestion.prompt ?? suggestion.label, []);
                              }}
                            >
                              {suggestion.icon != null && <span className={s.suggestionIcon} aria-hidden="true">{suggestion.icon}</span>}
                              {suggestion.label}
                            </button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  )}
                </div>
              </div>
            </div>
            <button
              type="button"
              className={s.jump}
              data-visible={follow.away || undefined}
              inert={!follow.away || undefined}
              aria-label="Jump to latest"
              onClick={follow.stick}
            >
              <IconArrowDown size="var(--pui-icon-md)" strokeWidth="var(--pui-icon-stroke, 2)" aria-hidden />
            </button>
          </div>
          {composer && (
            <div className={s.dock}>
              <Composer
                placeholder={placeholder}
                busy={busy}
                onSend={api.send}
                onStop={api.stop}
                onAttach={onAttach}
                accept={accept}
                announce={announce}
                fieldRef={field}
              />
            </div>
          )}
          <p role="status" className={s.srOnly}>
            {status}
          </p>
        </section>
      </Hint.Provider>
    </ChatContext>
  );
}

export interface ChatComposerProps extends Pick<ComposerProps, "busy" | "onSend" | "onStop" | "onAttach" | "accept"> {
  /** Defaults to "Ask anything". */
  placeholder?: string;
  className?: string;
}

/**
 * AiChat's composer on its own, for chats drawn with `composer={false}`: one composer that sends the same message to
 * each chat's `ref`. It takes its parent's width and announces refused or failed files itself.
 */
export function ChatComposer({ placeholder = "Ask anything", className, ...props }: ChatComposerProps) {
  const [status, announce] = useAnnouncer();
  return (
    <Hint.Provider delayDuration={180} skipDelayDuration={300}>
      <div className={cx(s.composerRoot, className)}>
        <Composer placeholder={placeholder} announce={announce} {...props} />
        <p role="status" className={s.srOnly}>
          {status}
        </p>
      </div>
    </Hint.Provider>
  );
}
