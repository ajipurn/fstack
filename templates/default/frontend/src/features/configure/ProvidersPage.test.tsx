// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import { signIn } from "../../test/session";
import { ProvidersPage } from "./ProvidersPage";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn() } }));

const provider = {
  id: "saved",
  name: "Production",
  kind: "openai",
  base_url: "",
  region: "",
  catalog_id: "openai",
  protocol: "responses",
  enabled: true,
  revision: 3,
  models: ["model-one"],
  media_support: {},
  media_models: {},
  secret_configured: true,
  secret_hint: "sk-••••1234",
  last_tested_at: "2026-12-01T00:00:00Z",
  last_test_ok: true,
  last_test_ms: 250,
};
let root: Root;
let requests: { url: string; body: unknown }[];
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
const button = (label: string) =>
  [...(document.querySelector('[role="dialog"]') ?? document).querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
async function click(label: string) {
  await act(async () => button(label).click());
  await settle();
}

beforeEach(async () => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    if (!init.body) return Response.json([provider]);
    requests.push({ url, body: JSON.parse(String(init.body)) });
    return Response.json(url.endsWith("/probe") ? { ok: true, message: "Connected", models: ["text-one", "text-two"] } : provider);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <ProvidersPage />
      </QueryClientProvider>,
    ),
  );
  await settle();
});

afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("opens a saved connection directly and keeps its protocol, revision and stored key", async () => {
  expect(document.body.textContent).toContain("250 ms");
  expect(document.body.textContent).not.toContain("per page");
  await click("Production");
  expect(document.body.textContent).toContain("Leave blank to keep sk-••••1234");
  await click("Save");
  expect(requests).toMatchObject([{ url: "/api/providers/saved", body: { protocol: "responses", revision: 3, api_key: "" } }]);
});

it("loads models for the chosen preset and saves them", async () => {
  await click("Add provider");
  expect(document.querySelector('[role="dialog"] footer')).toBeNull();
  await click("Gemini");
  expect(document.querySelector('[role="dialog"] footer')?.contains(button("Add provider"))).toBe(true);
  await click("Test connection");
  expect(document.body.textContent).toContain("text-one");
  await click("Add provider");
  expect(requests).toMatchObject([
    { url: "/api/providers/probe", body: { kind: "google", catalog_id: "google" } },
    { url: "/api/providers", body: { name: "Gemini", models: ["text-one", "text-two"] } },
  ]);
});

it("requires a custom endpoint and lets the user switch back to the preset picker", async () => {
  await click("Add provider");
  await click("OpenAI-compatible endpoint");
  expect(button("Test connection").disabled).toBe(true);
  await click("Change provider");
  await click("Microsoft Foundry");
  expect(document.body.textContent).toContain("Deployments");
  expect(button("Test key")).toBeTruthy();
  expect(requests).toEqual([]);
});

it("shows a role without providers.manage its connections, with nothing to add, open, test or delete", async () => {
  await act(async () => signIn(["providers.view"], { id: "r1", name: "Viewers" }));
  await settle();
  expect(document.body.textContent).toContain("Production");
  expect(button("Add provider")).toBeUndefined();
  expect(button("Production")).toBeUndefined();
  expect(document.querySelector('[aria-label="Production actions"]')).toBeNull();
});
