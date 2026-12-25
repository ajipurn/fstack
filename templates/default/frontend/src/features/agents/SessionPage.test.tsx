// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import { SessionPage } from "./SessionPage";
import type { Agent, AgentRunDetail, AgentSession } from "./types";

const at = "2026-12-01T00:00:00Z";
const usage = { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: null };
const agent: Agent = {
  id: "a1",
  name: "Ops",
  description: "",
  provider_id: "p1",
  model: "gpt-test",
  tools: [],
  max_turns: 5,
  temperature: null,
  max_tokens: null,
  reasoning_effort: null,
  prompt_key: "agent-ops",
  revision: 1,
  runs: 1,
  last_run_at: at,
  created_at: at,
  updated_at: at,
  prompt: { id: "v1", version: 1, digest: "d", system: "Help." },
};
const going: AgentRunDetail = {
  id: "r1",
  session_id: "s1",
  seq: 1,
  agent_id: "a1",
  agent_name: "Ops",
  input: "When is the launch?",
  status: "running",
  model: "gpt-test",
  turns: 0,
  error: null,
  approval_label: null,
  awaiting: null,
  job_id: "j1",
  job_status: "running",
  resumable: false,
  created_at: at,
  updated_at: at,
  finished_at: null,
  answer: null,
  provider: "OpenAI",
  prompt_key: "agent-ops",
  prompt_version: 1,
  steps: [],
  notes: [],
  usage,
  attachments: [],
};
const done: AgentRunDetail = { ...going, status: "completed", job_status: "succeeded", finished_at: at, answer: "It is on Friday." };
const sessionOf = (run: AgentRunDetail): AgentSession => ({
  id: "s1",
  agent_id: "a1",
  agent_name: "Ops",
  prompt_key: "agent-ops",
  prompt_version_id: "v1",
  prompt_version: 1,
  provider_id: "p1",
  provider: "OpenAI",
  model: "gpt-test",
  created_by: null,
  created_at: at,
  status: run.status === "running" ? "running" : "idle",
  last_activity_at: at,
  runs: [run],
  calls: [],
  usage,
});

/** Everything is in view: the chat follows a turn once it is, and happy-dom never says so. */
class InView {
  private readonly seen: (entries: { isIntersecting: boolean }[]) => void;
  constructor(seen: InView["seen"]) {
    this.seen = seen;
  }
  observe() {
    queueMicrotask(() => this.seen([{ isIntersecting: true }]));
  }
  disconnect() {}
}

let host: HTMLDivElement;
let root: Root;
let run: AgentRunDetail;
let fault: (() => Response) | null;
let polls: string[];
beforeEach(() => {
  vi.useFakeTimers();
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("IntersectionObserver", InView);
  run = going;
  fault = null;
  polls = [];
  vi.stubGlobal("fetch", async (url: string) => {
    if (/agent-(sessions|runs)/.test(url)) polls.push(url);
    if (fault) return fault();
    if (url === "/api/agents/a1") return Response.json(agent);
    if (url === "/api/agent-sessions/s1") return Response.json(sessionOf(run));
    if (url === "/api/agent-runs/r1") return Response.json(run);
    return Response.json(url === "/api/providers" ? [] : {});
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
async function open() {
  await act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/agents/a1/sessions/s1"]}>
          <Routes>
            <Route path="/agents/:agentId/sessions/:sessionId" element={<SessionPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await wait(3000);
}

it("follows a session through an outage, its chat too", async () => {
  await open();
  expect(host.textContent).toContain("Running");
  fault = () => new Response("<h1>502 Bad Gateway</h1>", { status: 502 });
  await wait(20_000);

  fault = null;
  run = done;
  await wait(4000);
  await wait(4000); // the chat types out what the poll brought
  expect(host.textContent).not.toContain("Running");
  expect(host.querySelector('section[aria-label="AI chat"]')?.textContent).toContain("It is on Friday.");
});

it("stops asking for a session that was deleted", async () => {
  await open();
  fault = () => Response.json({ detail: "Not found." }, { status: 404 });
  await wait(3000);
  expect(host.textContent).toContain("Session not found");
  polls = [];
  await wait(20_000);
  expect(polls).toEqual([]);
});
