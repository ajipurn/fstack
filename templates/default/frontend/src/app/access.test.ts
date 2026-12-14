import { expect, it } from "vitest";
import { EVERY_PERMISSION } from "../test/session";
import { canOpen, PAGE_ACCESS, pageNeeds } from "./access";

it("finds what a page needs by the longest listed start of its path", () => {
  expect(pageNeeds("/")).toEqual(["usage.view"]);
  expect(pageNeeds("/agents/a1/runs/r1")).toEqual(["agents.view"]);
  expect(pageNeeds("/configure/members")).toEqual(["roles.manage"]);
  expect(pageNeeds("/configure/roles")).toEqual(["roles.manage"]);
  // Not listed: open to every signed-in key. "/" covers the start alone, not every path.
  expect(pageNeeds("/configure/appearance")).toEqual([]);
  expect(pageNeeds("/configure")).toEqual([]);
  expect(pageNeeds("/agentsx")).toEqual([]);
});

it("opens a page for a key holding any one of what it needs", () => {
  const widgets = { "/widgets": ["widgets.view", "widgets.edit"], "/widgets/admin": ["widgets.admin"] };
  expect(canOpen("/widgets/42", ["widgets.edit"], widgets)).toBe(true);
  expect(canOpen("/widgets/admin/x", ["widgets.edit"], widgets)).toBe(false);
  expect(canOpen("/elsewhere", [], widgets)).toBe(true);
  expect(canOpen("/prompts", ["agents.view"])).toBe(false);
  expect(canOpen("/prompts", EVERY_PERMISSION)).toBe(true);
});

// The API's registry is the one list of permissions. The dashboard names them only to ask
// for one (useCan, PAGE_ACCESS): each must be one the registry lists.
const BACKEND = import.meta.glob<string>("../../../backend/app/core/permissions.py", { query: "?raw", import: "default", eager: true });
const registry = [...Object.values(BACKEND)[0].matchAll(/^\s+[A-Z_]+ = "([a-z_]+\.[a-z_]+)"$/gm)].map((match) => match[1]);
const SOURCES = import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

it("asks only for permissions the API's registry lists", () => {
  expect(registry.length).toBeGreaterThan(10);
  expect(EVERY_PERMISSION).toEqual(registry);
  const asked = new Set(Object.values(PAGE_ACCESS).flat());
  for (const source of Object.values(SOURCES)) {
    for (const call of source.matchAll(/useCan\(([^)]*)\)/g)) {
      for (const literal of call[1].matchAll(/"([^"]+)"/g)) asked.add(literal[1]);
    }
  }
  expect(asked.size).toBeGreaterThan(10);
  expect([...asked].filter((permission) => !registry.includes(permission))).toEqual([]);
});
