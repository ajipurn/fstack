import { AiChat, type AiChatMessage, type ChatRespond } from "@/components/pui/blocks/ai-chat/ai-chat";
import { Button } from "@/components/pui/button/button";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { useCan } from "../../app/session";
import { errorMessage } from "../../lib/api";
import { tokens, usd } from "../../lib/format";
import { useChatAttach, useHealth, useProviders } from "../../lib/hooks";
import { notify } from "../../lib/notify";
import { changes, continues, pause, runReply, type ChatSession, type RunReply } from "./chat";
import { cancelRun, decideRun, readRun, sendToSession, startSession } from "./hooks";
import { canCancel } from "./runs";
import { askedId, ongoing, sessionMessages, usageOf } from "./session";
import type { Agent, AgentRunDetail, AgentRunStatus, AgentSession, AgentUsage } from "./types";

const ACCEPT = "image/png,image/jpeg,image/gif,image/webp";

/** A session's conversation: its turns so far (read when it mounts), and a composer whose
 * messages are the session's next turns. A turn still going when it mounts is followed. With no
 * `session`, the first message starts one. A retry or an edit of one of its replies starts a new
 * session from that message, and so does a message after New chat: `onStarted` names it. */
export function SessionChat({
  agent,
  session,
  onStarted,
  onNewChat,
  onShow,
}: {
  agent: Agent;
  session: AgentSession | null;
  onStarted: (sessionId: string) => void;
  onNewChat: () => void;
  /** Show this run's turn in the trace. */
  onShow: (runId: string) => void;
}) {
  const providers = useProviders();
  const worker = useHealth().data?.worker;
  const upload = useChatAttach();
  // Without agents.run the conversation is read-only: no composer.
  const canRun = useCan("agents.run");
  const [initial] = useState(() => (session ? sessionMessages(session) : []));
  // The session the messages go on in, and the run of a turn that was going when the chat opened.
  const talk = useRef<ChatSession | null>(
    session ? { id: session.id, completed: session.runs.filter((run) => run.status === "completed").map((run) => run.id) } : null,
  );
  const follow = useRef(session?.runs.findLast(ongoing)?.id ?? null);
  // The run each live reply follows, by reply id.
  const [runs, setRuns] = useState<Record<string, AgentRunDetail>>({});

  const provider = providers.data?.find((p) => p.id === agent.provider_id);
  const blocked = !agent.prompt
    ? "Its instructions have no active version: publish one in Prompts."
    : providers.isSuccess && !provider
      ? "Its provider was removed: pick another in Settings."
      : provider && !provider.enabled
        ? `${provider.name} is disabled: turn it on in Configure → Providers, or pick another provider in Settings.`
        : null;
  // Leaving the page aborts the reply too, and so does New chat, but both leave its run going:
  // Stop, another message, a retry or an edit cancel it. This cleanup runs before AiChat's,
  // which aborts; New chat aborts right after `onNewChat`, in the same task.
  const gone = useRef(false);
  const leaving = useRef(false);
  useLayoutEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
    };
  }, []);
  // AiChat keeps the `respond` it was given: it reads these as they are when it sends.
  const now = useRef({ blocked, online: worker?.online, onStarted });
  useEffect(() => {
    now.current = { blocked, online: worker?.online, onStarted };
  });

  const respond = useCallback<ChatRespond>(
    async function* (messages, { signal, replyId }) {
      const asked = messages.at(-1);
      if (asked?.role !== "user") return;
      const following = follow.current !== null && asked.id === askedId(follow.current) ? follow.current : null;
      follow.current = null;
      if (!following && now.current.blocked) {
        yield { type: "error", message: now.current.blocked };
        return;
      }
      const body = { input: asked.content, attachments: (asked.attachments ?? []).flatMap((a) => (a.id ? [a.id] : [])) };
      const before = messages.slice(0, -1).flatMap((m) => (m.role === "assistant" ? [m.id] : []));
      // The turn this reply follows: the request that makes it, then the run as last read. Stop
      // and a new message cancel it within the abort itself, so the next message, which AiChat
      // starts right after, finds the cancel to wait for. The requests that make a run aren't
      // aborted with the reply: a run they made goes on, so Stop cancels it once they answer.
      let live: { session: ChatSession | null; run: Promise<{ id: string; status: AgentRunStatus }> } | null = null;
      const stop = () => {
        if (!live || gone.current || leaving.current) return;
        const cancelled = live.run.then((run) => (canCancel(run.status) ? cancelRun(run.id) : undefined)).catch(() => undefined);
        if (live.session) live.session.settling = cancelled;
      };
      signal.addEventListener("abort", stop, { once: true });
      try {
        let session: ChatSession;
        let run: AgentRunDetail;
        try {
          if (following && talk.current) {
            session = talk.current;
            live = { session, run: Promise.resolve({ id: following, status: "running" }) };
            run = await readRun(following, signal);
          } else if (continues(talk.current, before)) {
            session = talk.current;
            await session.settling;
            signal.throwIfAborted();
            const posted = sendToSession(session.id, body);
            live = { session, run: posted };
            run = await posted;
          } else {
            const posted = startSession(agent.id, body);
            live = { session: null, run: posted.then((started) => ({ id: started.runs[0].id, status: "queued" as const })) };
            const started = await posted;
            signal.throwIfAborted();
            session = { id: started.id, completed: [] };
            talk.current = session;
            live = { session, run: live.run };
            now.current.onStarted(started.id);
            run = await readRun(started.runs[0].id, signal);
          }
          signal.throwIfAborted();
        } catch (error) {
          if (signal.aborted) throw error;
          yield { type: "error", message: errorMessage(error) };
          return;
        }
        let shown: RunReply | null = null;
        for (;;) {
          const current = run;
          live = { session, run: Promise.resolve(run) };
          setRuns((all) => ({ ...all, [replyId]: current }));
          const reply = runReply(run, now.current.online);
          // Before the reply's last events: AiChat stops reading a reply at its error.
          if (run.status === "completed") session.completed.push(replyId);
          yield* changes(shown, reply);
          shown = reply;
          if (reply.end) return;
          await pause(1500, signal);
          run = await readRun(run.id, signal);
        }
      } catch (error) {
        if (signal.aborted) throw error;
        yield { type: "error", message: errorMessage(error) };
      } finally {
        signal.removeEventListener("abort", stop);
      }
    },
    [agent.id],
  );

  function decide(message: AiChatMessage, body: { decision: "approved" } | { decision: "rejected"; reason: string }) {
    const run = runs[message.id];
    // The call this reply's chip shows: the run as last read, which the chip was drawn from.
    const label = run?.approval_label;
    if (!run || !label) return;
    decideRun(run.id, { ...body, approval_label: label }).catch((error) => notify.error(errorMessage(error)));
  }

  /** A reply's run and what it used: a live one's as last read, an earlier one's from the session. */
  function usedBy(message: AiChatMessage): { runId: string; usage: AgentUsage } | null {
    const run = runs[message.id];
    if (run) return { runId: run.id, usage: run.usage };
    if (!session?.runs.some((r) => r.id === message.id)) return null;
    return { runId: message.id, usage: usageOf(session.calls.filter((call) => call.run_id === message.id)) };
  }

  return (
    <AiChat
      initialMessages={initial}
      respond={respond}
      greeting="What should the agent work on?"
      placeholder="Message the agent…"
      composer={canRun}
      onAttach={upload}
      accept={ACCEPT}
      onNewChat={() => {
        talk.current = null;
        follow.current = null;
        leaving.current = true;
        queueMicrotask(() => (leaving.current = false));
        onNewChat();
      }}
      renderMeta={(message) => {
        const used = usedBy(message);
        if (!used) return null;
        const { usage } = used;
        return (
          <span className="flex items-center gap-2">
            <span className="tabular-nums">{`${tokens(usage.input_tokens + usage.output_tokens)} tok · ${usage.cost_usd === null ? "unpriced" : usd(usage.cost_usd, { precise: true })}`}</span>
            <Button size="xs" variant="ghost" onClick={() => onShow(used.runId)}>
              Trace
            </Button>
          </span>
        );
      }}
      onApprove={(_, message) => decide(message, { decision: "approved" })}
      onDeny={(_, message) => decide(message, { decision: "rejected", reason: "Denied in the chat." })}
    />
  );
}
