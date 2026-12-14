// @vitest-environment happy-dom
import { QueryClientProvider } from "@tanstack/react-query";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { queryClient } from "../../lib/query";
import type { Member, Members, Role } from "../../lib/types";
import { EVERY_PERMISSION, signIn } from "../../test/session";
import { MembersPage } from "./MembersPage";

vi.mock("../../lib/notify", () => ({ notify: { success: vi.fn(), error: vi.fn(), info: vi.fn() } }));

const at = "2026-12-01T00:00:00Z";
const role = (id: string, name: string, permissions: string[]): Role => ({ id, name, permissions, members: 0, created_at: at, updated_at: at });
const ROLES = [role("admin", "Admin", EVERY_PERMISSION), role("editor", "Editor", ["prompts.view", "prompts.edit"]), role("viewer", "Viewer", ["prompts.view"])];
const member = (id: string, name: string, email: string, role_id: string, seen: string | null): Member => ({
  id,
  name,
  email,
  role_id,
  last_seen_at: seen,
  key_created_at: at,
  created_at: at,
});
const PEOPLE: Members = {
  members: [member("m1", "Jordan Blake", "jordan@example.com", "editor", new Date().toISOString())],
  invites: [member("m2", "Ana", "ana@example.com", "viewer", null)],
};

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
    if (url.endsWith("/invite")) return Response.json(body.emails.map((email: string, i: number) => ({ id: `n${i}`, email, key: `key-for-${email}` })), { status: 201 });
    if (url.endsWith("/key")) return Response.json({ key: "a-new-key-0123456789" }, { status: 201 });
    return Response.json(PEOPLE.members[0]);
  });
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(async () => {
  await act(() => root.unmount());
  queryClient.clear();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

it("lists the owner, the members who used their key, and the invites still pending", async () => {
  await render(() => signIn());
  const rows = [...document.querySelectorAll("li")].map((li) => li.textContent ?? "");
  expect(rows.find((row) => row.includes("APP_ACCESS_KEY"))).toContain("You");
  expect(rows.find((row) => row.includes("jordan@example.com"))).toContain("Active just now");
  expect(rows.find((row) => row.includes("ana@example.com"))).toContain("Invited");
  // Each role, with how many permissions it has, in the menu; the invite row starts on Viewer.
  expect(document.querySelector("form")?.textContent).toContain("Viewer");
});

it("marks the signed-in member as you", async () => {
  await render(() => signIn(["roles.manage"], { id: "editor", name: "Editor" }, { id: "m1", name: "Jordan Blake", email: "jordan@example.com" }));
  const rows = [...document.querySelectorAll("li")].map((li) => li.textContent ?? "");
  expect(rows.find((row) => row.includes("jordan@example.com"))).toContain("You");
  expect(rows.find((row) => row.includes("APP_ACCESS_KEY"))).not.toContain("You");
});

it("invites each address with the chosen role and shows each key once", async () => {
  await render(() => signIn());
  await type("ben@example.com", ",");
  await type("cy@example.com");
  await click(button("Send 2 invites"));
  expect(requests).toEqual([{ method: "POST", url: "/api/members/invite", body: { emails: ["ben@example.com", "cy@example.com"], role_id: "viewer" } }]);
  expect(dialog()?.querySelector('[aria-label="Key for ben@example.com"]')?.textContent).toBe("key-for-ben@example.com");
  expect(dialog()?.querySelector('[aria-label="Key for cy@example.com"]')?.textContent).toBe("key-for-cy@example.com");
  expect(dialog()?.textContent).toContain("won’t be shown again");
  expect(dialog()?.textContent).toContain("nothing was emailed");
  await click(button("Done"));
  expect(document.body.textContent).not.toContain("key-for-ben@example.com");
});

it("gives an invite a new key on Resend, and shows it", async () => {
  await render(() => signIn());
  await click(byLabel("Resend invite to ana@example.com"));
  expect(requests).toEqual([{ method: "POST", url: "/api/members/m2/key", body: {} }]);
  expect(dialog()?.querySelector('[aria-label="Key for ana@example.com"]')?.textContent).toBe("a-new-key-0123456789");
});

it("removes an invite, and a member after asking", async () => {
  await render(() => signIn());
  await click(byLabel("Revoke invite to ana@example.com"));
  expect(requests).toEqual([{ method: "DELETE", url: "/api/members/m2", body: undefined }]);
  expect(byLabel("Remove Owner")).toBeNull();
  await click(byLabel("Remove Jordan Blake"));
  expect(requests).toHaveLength(1);
  await click(button("Remove"));
  expect(requests.at(-1)).toEqual({ method: "DELETE", url: "/api/members/m1", body: undefined });
});
