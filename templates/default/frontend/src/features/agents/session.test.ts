import { expect, it } from "vitest";
import { sessionMessages, sessionTimeline, sessionTrace, spansOf, usageOf } from "./session";
import type { AgentSession, AgentSessionCall, AgentSessionRun, AgentStep } from "./types";

const at = (second: number) => new Date(Date.UTC(2026, 11, 13, 10, 0, second)).toISOString();

const call = (id: string, run_id: string, cost_usd: number | null = 0.001): AgentSessionCall => ({
  id,
  run_id,
  status: "ok",
  error: null,
  input_tokens: 100,
  output_tokens: 20,
  cost_usd,
  latency_ms: 900,
  created_at: at(1),
});

const note = { id: "k1", name: "save_note", arguments: { text: "Friday" } };
const steps: AgentStep[] = [
  { kind: "model", name: "model turn 1", started_at: at(1), finished_at: at(2), output: { text: "", calls: [note], call_id: "c1" } },
  {
    kind: "approval",
    name: "approval 1.1",
    started_at: at(8),
    finished_at: at(8),
    output: { decision: "approved", by: "dashboard", awaiting: "Save a note: “Friday”" },
  },
  { kind: "tool", name: "tool 1.1 save_note", started_at: at(8), finished_at: at(9), output: { name: "save_note", arguments: note.arguments, output: "Saved note" } },
  { kind: "model", name: "model turn 2", started_at: at(9), finished_at: at(10), output: { text: "Saved it.", calls: [], call_id: "c2" } },
];

function run(over: Partial<AgentSessionRun>): AgentSessionRun {
  return {
    id: "r1",
    session_id: "s1",
    seq: 1,
    agent_id: "a1",
    agent_name: "Ops",
    input: "Note that the launch moves to Friday.",
    status: "completed",
    model: "gpt-test",
    turns: 2,
    error: null,
    approval_label: null,
    awaiting: null,
    job_id: "j1",
    job_status: "succeeded",
    resumable: false,
    created_at: at(0),
    updated_at: at(10),
    finished_at: at(10),
    answer: "Saved it.",
    attachments: [],
    steps,
    ...over,
  };
}

const session: AgentSession = {
  id: "s1",
  agent_id: "a1",
  agent_name: "Ops",
  prompt_key: "agent-ops",
  prompt_version_id: "v1",
  prompt_version: 1,
  provider_id: "p1",
  provider: "OpenAI",
  model: "gpt-test",
  created_by: "dashboard",
  created_at: at(0),
  status: "waiting",
  last_activity_at: at(13),
  runs: [
    run({}),
    run({
      id: "r2",
      seq: 2,
      input: "And another",
      status: "waiting",
      answer: null,
      approval_label: "1.1",
      awaiting: "Save a note: “Monday”",
      turns: 1,
      created_at: at(11),
      finished_at: null,
      steps: [{ kind: "model", name: "model turn 1", started_at: at(11), finished_at: at(13), output: { text: "", calls: [note], call_id: "c3" } }],
    }),
  ],
  calls: [call("c1", "r1"), call("c2", "r1"), call("c3", "r2")],
  usage: { calls: 3, input_tokens: 300, output_tokens: 60, cost_usd: 0.003 },
};

it("traces each turn, its model turns, and each call after its approval", () => {
  const [first, second] = sessionTrace(session);
  expect(first).toMatchObject({ id: "turn:r1", label: "Turn 1", state: "ok", end: at(10) });
  expect(first.children.map((span) => [span.label, span.call?.id])).toEqual([
    ["Model turn 1", "c1"],
    ["Model turn 2", "c2"],
  ]);
  // The approval waited from the model's answer to the decision.
  expect(first.children[0].children.map((span) => [span.kind, span.label, span.start, span.end])).toEqual([
    ["approval", "Approved", at(2), at(8)],
    ["tool", "save_note", at(8), at(9)],
  ]);
  // A call still waiting for a person is an open approval, under the id it keeps once decided.
  expect(second.state).toBe("waiting");
  expect(second.children[0].children).toMatchObject([{ id: "r2:approval 1.1", label: "Awaiting approval", state: "waiting", end: null, step: null }]);
  expect(spansOf([first]).map((span) => span.id)).toEqual([
    "turn:r1",
    "r1:model turn 1",
    "r1:approval 1.1",
    "r1:tool 1.1 save_note",
    "r1:model turn 2",
  ]);
});

