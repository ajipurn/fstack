import type { AiChatMessage } from "./types";

/**
 * A conversation as a version tree. Each turn holds the versions an edit or a retry made of it; each version holds its
 * user message, its reply (absent until one is requested) and the turn that followed it. The visible thread walks the
 * active version of each turn, so later turns belong to the version they followed.
 */
export interface Version {
  id: string;
  user: AiChatMessage;
  reply?: AiChatMessage;
  next: Turn | null;
}

export interface Turn {
  id: string;
  versions: Version[];
  active: number;
}

export type Thread = Turn | null;

export interface VisibleTurn {
  turn: Turn;
  version: Version;
}

export function newTurn(user: AiChatMessage, reply?: AiChatMessage): Turn {
  return { id: user.id, versions: [{ id: user.id, user, reply, next: null }], active: 0 };
}

/** Pairs each user message with the assistant message after it. Assistant messages with no user message before them are dropped. */
export function threadFrom(messages: readonly AiChatMessage[]): Thread {
  let thread: Thread = null;
  for (let i = 0; i < messages.length; i++) {
    const user = messages[i];
    if (user.role !== "user") continue;
    const reply = messages[i + 1]?.role === "assistant" ? messages[i + 1] : undefined;
    thread = appendTurn(thread, newTurn(user, reply));
  }
  return thread;
}

export function visibleTurns(thread: Thread): VisibleTurn[] {
  const out: VisibleTurn[] = [];
  for (let turn = thread; turn; ) {
    const version = turn.versions[turn.active];
    out.push({ turn, version });
    turn = version.next;
  }
  return out;
}

/** The messages on screen, in order: what `respond` receives. */
export function branchMessages(thread: Thread): AiChatMessage[] {
  return visibleTurns(thread).flatMap(({ version }) => (version.reply ? [version.user, version.reply] : [version.user]));
}

/** Adds a turn after the last visible one. */
export function appendTurn(thread: Thread, turn: Turn): Thread {
  if (!thread) return turn;
  const active = thread.versions[thread.active];
  return replaceVersion(thread, thread.active, { ...active, next: appendTurn(active.next, turn) });
}

/** An edit or a retry: a new version of the turn, made active, with nothing after it yet. */
export function addVersion(thread: Thread, turnId: string, user: AiChatMessage, reply?: AiChatMessage): Thread {
  return rewrite(thread, (turn) =>
    turn.id === turnId
      ? { ...turn, versions: [...turn.versions, { id: user.id, user, reply, next: null }], active: turn.versions.length }
      : undefined,
  );
}

/** Gives a version that has no reply yet (a trailing question) its reply. */
export function answer(thread: Thread, versionId: string, reply: AiChatMessage): Thread {
  return rewrite(thread, (turn) => {
    const at = turn.versions.findIndex((v) => v.id === versionId);
    return at < 0 ? undefined : replaceVersion(turn, at, { ...turn.versions[at], reply });
  });
}

export function setActive(thread: Thread, turnId: string, index: number): Thread {
  return rewrite(thread, (turn) =>
    turn.id === turnId ? { ...turn, active: Math.max(0, Math.min(turn.versions.length - 1, index)) } : undefined,
  );
}

/** Updates a reply wherever it sits, on screen or in a version that is not. */
export function updateReply(thread: Thread, replyId: string, update: (reply: AiChatMessage) => AiChatMessage): Thread {
  return rewrite(thread, (turn) => {
    const at = turn.versions.findIndex((v) => v.reply?.id === replyId);
    if (at < 0) return undefined;
    const version = turn.versions[at];
    return replaceVersion(turn, at, { ...version, reply: update(version.reply!) });
  });
}

export function findReply(thread: Thread, replyId: string): AiChatMessage | undefined {
  for (const version of thread?.versions ?? []) {
    const found = version.reply?.id === replyId ? version.reply : findReply(version.next, replyId);
    if (found) return found;
  }
  return undefined;
}

function replaceVersion(turn: Turn, index: number, version: Version): Turn {
  return { ...turn, versions: turn.versions.map((v, i) => (i === index ? version : v)) };
}

/** Copies the path to the first turn `edit` changes and shares everything else. */
function rewrite(thread: Thread, edit: (turn: Turn) => Turn | undefined): Thread {
  if (!thread) return thread;
  const edited = edit(thread);
  if (edited) return edited;
  let changed = false;
  const versions = thread.versions.map((version) => {
    const next = rewrite(version.next, edit);
    if (next === version.next) return version;
    changed = true;
    return { ...version, next };
  });
  return changed ? { ...thread, versions } : thread;
}
