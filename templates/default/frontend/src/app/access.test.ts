import { expect, it, vi } from "vitest";
import { EVERY_PERMISSION, HAS_REGISTRY } from "../test/session";
import { canOpen, PAGE_ACCESS, pageNeeds } from "./access";

// Overview is the start: a project's modules may open on another page or hide it (home.test.tsx).
vi.mock("./modules", async (load) => ({ ...(await load<typeof import("./modules")>()), MODULE_HOME: undefined, MODULE_HIDDEN: [] }));

it("finds what a page needs by the longest listed start of its path", () => {
  expect(pageNeeds("/")).toEqual(["usage.view"]);
  expect(pageNeeds("/prompts/summarize")).toEqual(["prompts.view"]);
  expect(pageNeeds("/configure/providers")).toEqual(["providers.view"]);
  // Not listed: open to every signed-in key. "/" covers the start alone, not every path.
  expect(pageNeeds("/configure/appearance")).toEqual([]);
  expect(pageNeeds("/configure")).toEqual([]);
  expect(pageNeeds("/promptsx")).toEqual([]);
});

it("opens a page for a key holding any one of what it needs", () => {
  const widgets = { "/widgets": ["widgets.view", "widgets.edit"], "/widgets/admin": ["widgets.admin"] };
  expect(canOpen("/widgets/42", ["widgets.edit"], widgets)).toBe(true);
  expect(canOpen("/widgets/admin/x", ["widgets.edit"], widgets)).toBe(false);
  expect(canOpen("/elsewhere", [], widgets)).toBe(true);
  expect(canOpen("/prompts", ["usage.view"])).toBe(false);
  expect(canOpen("/prompts", EVERY_PERMISSION)).toBe(true);
});

// The API's registry is the one list of permissions (EVERY_PERMISSION reads it). The dashboard
// names them only to ask for one (useCan, PAGE_ACCESS, a module's access): each must be one
// the registry lists. A project with its frontend alone has no registry to hold them to.
const SOURCES = import.meta.glob<string>(["../**/*.ts", "../**/*.tsx", "!../**/*.test.ts", "!../**/*.test.tsx", "!../test/**"], {
  query: "?raw",
  import: "default",
  eager: true,
});

it.runIf(HAS_REGISTRY)("asks only for permissions the API's registry lists", () => {
  expect(EVERY_PERMISSION.length).toBeGreaterThan(10);
  expect(new Set(EVERY_PERMISSION).size).toBe(EVERY_PERMISSION.length);
  const asked = new Set(Object.values(PAGE_ACCESS).flat());
  for (const source of Object.values(SOURCES)) {
    for (const call of source.matchAll(/useCan\(([^)]*)\)/g)) {
      for (const literal of call[1].matchAll(/"([^"]+)"/g)) asked.add(literal[1]);
    }
  }
  expect(asked.size).toBeGreaterThan(10);
  expect([...asked].filter((permission) => !EVERY_PERMISSION.includes(permission))).toEqual([]);
});
