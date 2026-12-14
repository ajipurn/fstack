// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import { AgentsPage } from "./AgentsPage";
import type { AgentSummary } from "./types";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const agent = (id: string, name: string): AgentSummary => ({
  id,
  name,
  description: "",
  provider_id: "p1",
  model: "mock-chat",
  tools: [],
  max_turns: 8,
  reasoning_effort: null,
  temperature: null,
  max_tokens: null,
  prompt_key: `agent-${id}`,
  revision: 1,
  runs: 0,
  last_run_at: null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

let host: HTMLDivElement;
let root: Root;
let agents: AgentSummary[];
let deleted: string[];

beforeEach(() => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  agents = [agent("a1", "Ops Helper"), agent("a2", "Receipt Reader"), agent("a3", "Triage")];
  deleted = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        const id = url.split("/").pop()!;
        deleted.push(id);
        agents = agents.filter((a) => a.id !== id);
        return new Response(null, { status: 204 });
      }
      if (url.startsWith("/api/providers")) return Response.json([{ id: "p1", enabled: true }]);
      return Response.json(agents);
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

const settle = () => act(async () => new Promise((r) => setTimeout(r, 50)));
async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter>
          <AgentsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const row = (name: string) => [...host.querySelectorAll<HTMLElement>("tbody tr[data-key]")].find((tr) => tr.textContent?.includes(name))!;
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (scope: ParentNode, text: string) => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;

it("asks before deleting an agent from its row, and deletes nothing on Cancel", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete Receipt Reader"]')!.click());
  expect(dialog()?.textContent).toContain("Delete Receipt Reader?");
  await act(async () => button(dialog()!, "Cancel").click());
  await settle();
  expect(deleted).toEqual([]);

  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete Receipt Reader"]')!.click());
  await act(async () => button(dialog()!, "Delete agent").click());
  await settle();
  expect(deleted).toEqual(["a2"]);
  expect(row("Receipt Reader")).toBeUndefined();
});

it("deletes every ticked agent after one confirmation", async () => {
  await render();
  await act(async () => row("Ops Helper").querySelector<HTMLElement>(`[aria-label="Select"]`)!.click());
  await act(async () => row("Triage").querySelector<HTMLElement>(`[aria-label="Select"]`)!.click());
  await settle();
  const toolbar = document.querySelector<HTMLElement>(".selection-dock")!;
  expect(toolbar.textContent).toContain("agents");
  await act(async () => [...toolbar.querySelectorAll("button")].find((b) => b.textContent?.includes("Delete"))!.click());
  expect(deleted).toEqual([]);
  expect(dialog()?.textContent).toContain("Delete 2 agents?");
  await act(async () => button(dialog()!, "Delete 2 agents").click());
  await settle();
  expect(deleted.sort()).toEqual(["a1", "a3"]);
  expect(host.querySelectorAll("tbody tr[data-selected]")).toHaveLength(0);
  expect(row("Receipt Reader")).toBeDefined();
});
