// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import { FlowRunPage } from "./FlowRunPage";
import type { FlowRunDetail } from "./types";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const at = "2026-12-01T00:00:00Z";
const later = (seconds: number) => new Date(Date.parse(at) + seconds * 1000).toISOString();
const run = (id: string, patch: Partial<FlowRunDetail>): FlowRunDetail => ({
  id,
  flow: "digest",
  title: "Digest",
  provider_id: "p1",
  provider: "OpenAI",
  model: "gpt-5.4-mini",
  status: "completed",
  error: null,
  job_id: "j1",
  job_status: "succeeded",
  resumable: false,
  created_by: null,
  created_at: at,
  updated_at: at,
  finished_at: later(3),
  usage: { calls: 1, input_tokens: 120, output_tokens: 40, cost_usd: null },
  input: { text: "Quarterly notes" },
  output: { text: "Quarterly notes", summary: "Short." },
  checkpoints: [
    {
      id: "c1",
      invoke_id: "i1",
      node: "summarize",
      prev_node: "__start__",
      step: 1,
      updated_fields: ["summary"],
      attempt: 1,
      dispatch_id: null,
      updates: { summary: "Short." },
      created_at: later(1.2),
    },
  ],
  calls: [],
  ...patch,
});

let host: HTMLDivElement;
let root: Root;
let runs: Record<string, FlowRunDetail>;
let requests: string[];

beforeEach(() => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  runs = {
    done: run("done", {}),
    going: run("going", { status: "running", job_status: "running", finished_at: null, output: null }),
    stopped: run("stopped", { status: "interrupted", job_status: "interrupted", resumable: true, finished_at: null, output: null }),
  };
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (method !== "GET") requests.push(`${method} ${url}`);
      const id = /^\/api\/flows\/runs\/([^/]+)/.exec(url)?.[1];
      if (id && method === "DELETE") {
        delete runs[id];
        return new Response(null, { status: 204 });
      }
      if (id && runs[id]) return Response.json(runs[id]);
      if (id) return Response.json({ detail: "Not found." }, { status: 404 });
      return Response.json({});
    }),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

function Where() {
  return <p data-where>{useLocation().pathname}</p>;
}

const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
async function render(runId: string) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/flows/digest/runs/${runId}`]}>
          <Routes>
            <Route path="/flows/:name" element={<Where />} />
            <Route path="/flows/:name/runs/:runId" element={<FlowRunPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (scope: ParentNode, text: string) => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === text);

it("asks before deleting a run, then deletes it and goes back to its flow", async () => {
  await render("done");
  await act(async () => button(host, "Delete run")!.click());
  expect(dialog()?.textContent).toContain("Delete this run?");
  await act(async () => button(dialog()!, "Cancel")!.click());
  await settle();
  expect(requests).toEqual([]);

  await act(async () => button(host, "Delete run")!.click());
  await act(async () => button(dialog()!, "Delete run")!.click());
  await settle();
  expect(requests).toEqual(["DELETE /api/flows/runs/done"]);
  expect(host.querySelector("[data-where]")?.textContent).toBe("/flows/digest");
});

it("offers Cancel while the run moves", async () => {
  await render("going");
  expect(button(host, "Resume")).toBeUndefined();
  await act(async () => button(host, "Cancel run")!.click());
  await settle();
  expect(requests).toEqual(["POST /api/flows/runs/going/cancel"]);
});

it("offers Resume once the run stopped part-way", async () => {
  await render("stopped");
  expect(button(host, "Cancel run")).toBeUndefined();
  await act(async () => button(host, "Resume")!.click());
  await settle();
  expect(requests).toEqual(["POST /api/flows/runs/stopped/resume"]);
});

it("lists each finished step, opens what it returned, and calls an unpriced run so", async () => {
  await render("done");
  const step = [...host.querySelectorAll<HTMLElement>("tbody tr[data-key]")].find((tr) => tr.textContent?.includes("summarize"))!;
  expect(step.textContent).toContain("+1.2s");
  await act(async () => step.click());
  await settle();
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain('"summary": "Short."');
  expect(host.textContent).toContain("unpriced");
});
