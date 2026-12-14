// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import type { Member, Role } from "../../lib/types";
import { EVERY_PERMISSION, signIn } from "../../test/session";
import { MembersPage } from "./MembersPage";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const at = "2026-12-01T00:00:00Z";
const role = (id: string, name: string, permissions: string[]): Role => ({ id, name, permissions, members: 0, created_at: at, updated_at: at });
const ROLES = [role("admin", "Admin", EVERY_PERMISSION), role("editor", "Editor", ["prompts.view", "prompts.edit"]), role("viewer", "Viewer", ["prompts.view"])];
const member = (id: string, name: string, role_id: string, seen: string | null): Member => ({
  id,
  name,
  role_id,
  last_seen_at: seen,
  key_created_at: at,
  created_at: at,
});
const PEOPLE = [member("m1", "Jordan Blake", "editor", new Date().toISOString()), member("m2", "Ana Ruiz", "viewer", null)];

let root: Root;
let requests: { method: string; url: string; body: unknown }[];
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 60)));
const byLabel = (label: string) => document.querySelector<HTMLButtonElement>(`[aria-label="${label}"]`)!;
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
async function click(target: HTMLElement) {
  await act(async () => target.click());
  await settle();
}
const dialog = () => document.querySelector('[role="dialog"]');

async function type(text: string, key?: string) {
  const input = document.querySelector<HTMLInputElement>("input[data-draft]")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  if (key) await act(async () => input.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })));
}

async function render(signedIn: () => void) {
  signedIn();
  await act(async () =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <MembersPage />
      </QueryClientProvider>,
    ),
  );
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  requests = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    if (method === "GET") {
      if (url.endsWith("/members")) return Response.json(PEOPLE);
      if (url.endsWith("/roles")) return Response.json(ROLES);
      return Response.json(null);
    }
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, url, body });
    if (method === "DELETE") return new Response(null, { status: 204 });
    if (url.endsWith("/members")) return Response.json(body.names.map((name: string, i: number) => ({ id: `n${i}`, name, key: `key-for-${name}` })), { status: 201 });
    if (url.endsWith("/key")) return Response.json({ key: "a-new-key-0123456789" }, { status: 201 });
    return Response.json(PEOPLE[0]);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("lists the owner and every member, with when each last signed in", async () => {
  await render(() => signIn());
  const rows = [...document.querySelectorAll("li")].map((li) => li.textContent ?? "");
  expect(rows.find((row) => row.includes("APP_ACCESS_KEY: every permission"))).toContain("You");
  expect(rows.find((row) => row.includes("Jordan Blake"))).toContain("Signed in just now");
  expect(rows.find((row) => row.includes("Ana Ruiz"))).toContain("Never signed in");
  // Each role, with how many permissions it has, in the menu; the add row starts on Viewer.
  expect(document.querySelector("form")?.textContent).toContain("Viewer");
  expect(document.body.textContent).not.toMatch(/e-?mail|address|invit|pending/i);
});

it("marks the signed-in member as you", async () => {
  await render(() => signIn(["roles.manage"], { id: "editor", name: "Editor" }, { id: "m1", name: "Jordan Blake" }));
  const rows = [...document.querySelectorAll("li")].map((li) => li.textContent ?? "");
  expect(rows.find((row) => row.includes("Jordan Blake"))).toContain("You");
  expect(rows.find((row) => row.includes("APP_ACCESS_KEY"))).not.toContain("You");
});

it("adds each name with the chosen role and shows each key once", async () => {
  await render(() => signIn());
  await type("Ben Ode", ",");
  await type("Cy Park");
  await click(button("Add 2 members"));
  expect(requests).toEqual([{ method: "POST", url: "/api/members", body: { names: ["Ben Ode", "Cy Park"], role_id: "viewer" } }]);
  expect(dialog()?.querySelector('[aria-label="Key for Ben Ode"]')?.textContent).toBe("key-for-Ben Ode");
  expect(dialog()?.querySelector('[aria-label="Key for Cy Park"]')?.textContent).toBe("key-for-Cy Park");
  expect(dialog()?.textContent).toContain("won’t be shown again");
  expect(dialog()?.textContent).not.toMatch(/e-?mail|address|invit/i);
  await click(button("Done"));
  expect(document.body.textContent).not.toContain("key-for-Ben Ode");
});

it("gives a member a new key on New key, and shows it", async () => {
  await render(() => signIn());
  await click(byLabel("New key, Ana Ruiz"));
  expect(requests).toEqual([{ method: "POST", url: "/api/members/m2/key", body: {} }]);
  expect(dialog()?.querySelector("h2")?.textContent).toBe("Key for Ana Ruiz");
  expect(dialog()?.querySelector('[aria-label="Key for Ana Ruiz"]')?.textContent).toBe("a-new-key-0123456789");
  expect(dialog()?.textContent).toContain("Ana Ruiz’s old key no longer works");
});

it("removes a member after asking, and never the owner", async () => {
  await render(() => signIn());
  expect(byLabel("Remove Owner")).toBeNull();
  await click(byLabel("Remove Jordan Blake"));
  expect(requests).toHaveLength(0);
  await click(button("Remove"));
  expect(requests).toEqual([{ method: "DELETE", url: "/api/members/m1", body: undefined }]);
});
