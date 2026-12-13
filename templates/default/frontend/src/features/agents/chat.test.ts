import { expect, it } from "vitest";
import { changes, continues, runReply } from "./chat";
import type { AgentRunDetail, AgentStep } from "./types";

const AT = "2026-12-13T10:00:00+00:00";
const tool: AgentStep = {
  kind: "tool",
  name: "1.1.tool",
  started_at: AT,
  finished_at: AT,
  output: { name: "current_time", arguments: {}, output: "17:00" },
};
const approved: AgentStep = {
  kind: "approval",
  name: "2.1.approval",
  started_at: AT,
  finished_at: AT,
  output: { decision: "approved", by: "dashboard", awaiting: 'Save a note: "Done"' },
};

function run(patch: Partial<AgentRunDetail>): AgentRunDetail {
  return {
    id: "r1",
    session_id: "s1",
    seq: 1,
    agent_id: "a1",
    agent_name: "Ops",
    input: "Save a note",
    status: "queued",
    model: "m",
    turns: 0,
    error: null,
    approval_label: null,
    awaiting: null,
    job_id: "j1",
    job_status: "queued",
    resumable: false,
    created_at: AT,
    updated_at: AT,
    finished_at: null,
    answer: null,
    provider: "OpenAI",
    prompt_key: "agent-ops",
    prompt_version: 1,
    steps: [],
    notes: [],
    usage: { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: 0 },
    attachments: [],
    ...patch,
  };
}

it("says why a queued run waits, and what a running one does", () => {
  expect(runReply(run({}), false).status).toMatch(/worker is offline/);
  expect(runReply(run({}), true).status).toBe("Waiting for the worker");
  expect(runReply(run({ status: "running" }), true).status).toBe("Working on the next step");
  expect(runReply(run({ status: "waiting", awaiting: "Save a note" }), true).status).toBeNull();
});

it("keeps an approval one chip from the wait to the decision", () => {
  const waiting = runReply(run({ status: "waiting", awaiting: 'Save a note: "Done"', steps: [tool] }), true);
  expect(waiting.tools.map((t) => [t.id, t.status])).toEqual([
    ["1.1.tool", "done"],
    ["approval-0", "approval"],
  ]);
  const decided = runReply(run({ status: "completed", answer: "Saved.", steps: [tool, approved] }), true);
  expect(decided.tools.map((t) => [t.id, t.status, t.doneLabel ?? t.label])).toEqual([
    ["1.1.tool", "done", "Ran current_time"],
    ["approval-0", "done", 'Approved: Save a note: "Done"'],
  ]);
  expect(decided.end).toEqual({ text: "Saved." });
});

it("sends only what changed, then the end", () => {
  const waiting = runReply(run({ status: "waiting", awaiting: 'Save a note: "Done"', steps: [tool] }), true);
  const done = runReply(run({ status: "completed", answer: "Saved.", steps: [tool, approved] }), true);
  expect([...changes(waiting, done)]).toEqual([
    { type: "tool", tool: done.tools[1] },
    { type: "text", delta: "Saved." },
  ]);
  const failed = runReply(run({ status: "failed", error: "The provider rejected the request.", steps: [tool] }), true);
  expect([...changes(waiting, failed)].at(-1)).toEqual({ type: "error", message: "The provider rejected the request." });
});

it("goes on in a session while all of its completed turns are on screen", () => {
  const session = { id: "s2", completed: ["c", "d"] };
  expect(continues(null, [])).toBe(false);
  expect(continues(session, ["c", "d"])).toBe(true);
  // Replies from before it started, and turns that failed or stopped, don't count.
  expect(continues(session, ["a", "b", "c", "x", "d", "y"])).toBe(true);
  expect(continues({ id: "s1", completed: [] }, ["a", "x"])).toBe(true);
  // Retrying or editing one of its turns leaves the session.
  expect(continues(session, ["a", "b", "c"])).toBe(false);
  expect(continues(session, ["a", "b"])).toBe(false);
});
