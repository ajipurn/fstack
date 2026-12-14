// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import type { PromptSummary, PromptUser } from "../../lib/types";
import { PromptsPage } from "./PromptsPage";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const prompt = (key: string, name: string, used_by: PromptUser[] = []): PromptSummary => ({
  key,
  name,
  description: "",
  active_version_id: `${key}-v1`,
  active_version: 1,
  published_count: 1,
  has_draft: false,
  structured: false,
  used_by,
  revision: 1,
  updated_at: "2026-12-01T00:00:00Z",
});

let host: HTMLDivElement;
let root: Root;
let prompts: PromptSummary[];
let deleted: string[];

beforeEach(() => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  prompts = [prompt("summarize", "Summarize"), prompt("digest", "Digest", [{ label: "Nightly digest", href: "/digests/nightly" }]), prompt("rewrite", "Rewrite")];
  deleted = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "DELETE") {
        const key = decodeURIComponent(url.split("/").pop()!);
        deleted.push(key);
        prompts = prompts.filter((p) => p.key !== key);
        return new Response(null, { status: 204 });
      }
      return Response.json(prompts);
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
          <PromptsPage />
        </MemoryRouter>
      </QueryClientProvider>,
    ),
  );
  await settle();
}

const row = (name: string) => [...host.querySelectorAll<HTMLElement>("tbody tr[data-key]")].find((tr) => tr.textContent?.includes(name));
const dialog = () => document.querySelector<HTMLElement>('[role="alertdialog"]');
const button = (scope: ParentNode, text: string) => [...scope.querySelectorAll("button")].find((b) => b.textContent?.trim() === text)!;
const tick = (name: string) => act(async () => row(name)!.querySelector<HTMLElement>('[aria-label="Select"]')!.click());

it("asks before deleting a prompt from its row, and deletes nothing on Cancel", async () => {
  await render();
  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete Rewrite"]')!.click());
  expect(dialog()?.textContent).toContain("Delete Rewrite?");
  expect(dialog()?.textContent).toContain("Removes “rewrite” and all its versions.");
  await act(async () => button(dialog()!, "Cancel").click());
  await settle();
  expect(deleted).toEqual([]);

  await act(async () => host.querySelector<HTMLButtonElement>('button[aria-label="Delete Rewrite"]')!.click());
  await act(async () => button(dialog()!, "Delete prompt").click());
  await settle();
  expect(deleted).toEqual(["rewrite"]);
  expect(row("Rewrite")).toBeUndefined();
});

it("deletes every ticked prompt after one confirmation", async () => {
  await render();
  await tick("Summarize");
  await tick("Rewrite");
  await settle();
  const toolbar = document.querySelector<HTMLElement>(".selection-dock")!;
  expect(toolbar.textContent).toContain("prompts");
  await act(async () => [...toolbar.querySelectorAll("button")].find((b) => b.textContent?.includes("Delete"))!.click());
  expect(deleted).toEqual([]);
  expect(dialog()?.textContent).toContain("Delete 2 prompts?");
  await act(async () => button(dialog()!, "Delete 2 prompts").click());
  await settle();
  expect(deleted.sort()).toEqual(["rewrite", "summarize"]);
  expect(host.querySelectorAll("tbody tr[data-selected]")).toHaveLength(0);
});

it("keeps a prompt something runs on out of reach: no tick, no Delete", async () => {
  await render();
  const used = row("Digest")!;
  expect(used.querySelector('[aria-label="Select"]')?.hasAttribute("disabled") ?? true).toBe(true);
  expect(used.querySelector('button[aria-label^="Delete"]')).toBeNull();
  expect(row("Summarize")!.querySelector('button[aria-label="Delete Summarize"]')).not.toBeNull();
});

it("shows a role without prompts.edit the list, with no new, tick or delete", async () => {
  signIn(["prompts.view"], { id: "r1", name: "Readers" });
  await render();
  expect(row("Summarize")).toBeTruthy();
  expect(button(host, "New prompt")).toBeUndefined();
  expect(row("Summarize")!.querySelector('[aria-label="Select"]')).toBeNull();
  expect(row("Summarize")!.querySelector('[aria-label^="Delete"]')).toBeNull();
});
