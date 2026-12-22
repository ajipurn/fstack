import type { ReactNode } from "react";

export type ChatRole = "user" | "assistant";

export interface ChatModel {
  id: string;
  name: string;
  /** The provider, right-aligned in the model menu. */
  note?: string;
  mark?: ReactNode;
}

export interface ChatSource {
  title: string;
  url: string;
  domain?: string;
  snippet?: string;
  mark?: ReactNode;
}

/** "approval" waits for a person: the chip offers Approve and Deny when the block has `onApprove` and `onDeny`. */
export type ChatToolStatus = "running" | "approval" | "done" | "error";

export interface ChatTool {
  id: string;
  /** While it runs, such as "Searching the web". */
  label: string;
  /** Once it is done, such as "Searched the web". Defaults to `label`. */
  doneLabel?: string;
  status: ChatToolStatus;
  /** Muted after the label, such as "4 sources" or "40,213,880 rows". */
  summary?: string;
  icon?: ReactNode;
  /** A search lists its sources when opened. */
  sources?: ChatSource[];
  /** A query shows its input and output when opened. */
  input?: string;
  output?: string;
}

export interface ChatAttachment {
  /** The app's id for the stored file, from `onAttach`. */
  id?: string;
  name: string;
  size?: number;
  /** MIME type. An `image/*` attachment with a `url` shows as a thumbnail. */
  type?: string;
  /** Where the stored file can be shown, from `onAttach`. */
  url?: string;
}

export type ChatReplyStatus = "thinking" | "streaming" | "done" | "stopped" | "error";

export interface AiChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  /** Assistant: id of the model that wrote it. */
  model?: string;
  /** Markdown, like `content`. */
  reasoning?: string;
  /** Seconds the model thought for. */
  thoughtFor?: number;
  tools?: ChatTool[];
  /** 1-based targets for `[n]` citations in the content. */
  sources?: ChatSource[];
  status?: ChatReplyStatus;
  error?: string;
  /** A line under the reply head while it thinks or streams, such as "Waiting in the queue". */
  statusText?: string;
  attachments?: ChatAttachment[];
}

export type ChatStreamEvent =
  | { type: "reasoning"; delta: string }
  | { type: "reasoning-end"; seconds?: number }
  | { type: "tool"; tool: ChatTool }
  | { type: "sources"; sources: ChatSource[] }
  | { type: "text"; delta: string }
  /** Sets the reply's status line; null clears it. */
  | { type: "status"; text: string | null }
  | { type: "error"; message: string };

export interface ChatRespondOptions {
  /** Aborted by Stop, by a new message and by unmounting. */
  signal: AbortSignal;
  /** The selected model, when the block knows it from `models`. */
  model: ChatModel | undefined;
  /** Id of the reply being written, the one `renderMeta` and `onMessagesChange` later see. */
  replyId: string;
}

export type ChatRespond = (messages: AiChatMessage[], options: ChatRespondOptions) => AsyncIterable<ChatStreamEvent>;

export interface AiChatHistoryItem {
  id: string;
  title: string;
  group?: string;
  messages: AiChatMessage[];
}

export interface ChatSuggestion {
  label: string;
  /** Sent instead of the label. */
  prompt?: string;
  icon?: ReactNode;
  /** Called right before the prompt is sent. */
  onSelect?: () => void;
}

export type ChatFeedback = "up" | "down" | null;
