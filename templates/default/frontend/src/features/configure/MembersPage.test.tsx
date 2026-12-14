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
const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 40)));
const scope = () => document.querySelector('[role="alertdialog"]') ?? document.querySelector('[role="dialog"]') ?? document;
const button = (label: string) => [...scope().querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
async function click(label: string) {
  await act(async () => button(label)!.click());
  await settle();
}
const row = (name: string) => [...document.querySelectorAll<HTMLElement>("tbody tr[data-key]")].find((tr) => tr.textContent?.includes(name))!;
const cells = (name: string) => [...row(name).querySelectorAll("td")].map((td) => td.textContent?.trim());
const menuItem = (item: string) => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((el) => el.textContent?.trim().startsWith(item))!;
async function openMenu(name: string) {
  const trigger = document.querySelector<HTMLButtonElement>(`[aria-label="${name} actions"]`)!;
  await act(async () => {
    trigger.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    trigger.click();
  });
}
async function menu(name: string, item: string) {
  await openMenu(name);
  await act(async () => menuItem(item).click());
  await settle();
}
async function type(text: string) {
  const input = scope().querySelector("input")!;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setValue.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function pick(label: string) {
  const trigger = scope().querySelector<HTMLElement>('[role="combobox"]')!;
  await act(async () => trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true })));
  await settle();
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent?.trim().startsWith(label))!;
  await act(async () => option.click());
  await settle();
}
const keyShown = (name: string) => document.querySelector(`[role="dialog"] [aria-label="Key for ${name}"]`)?.textContent;

async function render(signedIn: () => void = () => signIn()) {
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
    if (url.endsWith("/members")) {
      const taken = PEOPLE.find((p) => body.names.some((name: string) => name.toLowerCase() === p.name.toLowerCase()));
      if (taken) return Response.json({ detail: `${taken.name} is already a member.` }, { status: 409 });
      return Response.json(body.names.map((name: string, i: number) => ({ id: `n${i}`, name, key: `key-for-${name}` })), { status: 201 });
    }
    if (url.endsWith("/key")) return Response.json({ key: "a-new-key-0123456789" }, { status: 201 });
    return Response.json(PEOPLE[1]);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("lists each member with their role and when they last signed in, and no owner row", async () => {
  await render();
  expect(cells("Jordan Blake")).toEqual(expect.arrayContaining(["Jordan Blake", "Editor", "just now"]));
  expect(cells("Ana Ruiz")).toEqual(expect.arrayContaining(["Ana Ruiz", "Viewer", "never"]));
  const headers = [...document.querySelectorAll("thead th")].map((th) => th.textContent?.trim()).filter(Boolean);
  expect(headers).toEqual(["Name", "Role", "Last sign-in", "Key created", "Actions"]);
  expect(document.querySelectorAll("tbody tr[data-key]")).toHaveLength(2);
  expect(document.body.textContent).toContain("APP_ACCESS_KEY");
});

it("marks the signed-in member as you, and gives them no new key of their own", async () => {
  await render(() => signIn(["roles.manage"], { id: "editor", name: "Editor" }, { id: "m1", name: "Jordan Blake" }));
  expect(cells("Jordan Blake")[0]).toBe("Jordan Blakeyou");
  expect(cells("Ana Ruiz")[0]).toBe("Ana Ruiz");
  await openMenu("Jordan Blake");
  expect(menuItem("New key").getAttribute("aria-disabled") ?? menuItem("New key").getAttribute("data-disabled")).not.toBeNull();
  expect(menuItem("New key").textContent).toContain("sign you out");
});

it("adds a member as Viewer unless told otherwise, and shows their key once", async () => {
  await render();
  await click("Add member");
  await type("Ben Ode");
  await click("Add member");
  expect(requests).toEqual([{ method: "POST", url: "/api/members", body: { names: ["Ben Ode"], role_id: "viewer" } }]);
  expect(keyShown("Ben Ode")).toBe("key-for-Ben Ode");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("won’t be shown again");
  await click("Done");
  expect(document.body.textContent).not.toContain("key-for-Ben Ode");
});

it("keeps Add member open with the name's error when a member has that name", async () => {
  await render();
  await click("Add member");
  await type("ana ruiz");
  await pick("Editor");
  await click("Add member");
  expect(requests).toEqual([{ method: "POST", url: "/api/members", body: { names: ["ana ruiz"], role_id: "editor" } }]);
  const dialog = document.querySelector('[role="dialog"]')!;
  expect(dialog.textContent).toContain("Ana Ruiz is already a member.");
  expect(dialog.querySelector("input")?.getAttribute("aria-invalid")).toBe("true");
  expect(document.querySelector('[aria-label^="Key for"]')).toBeNull();
});

it("changes a member's role from the menu, and opens the same on the row", async () => {
  await render();
  await menu("Ana Ruiz", "Change role");
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Change Ana Ruiz’s role");
  await pick("Editor");
  await click("Change role");
  expect(requests).toEqual([{ method: "PUT", url: "/api/members/m2", body: { role_id: "editor" } }]);
  expect(document.querySelector('[role="dialog"]')).toBeNull();

  await act(async () => row("Jordan Blake").querySelector("td")!.click());
  await settle();
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Change Jordan Blake’s role");
});

it("asks before New key, and Cancel keeps the old key", async () => {
  await render();
  await menu("Ana Ruiz", "New key");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Give Ana Ruiz a new key?");
  await click("Cancel");
  expect(document.querySelector('[role="alertdialog"]')).toBeNull();
  expect(requests).toEqual([]);
});

it("gives a member a new key once confirmed, and shows it", async () => {
  await render();
  await menu("Ana Ruiz", "New key");
  await click("New key");
  expect(requests).toEqual([{ method: "POST", url: "/api/members/m2/key", body: {} }]);
  expect(document.querySelector('[role="dialog"] h2')?.textContent).toBe("Key for Ana Ruiz");
  expect(keyShown("Ana Ruiz")).toBe("a-new-key-0123456789");
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Ana Ruiz’s old key no longer works");
});

it("removes a member after asking", async () => {
  await render();
  await menu("Jordan Blake", "Remove");
  expect(document.querySelector('[role="alertdialog"]')?.textContent).toContain("Remove Jordan Blake?");
  expect(requests).toEqual([]);
  await click("Remove member");
  expect(requests).toEqual([{ method: "DELETE", url: "/api/members/m1", body: undefined }]);
});
