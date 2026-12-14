// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import type { PermissionSpec, Role } from "../../lib/types";
import { signIn } from "../../test/session";
import { RolesPage } from "./RolesPage";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const SPECS: PermissionSpec[] = [
  { permission: "prompts.view", area: "Prompts", title: "View prompts" },
  { permission: "prompts.edit", area: "Prompts", title: "Edit, publish and delete prompts" },
  { permission: "usage.view", area: "Usage", title: "View usage" },
  { permission: "roles.manage", area: "Roles", title: "Manage roles and their keys" },
];
const role = (id: string, name: string, permissions: string[], key: boolean): Role => ({
  id,
  name,
  permissions,
  has_key: key,
  key_created_at: key ? "2026-12-01T00:00:00Z" : null,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
});

let root: Root;
let requests: { method: string; url: string; body: unknown }[];
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
const scope = () => document.querySelector('[role="alertdialog"]') ?? document.querySelector('[role="dialog"]') ?? document;
const button = (label: string) => [...scope().querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
async function click(label: string) {
  await act(async () => button(label)!.click());
  await settle();
}
const row = (name: string) => [...document.querySelectorAll<HTMLElement>("tbody tr[data-key]")].find((tr) => tr.textContent?.includes(name))!;
async function menu(name: string, item: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[aria-label="${name} actions"]`)!;
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  });
  const entry = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.trim() === item)!;
  await act(async () => entry.click());
  await settle();
}

beforeEach(async () => {
  signIn();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET") {
      if (url.endsWith("/roles/permissions")) return Response.json(SPECS);
      if (url.endsWith("/roles")) return Response.json([role("r1", "Editors", ["prompts.view", "prompts.edit"], true), role("r2", "Readers", ["usage.view"], false)]);
      return Response.json(null);
    }
    requests.push({ method, url, body: init.body ? JSON.parse(String(init.body)) : undefined });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/key")) return Response.json({ key: "the-new-key-0123456789" }, { status: 201 });
    return Response.json(role("r3", "Auditors", ["prompts.view"], false), { status: 201 });
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <RolesPage />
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

it("lists each role with how many permissions it has and whether it has a key", () => {
  expect(row("Editors").textContent).toContain("2");
  expect(row("Editors").textContent).toContain("Issued");
  expect(row("Readers").textContent).toContain("No key");
});

it("creates a role from the API's checklist, grouped by area, in its order", async () => {
  await click("New role");
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Prompts");
  expect(dialog.textContent).toContain("Usage");
  const name = dialog.querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(name, "Auditors");
    name.dispatchEvent(new Event("input", { bubbles: true }));
  });
  const tick = (title: string) => [...dialog.querySelectorAll<HTMLElement>('[role="checkbox"]')].find((box) => box.closest("label, div")?.textContent?.includes(title))!;
  await act(async () => tick("Manage roles").click());
  await act(async () => tick("View prompts").click());
  expect(dialog.textContent).toContain("as good as the owner’s key");
  await click("Create role");
  expect(requests).toEqual([{ method: "POST", url: "/api/roles", body: { name: "Auditors", permissions: ["prompts.view", "roles.manage"] } }]);
});

it("shows a new key once, and asks before it revokes one", async () => {
  await menu("Readers", "Issue key");
  expect(requests).toEqual([{ method: "POST", url: "/api/roles/r2/key", body: {} }]);
  // Only the key: choosing from the row's menu doesn't also open the row.
  expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
  const shown = document.querySelector('[role="dialog"]')!;
  expect(shown.querySelector('[aria-label="Key"]')?.textContent).toBe("the-new-key-0123456789");
  expect(shown.textContent).toContain("won’t be shown again");
  await click("Done");
  expect(document.body.textContent).not.toContain("the-new-key-0123456789");

  await menu("Editors", "Revoke key");
  expect(requests).toHaveLength(1);
  await click("Revoke key");
  expect(requests.at(-1)).toEqual({ method: "DELETE", url: "/api/roles/r1/key", body: undefined });
});
