// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import { FlowPage } from "./FlowPage";
import type { FlowRunDetail, FlowSummary } from "./types";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const at = "2026-12-01T00:00:00Z";
const DIGEST: FlowSummary = {
  name: "digest",
  title: "Digest",
  about: "Summarizes a text, then writes its headline and key points side by side.",
  input_schema: { title: "DigestInput", type: "object", properties: { text: { title: "Text", type: "string", description: "The text to digest" } }, required: ["text"] },
  prompts: ["digest-summarize", "digest-headline"],
  runs: 0,
  last_run_at: null,
};
const RUN: FlowRunDetail = {
  id: "r1",
  flow: "digest",
  title: "Digest",
  provider_id: "p1",
  provider: "OpenAI",
  model: "gpt-5.4-mini",
  status: "queued",
  error: null,
  job_id: "j1",
  job_status: "queued",
  resumable: false,
  created_by: null,
  created_at: at,
  updated_at: at,
  finished_at: null,
  usage: { calls: 0, input_tokens: 0, output_tokens: 0, cost_usd: null },
  input: { text: "Quarterly notes" },
  output: null,
  checkpoints: [],
  calls: [],
};

let host: HTMLDivElement;
let root: Root;
let posted: unknown[];
/** What POST /flows/digest/runs answers. */
let answer: () => Response;

beforeEach(() => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  posted = [];
  answer = () => Response.json(RUN, { status: 201 });
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url === "/api/flows/digest/runs") {
        posted.push(JSON.parse(String(init.body)));
        return answer();
      }
      if (url.startsWith("/api/flows/runs")) return Response.json([], { headers: { "X-Total-Count": "0" } });
      if (url === "/api/flows") return Response.json([DIGEST]);
      if (url === "/api/providers") return Response.json([{ id: "p1", name: "OpenAI", kind: "openai", base_url: "", enabled: true, models: ["gpt-5.4-mini"] }]);
      if (url === "/api/providers/p1/models") return Response.json([{ id: "gpt-5.4-mini", name: null, context: null, input: null, output: null, reasoning: false }]);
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
async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={["/flows/digest"]}>
          <Routes>
            <Route path="/flows/:name" element={<FlowPage />} />
            <Route path="/flows/:name/runs/:runId" element={<Where />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const run = () => [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Run flow")!;
async function type(text: string) {
  const field = host.querySelector("textarea")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

it("runs the flow on the input its form makes, on the provider's model, and opens the new run", async () => {
  await render();
  expect(host.textContent).toContain("The text to digest. Required.");
  expect(run().disabled).toBe(true);
  await type("Quarterly notes");
  await act(async () => run().click());
  await settle();
  expect(posted).toEqual([{ input: { text: "Quarterly notes" }, provider_id: "p1", model: "gpt-5.4-mini" }]);
  expect(host.querySelector("[data-where]")?.textContent).toBe("/flows/digest/runs/r1");
});

it("shows on the form why the API turned the input down, until the input changes", async () => {
  answer = () => Response.json({ detail: "Invalid input: text: Field required." }, { status: 422 });
  await render();
  await type("Quarterly notes");
  await act(async () => run().click());
  await settle();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe("Invalid input: text: Field required.");
  expect(host.querySelector("[data-where]")).toBeNull();
  await type("Quarterly notes, again");
  expect(host.querySelector('[role="alert"]')).toBeNull();
});