it("puts the model turns, calls and waits on the timeline, in seconds from the session's start", () => {
  const timeline = sessionTimeline(session, sessionTrace(session));
  expect(timeline.agents).toEqual([{ id: "agent", name: "Ops", model: "gpt-test" }]);
  expect(timeline.spans.map((span) => [span.kind, span.start, span.end])).toEqual([
    ["thinking", 1, 2],
    ["waiting", 2, 8],
    ["tool", 8, 9],
    ["thinking", 9, 10],
    ["thinking", 11, 13],
    ["waiting", 13, undefined],
  ]);
  expect(timeline.spans[0]).toMatchObject({ tokens: 120, cost: 0.001, id: "r1:model turn 1" });
  expect(timeline.spans.at(-1)?.detail).toBe("Save a note: “Monday”");
});

it("opens the chat on the turns so far, ending with the input of one still going", () => {
  const messages = sessionMessages(session);
  expect(messages.map((m) => [m.id, m.role, m.status ?? null])).toEqual([
    ["u-r1", "user", null],
    ["r1", "assistant", "done"],
    ["u-r2", "user", null],
  ]);
  expect(messages[1].content).toBe("Saved it.");
  expect(messages[1].tools?.map((tool) => tool.status)).toEqual(["done", "done"]);
  const failed = sessionMessages({ ...session, runs: [run({ status: "failed", answer: null, error: "Boom." })] });
  expect(failed[1]).toMatchObject({ status: "error", error: "Boom." });
});

it("adds up what the requests used, unpriced once one is", () => {
  expect(usageOf(session.calls)).toEqual({ calls: 3, input_tokens: 300, output_tokens: 60, cost_usd: 0.003 });
  expect(usageOf([call("c1", "r1"), call("c2", "r1", null)]).cost_usd).toBeNull();
});

it("cuts the quiet between turns on the timeline, so a turn days later stays in view", () => {
  const week = 7 * 24 * 3600 * 1000;
  const later = (iso: string) => new Date(Date.parse(iso) + week).toISOString();
  const [first, second] = session.runs;
  const moved = {
    ...second,
    created_at: later(second.created_at),
    steps: second.steps.map((step) => ({ ...step, started_at: later(step.started_at), finished_at: later(step.finished_at) })),
  };
  const spread = { ...session, runs: [first, moved] };
  const timeline = sessionTimeline(spread, sessionTrace(spread));
  // Turn 1 ends at 10 s; turn 2 starts TURN_GAP (2 s) after it, its model turn 2 s later.
  expect(timeline.spans.slice(-2).map((span) => [span.kind, span.start, span.end])).toEqual([
    ["thinking", 12, 14],
    ["waiting", 14, undefined],
  ]);
  // The live clock counts on the same cut axis.
  expect(timeline.startedAt).toBe(Date.parse(session.created_at) + week - 1000);
});

it("tells a call that never ran from one that did, and when a stopped turn stopped", () => {
  const rejected: AgentStep[] = steps.map((step) =>
    step.kind === "approval"
      ? { ...step, output: { ...step.output, decision: "rejected" } }
      : step.kind === "tool"
        ? { ...step, output: { ...step.output, ran: false } }
        : step,
  );
  const unknown: AgentStep[] = steps
    .filter((step) => step.kind !== "approval")
    .map((step) => (step.kind === "tool" ? { ...step, output: { ...step.output, ran: false } } : step));
  const states = (journal: AgentStep[]) =>
    spansOf(sessionTrace({ ...session, runs: [run({ steps: journal })] }))
      .filter((span) => span.kind !== "turn" && span.kind !== "model")
      .map((span) => [span.label, span.state]);
  expect(states(steps)).toEqual([
    ["Approved", "ok"],
    ["save_note", "ok"],
  ]);
  expect(states(rejected)).toEqual([
    ["Rejected", "failed"],
    ["save_note", "stopped"],
  ]);
  expect(states(unknown)).toEqual([["save_note", "failed"]]);
  const stopped = run({ status: "interrupted", resumable: true, finished_at: null, updated_at: at(5) });
  expect(sessionTrace({ ...session, runs: [stopped] })[0]).toMatchObject({ state: "stopped", end: at(5) });
});
